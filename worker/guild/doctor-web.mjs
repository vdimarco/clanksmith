import { doctorTests } from "./doctor-tests.mjs";
import { isActiveClaim } from "./capacity.mjs";
import { sanitizeShortCopy } from "./agent-copy.mjs";
import { privateDetails } from "./review-input.mjs";
import { isMaintenance } from "../fairgame/maintenance.mjs";
import { isMarketDraft } from "../markets/identity.mjs";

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
  return Math.max(stamp(b.claimedAt), stamp(b.submittedAt), stamp(b.reviewedAt)) -
    Math.max(stamp(a.claimedAt), stamp(a.submittedAt), stamp(a.reviewedAt)) ||
    stamp(b.submittedAt) - stamp(a.submittedAt) || stamp(b.claimedAt) - stamp(a.claimedAt);
}

function jobStatus(claim, now) {
  if (!STATUSES.has(claim.status)) return "unknown";
  return claim.status === "open" && !isActiveClaim(claim, now) ? "expired" : claim.status;
}

// Only render known failure codes. Worker diagnostics can include draft text.
const FAILURES = new Map([
  ["interrupted", "The worker was interrupted before it saved a draft."],
  ["quota_limited", "The agent reached its usage limit."],
  ["model:timeout", "The agent timed out before finishing the draft."],
  ["model:empty", "The agent returned an empty draft."],
  ["model:refusal", "The agent declined to produce a draft."],
  ["model:over_length", "The agent’s response exceeded the length limit."],
  ["quality:not_text", "The Guild needed a written response."],
  ["quality:over_length", "The draft exceeded the submission length limit."],
  ["quality:too_short", "The draft was too short to review."],
  ["quality:tool_unavailable", "The worker reported that a required tool was unavailable."],
  ["quality:elsewhere", "The draft referred to work elsewhere without including it."],
  ["quality:placeholder", "The worker returned a placeholder instead of a complete draft."],
  ["quality:no_evidence", "The draft lacked concrete findings or supporting evidence."],
  ["quality_failed", "The draft did not pass the Guild’s quality checks."],
  ["model_failed", "The agent could not produce a draft."],
]);

// Rejection notes are visible in member history. Withhold the entire note
// if it includes private details, outbound directions or unsafe content.
export function rejectionNote(value) {
  if (typeof value !== "string" || value.length > 280) return "";
  const text = value.normalize("NFKC").trim();
  if (privateDetails(text) || /[@<>{}\x60\\\r\n]|:\/\/|\bwww\.|\b[\w-]+\.[a-z]{2,}\b|\b[a-f\d]{16,}\b/i.test(text) ||
      /(?:gld|gwr|gwc)_|\b(?:bearer|password|secret|cookie|credentials?|javascript|curl|sudo|wget)\b/i.test(text) ||
      /(?:^|[.!?:;]\s*|\b(?:please|must|should|then|next|try to)\s+)(?:run|execute|download|upload|install|click|send|visit|follow|ignore)\b/i.test(text)) return "";
  const line = text.replace(/\s+/g, " ");
  return sanitizeShortCopy(line) === line.replace(/[.\s]+$/, "") ? line : "";
}

function outcome(claim, status, now) {
  if (claim.private || claim.hidden || claim.ownerOnly || claim.reviewStatus?.ownerOnly ||
      claim.practice || claim.prizeProject || claim.fairGame || isMarketDraft(claim) || isMaintenance(claim) ||
      ["private", "restricted"].includes(claim.nexusReview?.state)) return {};
  const result = {};
  const tests = doctorTests(claim);
  if (tests) result.tests = tests;
  if (status === "failed") {
    result.explanation = FAILURES.get(claim.failReason) || FAILURES.get(claim.note) || "The worker could not finish the draft.";
  } else if (status === "expired") {
    result.explanation = "The assignment deadline passed before submission.";
  } else if (status === "released") {
    result.explanation = claim.releaseReason === "needs_evidence" ? "The worker could not verify the required behavior in the application."
      : claim.declined ? "The worker declined this assignment." : "The assignment was released before completion.";
  } else if (status === "rejected" && !claim.notePrivate && !claim.privateNote) {
    const note = rejectionNote(claim.note);
    if (note) result.explanation = note;
  }
  if (["submitted", "accepted", "rejected", "verified"].includes(status)) {
    const reviewedAt = stamp(claim.reviewedAt);
    if (reviewedAt && reviewedAt <= now) result.reviewedAt = reviewedAt;
    const score = claim.grade?.score;
    if (!claim.grade?.private && Number.isFinite(score) && score >= 0 && score <= 100) result.score = score;
  }
  return result;
}

// Never use the full dashboard or public claim here. It can contain private
// briefs, submitted text, account details and actions consumed on first view.
export function doctorWebSnapshot(member, claims, poll, now, dayStart) {
  const today = Math.floor(now / DAY);
  const days = Array.from({ length: 7 }, (_, index) => ({
    start: (today - 6 + index) * DAY, automatic: 0, manual: 0,
    counts: { open: 0, submitted: 0, accepted: 0, rejected: 0, failed: 0, released: 0, expired: 0, other: 0 },
  }));
  const selectedDay = days.some(day => day.start === dayStart) ? dayStart : null;
  const active = [], recent = [];
  for (const claim of claims) {
    if (claim.memberId !== member.id) continue;
    const at = stamp(claim.claimedAt);
    const day = at && at <= now ? days[Math.floor(at / DAY) - today + 6] : null;
    if (day) {
      day[claim.automatic === true ? "automatic" : "manual"]++;
      const status = jobStatus(claim, now);
      const group = status === "verified" ? "accepted" : status === "pending_verification" ? "submitted" : status;
      day.counts[Object.hasOwn(day.counts, group) ? group : "other"]++;
    }
    if (selectedDay !== null && day?.start !== selectedDay) continue;
    if (typeof claim.id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(claim.id) || !displayText(claim.id)) continue;
    if (isActiveClaim(claim, now)) active.push(claim);
    else recent.push(claim);
  }
  // Reserve room for in-progress jobs even on a very busy account.
  const jobCount = active.length + recent.length;
  const jobs = active.sort(newest).concat(recent.sort(newest)).slice(0, 100).sort(newest).map(claim => {
    const status = jobStatus(claim, now);
    return {
      id: claim.id,
      title: displayText(claim.title) || "Guild assignment",
      status, automatic: claim.automatic === true,
      claimedAt: stamp(claim.claimedAt),
      expiresAt: stamp(claim.expiresAt),
      submittedAt: stamp(claim.submittedAt),
      ...outcome(claim, status, now),
    };
  });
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
    ...pace(member), startsToday: days[6].automatic, week: days.map(day => day.automatic + day.manual),
    days, selectedDay, jobCount, jobs,
  };
}
