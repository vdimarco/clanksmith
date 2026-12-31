import { isActiveClaim } from "./capacity.mjs";
import { privateDetails } from "./review-input.mjs";

const DAY = 86400000;
const STATUSES = new Set([
  "open", "submitted", "accepted", "rejected", "failed", "released", "expired", "pending_verification", "verified",
]);
const STATES = new Set(["assigned", "revision", "waiting", "paused", "daily_limit", "busy", "worker_id_required", "recheck_saved"]);
const REASONS = new Set([
  "capacity_full", "no_jobs", "catalog_unavailable", "worker_incompatible", "no_compatible_work", "no_work_brief",
  "research_opt_out", "research_daily_cap", "all_claimed", "no_eligible_work", "draft_cooldown", "paid_draft_pause",
  "practice_pending", "other_worker", "stable_worker_id",
]);

function allowance(value) {
  return value === "continuous" || (Number.isInteger(value) && value >= 1 && value <= 24);
}

function pace(member) {
  const limit = allowance(member.workLimit) ? member.workLimit : 0;
  const saved = member.workLimitBeforePause;
  return { limit, resumeLimit: member.workLimit === 0 && allowance(saved) ? saved : null };
}

// Called inside the serialized settings write. The browser echoes what it saw,
// but only the member's saved allowance can supply the new limit.
export function changedPace(member, expected) {
  const { limit, resumeLimit } = pace(member);
  if (expected?.limit !== limit || expected.resumeLimit !== resumeLimit) return null;
  if (expected.action === "pause" && limit) return 0;
  if (expected.action === "resume") return resumeLimit;
  return null;
}

function stamp(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 8640000000000000 ? value : 0;
}

function displayText(value) {
  if (typeof value !== "string" || value.length > 256 || privateDetails(value.normalize("NFKC")) ||
      /@|:\/\/|(?:gld|gwr|gwc)_/i.test(value)) return "";
  return value.replace(/\s+/g, " ").trim().slice(0, 160);
}

function newest(a, b) {
  return Math.max(stamp(b.claimedAt), stamp(b.submittedAt)) - Math.max(stamp(a.claimedAt), stamp(a.submittedAt));
}

// Never use the full dashboard or public claim here. It can contain private
// briefs, submitted text, account details and actions consumed on first view.
export function doctorWebSnapshot(member, claims, poll, now) {
  const today = Math.floor(now / DAY);
  const week = Array(7).fill(0);
  let startsToday = 0;
  const active = [], recent = [];
  for (const claim of claims) {
    if (claim.memberId !== member.id) continue;
    const at = stamp(claim.claimedAt);
    const age = today - Math.floor(at / DAY);
    if (at && at <= now && age >= 0 && age < 7) {
      week[6 - age]++;
      if (age === 0 && claim.automatic === true) startsToday++;
    }
    if (typeof claim.id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(claim.id) || !displayText(claim.id)) continue;
    if (isActiveClaim(claim, now)) active.push(claim);
    else recent.push(claim);
  }
  // Reserve room for in-progress jobs even on a very busy account.
  const jobs = active.sort(newest).concat(recent.sort(newest)).slice(0, 100).sort(newest).map(claim => ({
    id: claim.id,
    title: displayText(claim.title) || "Guild assignment",
    status: !STATUSES.has(claim.status) ? "unknown"
      : claim.status === "open" && !isActiveClaim(claim, now) ? "expired" : claim.status,
    automatic: claim.automatic === true,
    claimedAt: stamp(claim.claimedAt),
    expiresAt: stamp(claim.expiresAt),
    submittedAt: stamp(claim.submittedAt),
  }));
  const paired = Boolean(member.workerKey);
  const lastPoll = paired && member.lastPairedWorkPoll <= now ? stamp(member.lastPairedWorkPoll) : 0;
  const latest = lastPoll ? poll : null;
  return {
    handle: /^[a-z0-9_.-]{1,64}$/i.test(member.handle) ? displayText(member.handle) : "",
    now, paired, railway: latest?.railway === true, lastPoll,
    state: STATES.has(latest?.state) ? latest.state : "",
    reason: REASONS.has(latest?.reason) ? latest.reason : "",
    cooldownUntil: stamp(latest?.cooldownUntil),
    sourceMode: ["automatic", "selected"].includes(latest?.sourceDrafts) ? latest.sourceDrafts : "",
    ...pace(member), startsToday, week, jobs,
  };
}
