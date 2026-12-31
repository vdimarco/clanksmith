// Only the paired process polls. The browser never supplies a worker, command,
// process or service name. Keep only the latest request per pairing.
import { needsEvidence } from "./doctor-retries.mjs";
import { capacityFull, isActiveClaim } from "./capacity.mjs";
import { sha256Hex } from "./proof.mjs";

const requestLifetime = 120000;
const restartGap = 300000;
const idleWindow = 95000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function target(member, poll) {
  return member?.status === "active" && member.workerKey && uuid.test(member.lastPairedWorkerId) &&
    poll && !poll.railway && poll.at === member.lastPairedWorkPoll;
}

function canStop(state, member, poll, now) {
  if (!["waiting", "paused", "daily_limit"].includes(poll.state)) return false;
  return !state.claims.some(c => c.memberId === member.id && isActiveClaim(c, now) &&
    (c.automatic === true || c.workerId === member.lastPairedWorkerId));
}

function lastIdle(member) {
  const idle = member.doctorIdle;
  return idle?.workerId === member.lastPairedWorkerId ? idle : null;
}

function restartStatus(job, now) {
  if (!job) return "";
  if (job.confirmedAt) return "restarted";
  if (job.consumedAt) return now - job.consumedAt < restartGap ? "restarting" : "unconfirmed";
  return job.expiresAt > now && !job.cancelled ? "queued" : "expired";
}

export function doctorControls(state, member, poll, now, admin) {
  if (!target(member, poll)) return undefined;
  const idle = lastIdle(member);
  const job = idle?.request;
  const fresh = idle && idle.at <= now && now - idle.at < idleWindow;
  const retryAt = job ? job.at + restartGap : 0;
  const available = canStop(state, member, poll, now);
  const status = restartStatus(job, now);
  // Bind confirmation to this pairing, process, hold and allowance. Periodic
  // idle messages do not by themselves invalidate an open confirmation.
  const version = sha256Hex(JSON.stringify(["doctor-control-v1", member.id, member.workerKey,
    member.lastPairedWorkerId, idle?.boot, job?.at, status, member.workLimit, poll.state,
    poll.reason, poll.cooldownUntil]));
  return {
    version, admin, enabled: Boolean(idle), online: Boolean(fresh), available,
    canClear: Boolean(admin && poll.cooldownUntil > now),
    canRestart: Boolean(fresh && available && now >= retryAt && status !== "restarting" && status !== "queued"),
    status, requestedAt: job?.at || 0, retryAt, confirmedAt: job?.confirmedAt || 0,
  };
}

export function requestRestart(member, now) {
  const idle = lastIdle(member);
  idle.request = { at: now, expiresAt: now + requestLifetime, boot: idle.boot };
}

// One signal covers all early retries queued since the last normal poll.
// A lost response falls back to normal polling. The idle endpoint neither
// reserves work nor supplies a claim, an assignment or any task content.
function wakeRetry(state, member, poll, previous, bootId, now) {
  const queue = member.doctorRetries;
  if (poll.retryRejected !== true || poll.sourceDrafts !== "automatic" || poll.state !== "waiting" ||
      !Array.isArray(queue?.requests) || queue.workerId !== member.lastPairedWorkerId ||
      !Number.isSafeInteger(poll.at) || poll.at > now || now - poll.at > 150000 ||
      poll.cooldownUntil > now || member.draftCooldown?.[queue.workerId]?.until > now ||
      ["draft_cooldown", "paid_draft_pause", "capacity_full", "practice_pending"].includes(poll.reason) ||
      !(member.workLimit === "continuous" || (Number.isInteger(member.workLimit) && member.workLimit > 0))) return;
  const live = queue.requests.find(row => Number.isSafeInteger(row?.at) && row.at >= poll.at &&
    row.at > (previous.wokeThrough || 0) && row.at <= now && Number.isSafeInteger(row.expiresAt) &&
    row.expiresAt > now && state.claims.some(c => c.id === row.claimId && c.memberId === member.id &&
      c.workerId === queue.workerId && c.automatic === true && c.status === "rejected" && !c.retryOf && !needsEvidence(queue.issueEvidence, c)));
  if (!live || !canStop(state, member, poll, now) || capacityFull(member, state.claims, now)) return;
  member.doctorIdle.wokeThrough = now;
  return { ok: true, wake: true, boot_id: bootId, expiresAt: Math.min(live.expiresAt, now + 30000) };
}

// Deliver once at an idle boundary to the same running instance. A different
// boot after delivery confirms that the process actually came back.
export function doctorIdle(state, member, poll, { workerKey, workerId, bootId, now }) {
  if (!target(member, poll) || member.workerKey !== workerKey || member.lastPairedWorkerId !== workerId ||
      !uuid.test(bootId)) return null;
  const previous = lastIdle(member);
  const job = previous?.request;
  const boot = sha256Hex("doctor-boot:" + bootId);
  member.doctorIdle = { workerId, boot, at: now, ...(job ? { request: job } : {}),
    ...(previous?.wokeThrough ? { wokeThrough: previous.wokeThrough } : {}) };
  const waiting = { ok: true, restart: false };
  if (previous?.boot === boot && !["queued", "restarting"].includes(restartStatus(job, now))) {
    const wake = wakeRetry(state, member, poll, previous, bootId, now);
    if (wake) return wake;
  }
  if (!job || job.confirmedAt || job.cancelled) return waiting;
  if (job.boot !== boot) {
    if (job.consumedAt && now - job.consumedAt < restartGap) job.confirmedAt = now;
    else if (!job.consumedAt) job.cancelled = true;
    return waiting;
  }
  if (job.consumedAt || job.expiresAt <= now || job.at > now) return waiting;
  if (!canStop(state, member, poll, now)) {
    job.cancelled = true;
    return waiting;
  }
  job.consumedAt = now;
  return { ok: true, restart: true, boot_id: bootId, expiresAt: job.expiresAt };
}
