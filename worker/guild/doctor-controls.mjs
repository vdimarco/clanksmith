// Only the paired process polls. The browser never supplies a worker, command,
// process or service name. Keep only the latest request per pairing.
import { isActiveClaim } from "./capacity.mjs";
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

// Deliver once at an idle boundary to the same running instance. A different
// boot after delivery confirms that the process actually came back.
export function doctorIdle(state, member, poll, { workerKey, workerId, bootId, now }) {
  if (!target(member, poll) || member.workerKey !== workerKey || member.lastPairedWorkerId !== workerId ||
      !uuid.test(bootId)) return null;
  const previous = lastIdle(member);
  const job = previous?.request;
  const boot = sha256Hex("doctor-boot:" + bootId);
  member.doctorIdle = { workerId, boot, at: now, ...(job ? { request: job } : {}) };
  const waiting = { ok: true, restart: false };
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
