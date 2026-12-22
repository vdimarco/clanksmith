// Read-only snapshot for the Guild review page.
// It does not change claims, grades, or the ledger.

import { formatDue } from "./time.mjs";
import { isRoutineSatReceipt, submissionReviewStatus } from "./review.mjs";
import { isCappedResearchId, verificationLabel } from "./proof.mjs";
import { researchCapFreesAt, researchCapStarts } from "./research-cap.mjs";
import { classifyTestMode } from "./test-mode.mjs";
import { annotateExpectedValues, closedForCollection, isNoDeliverable, isNoPayableFinding, reviewQueueSummary } from "./ev.mjs";
import { hasEvidence } from "./quality.mjs";
import { proximityOverview } from "./proximity.mjs";
import { statedRewardFloor } from "./reward-floor.mjs";
import { quotedBounty } from "./bounty.mjs";
import { summarizeWorkerHours } from "./hours.mjs";

export const STALE_HOLD_MS = 6 * 60 * 60 * 1000;
const SCALE = 100000000n;
export const RESEARCH_CAP = 24;

const WAITING = {
  no_jobs: "Waiting. No jobs are open.",
  no_work_brief: "Waiting. Open jobs have no work brief.",
  research_opt_out: "Research is off.",
  research_daily_cap: "Research cap reached.",
  all_claimed: "Waiting. Eligible jobs are taken.",
  no_eligible_work: "Waiting. Nothing is eligible.",
  paid_draft_pause: "Waiting. Paid drafts are paused.",
};

function heldLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "under 1m";
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? hours + "h " + rest + "m" : hours + "h";
  const days = Math.floor(hours / 24);
  return days + "d " + (hours % 24) + "h";
}

function researchId(claim) {
  return String(claim?.sourceJobId || claim?.jobId || "").replace(/^draft-/, "");
}

// Automatic starts in the rolling 24 hours. Research is a benchmark, proof, or
// proximity batch. Every other automatic start is paid work. Routine 3-SAT
// receipts stay in this count. The read does not store it.
function automaticStartKind(claim) {
  const id = String(claim?.sourceJobId || claim?.jobId || "");
  if (
    isCappedResearchId(id)
    || claim?.research === true
    || claim?.researchKind === "proof"
    || claim?.researchKind === "proximity"
    || claim?.workAuthor === "sat-trial"
    || String(claim?.title || "").startsWith("Research:")
  ) return "research";
  return "paid";
}

function automaticStarts24h(claims, now) {
  const at = Number(now);
  const cutoff = at - 24 * 60 * 60 * 1000;
  const counts = { paid: 0, research: 0 };
  if (!Number.isFinite(at)) return counts;
  for (const claim of claims || []) {
    if (!claim?.automatic) continue;
    const started = Number(claim.claimedAt);
    if (!Number.isFinite(started) || started < cutoff || started > at) continue;
    counts[automaticStartKind(claim)] += 1;
  }
  return counts;
}

function toUnits(amount) {
  const match = String(amount || "").replace(/,/g, "").match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const frac = (match[2] || "").padEnd(8, "0").slice(0, 8);
  return BigInt(match[1]) * SCALE + BigInt(frac);
}

function fromUnits(units) {
  const whole = units / SCALE;
  const frac = (units % SCALE).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? whole.toString() + "." + frac : whole.toString();
}

function sumMoney(rows) {
  const totals = new Map();
  for (const row of rows) {
    const units = toUnits(row?.memberAmount);
    if (units == null) continue;
    const currency = String(row?.currency || "").trim() || "unspecified";
    totals.set(currency, (totals.get(currency) || 0n) + units);
  }
  return [...totals.entries()].map(([currency, units]) => ({ currency, amount: fromUnits(units) }));
}

function reworkLoopSummary(claims) {
  let resubmitted = 0;
  let gradeChange = 0;
  for (const claim of claims || []) {
    const meter = claim?.reworkMeter;
    if (!meter || typeof meter !== "object") continue;
    resubmitted += Number(meter.resubmitted) || 0;
    gradeChange += Number(meter.gradeChange) || 0;
  }
  return { resubmitted, gradeChange };
}

function payerName(claim) {
  const name = String(claim?.payer || "").replace(/\s+/g, " ").trim();
  return name ? name.slice(0, 80) : null;
}

function hasExternalPayout(claim) {
  return Boolean(payerName(claim) || String(claim?.amount || "").trim() || claim?.commissioned);
}

// Owner delivery tracks payable accepted work. Unpaid proofs, 3-SAT batches,
// and other research claims have no external payer and cannot be delivered upstream.
export function unpaidResearchClaim(claim) {
  if (!claim || claim.prizeProject) return true;
  if (hasExternalPayout(claim)) return false;
  if (claim.research === true || claim.researchKind === "proof" || claim.researchKind === "proximity") return true;
  return isCappedResearchId(claim.sourceJobId) || isCappedResearchId(claim.jobId);
}

export function hasUpstreamLink(claim) {
  return Boolean(String(claim?.deliverableUrl || "").trim() || String(claim?.outcomeUrl || "").trim());
}

export function deliveryJobId(claim) {
  return String(claim?.sourceJobId || String(claim?.jobId || "").replace(/^draft-/, "")).replace(/^draft-/, "");
}

// Internally approved jobs stay deliverable. Any other closedJobs reason is an
// upstream close, including github_closed, bounty_label, ineligible_label, and declined_not_open.
export function externallyClosedJobIds(closedJobs) {
  const ids = new Set();
  if (!closedJobs || typeof closedJobs !== "object") return ids;
  const rows = Array.isArray(closedJobs)
    ? closedJobs.map((row) => [row?.id, row])
    : Object.entries(closedJobs);
  for (const [id, row] of rows) {
    const reason = String(row?.reason || "");
    if (!id || reason === "approved") continue;
    const key = String(id);
    ids.add(key);
    ids.add(key.replace(/^draft-/, ""));
  }
  return ids;
}

// Same read-only skip reasons the owner review queue uses. Closed upstream is
// checked first so a claim is counted in only one hidden category.
export function ownerReviewSkipReason(claim, externallyClosed) {
  const closed = externallyClosed instanceof Set ? externallyClosed : externallyClosedJobIds(externallyClosed);
  if (closed.has(deliveryJobId(claim))) return "closedUpstream";
  if (isNoPayableFinding(claim)) return "noPayableFinding";
  if (isNoDeliverable(claim)) return "noDeliverable";
  return "";
}

function acceptedStamp(claim) {
  for (const key of ["reviewedAt", "submittedAt", "claimedAt"]) {
    const value = Number(claim?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

// Legacy accepted drafts can be ungraded. A private test-plan that only
// proposes checks, with no file, commit, or executed result, is not deliverable.
const UNEXECUTED_PROPOSAL = /\bno tests?(?: were| was)? run\b|\b(?:all )?checks are proposed\b|\bproposed manual checks\b|\bproposed checks only\b|\bproposal-only\b/i;

function ungradedProposalDraft(claim) {
  if (Number.isFinite(claim?.grade?.score)) return false;
  const text = String(claim?.workResult || "");
  if (!text.trim() || !UNEXECUTED_PROPOSAL.test(text)) return false;
  return !hasEvidence(text);
}

// Accepted claims keep the grade flags from review. isNoDeliverable still
// requires status "submitted", so re-check the stored grade as submitted.
// Ungraded proposal-only drafts have no flags, so inspect the write-up.
export function ownerNoDeliverable(claim) {
  if (isNoDeliverable(claim) || isNoDeliverable({ ...claim, status: "submitted" })) return true;
  return ungradedProposalDraft(claim);
}

// Owner delivery: a finite stored grade at or above this is ready to submit.
export const OWNER_DELIVERY_MIN_GRADE = 60;

// Finite grades below the owner delivery threshold are drafts, not
// submission-ready work. Ungraded claims stay eligible when they pass
// ownerNoDeliverable.
export function isLowGradeForOwnerDelivery(claim) {
  const score = claim?.grade?.score;
  return Number.isFinite(score) && score < OWNER_DELIVERY_MIN_GRADE;
}

function deliveryOverview(claims, now, closedJobs) {
  const groups = new Map();
  let served_for_delivery_24h = 0;
  let linked_24h = 0;
  let undeliverable = 0;
  let closedUpstream = 0;
  let noPayableFinding = 0;
  let noDeliverable = 0;
  let lowGrade = 0;
  const closed = externallyClosedJobIds(closedJobs);
  const atNow = Number(now);
  const cutoff = atNow - 24 * 60 * 60 * 1000;
  for (const claim of claims) {
    if (claim?.status !== "accepted" || unpaidResearchClaim(claim)) continue;
    if (Array.isArray(claim.deliveryServes)) {
      for (const stamp of claim.deliveryServes) {
        const at = Number(stamp);
        if (at >= cutoff && at <= atNow) served_for_delivery_24h += 1;
      }
    }
    const linkedAt = Number(claim.upstreamLinkedAt);
    if (linkedAt >= cutoff && linkedAt <= atNow) linked_24h += 1;
    if (String(claim.undeliverableReason || "").trim()) undeliverable += 1;
    const payer = payerName(claim);
    if (hasUpstreamLink(claim)) {
      let row = groups.get(payer || "");
      if (!row) {
        row = { payer, linked: 0, unlinked: 0, oldestUnlinkedMs: null, oldestUnlinkedLabel: "" };
        groups.set(payer || "", row);
      }
      row.linked += 1;
      continue;
    }
    if (closed.has(deliveryJobId(claim))) {
      closedUpstream += 1;
      continue;
    }
    if (closedForCollection(claim)) continue;
    if (isNoPayableFinding(claim)) {
      noPayableFinding += 1;
      continue;
    }
    if (ownerNoDeliverable(claim)) {
      noDeliverable += 1;
      continue;
    }
    if (isLowGradeForOwnerDelivery(claim)) {
      lowGrade += 1;
      continue;
    }
    let row = groups.get(payer || "");
    if (!row) {
      row = { payer, linked: 0, unlinked: 0, oldestUnlinkedMs: null, oldestUnlinkedLabel: "" };
      groups.set(payer || "", row);
    }
    row.unlinked += 1;
    const stamp = acceptedStamp(claim);
    if (!stamp) continue;
    const age = Math.max(0, Number(now) - stamp);
    if (row.oldestUnlinkedMs == null || age > row.oldestUnlinkedMs) {
      row.oldestUnlinkedMs = age;
      row.oldestUnlinkedLabel = heldLabel(age);
    }
  }
  const payers = [...groups.values()].sort((a, b) => {
    if (!a.payer && b.payer) return 1;
    if (a.payer && !b.payer) return -1;
    return String(a.payer).localeCompare(String(b.payer));
  });
  return { payers, served_for_delivery_24h, linked_24h, undeliverable, closedUpstream, noPayableFinding, noDeliverable, lowGrade };
}

function modeOf(job) {
  if (job?.testMode === "local" || job?.testMode === "live" || job?.testMode === "unknown") return job.testMode;
  return classifyTestMode(job);
}

function offerable(job, closed, now) {
  if (!job || job.research || modeOf(job) === "live") return false;
  const id = String(job.id || "").replace(/^draft-/, "");
  if (!id || closed.has(id)) return false;
  if (!job.workBrief) return false;
  return Number(job.validUntil) > now;
}

const FAIL_REASON = /^(?:quality|model):[a-z_]{1,32}$/;
const FAILURE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// A short class only. Legacy rows keep the bare quality_failed or model_failed note.
export function shownFailReason(claim) {
  if (claim?.status !== "failed") return "";
  const stored = String(claim.failReason || "");
  if (FAIL_REASON.test(stored)) return stored;
  if (claim.note === "quality_failed" || claim.note === "model_failed") return claim.note;
  return "";
}

function failureReasonCounts(claims, now) {
  const at = Number(now);
  const counts = {};
  if (!Number.isFinite(at)) return counts;
  const cutoff = at - FAILURE_WEEK_MS;
  for (const claim of claims || []) {
    const reason = shownFailReason(claim);
    if (!reason) continue;
    const failedAt = Number(claim.failedAt);
    const when = failedAt > 0 ? failedAt : Number(claim.claimedAt);
    if (!(when >= cutoff && when <= at)) continue;
    counts[reason] = (counts[reason] || 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function buildGuildOverview({ members = [], claims = [], ledger = [], jobs = [], closedIds = [], closedJobs = {}, now = Date.now() } = {}) {
  const closed = new Set((closedIds || []).map((id) => String(id)));
  const visible = (claims || []).filter((claim) => !isRoutineSatReceipt(claim));
  const memberById = new Map((members || []).map((member) => [member.id, member]));

  const inProgress = visible
    .filter((claim) => claim.status === "open")
    .map((claim) => {
      const heldMs = Math.max(0, Number(now) - Number(claim.claimedAt || now));
      const rework = Boolean(String(claim.note || "").trim());
      const stale = !rework && !String(claim.workResult || "").trim() && heldMs >= STALE_HOLD_MS;
      const busy = Boolean(claim.automatic && claim.workerId);
      const proof = /^math-proof-/.test(researchId(claim));
      return {
        id: claim.id,
        title: claim.title || claim.jobId || "Claim",
        jobId: claim.sourceJobId || claim.jobId || "",
        handle: claim.handle || memberById.get(claim.memberId)?.handle || "",
        worker: claim.workerId || "",
        claimedLabel: formatDue(claim.claimedAt),
        heldLabel: heldLabel(heldMs),
        heldMs,
        stale,
        rework,
        busy,
        proof,
        verification: proof ? verificationLabel(claim.proof) : "",
        progressAt: Number(claim.progressAt) || 0,
        progressLabel: Number(claim.progressAt) ? formatDue(claim.progressAt) : "",
      };
    })
    .sort((a, b) => b.heldMs - a.heldMs);

  const submitted = visible.filter((claim) => claim.status === "submitted");
  const ownerReview = (claim) =>
    (claim.reviewStatus || submissionReviewStatus(claim, memberById.get(claim.memberId), now))?.owner === "owner";
  const externallyClosed = externallyClosedJobIds(closedJobs);
  const ownerSubmitted = submitted.filter(ownerReview);
  const ownerOpen = [];
  let reviewClosedUpstream = 0;
  let reviewNoPayableFinding = 0;
  let reviewNoDeliverable = 0;
  for (const claim of ownerSubmitted) {
    const skip = ownerReviewSkipReason(claim, externallyClosed);
    if (skip === "closedUpstream") {
      reviewClosedUpstream += 1;
      continue;
    }
    // Inspect the stored grade. Test work overwrites evNote, so the forecast
    // note cannot decide whether the owner queue should keep this draft.
    if (skip === "noPayableFinding") {
      reviewNoPayableFinding += 1;
      continue;
    }
    if (skip === "noDeliverable") {
      reviewNoDeliverable += 1;
      continue;
    }
    ownerOpen.push(claim);
  }
  const ownerCount = ownerOpen.length;
  const hasValue = visible.length > 0 && visible.every((claim) => typeof claim?.ev === "number" && typeof claim?.evBasis === "string");
  const valued = new Map((hasValue ? visible : annotateExpectedValues(visible, jobs)).map((claim) => [claim.id, claim]));
  const reviewQueue = {
    ...reviewQueueSummary(ownerOpen.map((claim) => valued.get(claim.id) || claim)),
    closedUpstream: reviewClosedUpstream,
    noPayableFinding: reviewNoPayableFinding,
    noDeliverable: reviewNoDeliverable,
  };
  const openJobs = (jobs || []).filter((job) => offerable(job, closed, now));
  const leadOpen = openJobs.filter((job) => String(job.id || "").startsWith("lead-"));
  const liveTargets = (jobs || [])
    .filter((job) => modeOf(job) === "live" && job.workBrief && !closed.has(String(job.id || "").replace(/^draft-/, "")))
    .map((job) => {
      const price = quotedBounty(job);
      const url = String(job.programUrl || job.sourceUrl || "").trim();
      return {
        id: job.id,
        title: job.title || job.id,
        testMode: "live",
        ...(price.payer ? { payer: price.payer } : {}),
        ...(price.amount ? { amount: price.amount } : {}),
        ...(price.currency ? { currency: price.currency } : {}),
        ...(url ? { url } : {}),
      };
    })
    .sort((a, b) => {
      const left = Number(a.amount);
      const right = Number(b.amount);
      const leftPriced = Number.isFinite(left);
      const rightPriced = Number.isFinite(right);
      if (!leftPriced && !rightPriced) return String(a.id).localeCompare(String(b.id));
      if (!leftPriced) return 1;
      if (!rightPriced) return -1;
      return (right - left) || String(a.id).localeCompare(String(b.id));
    });
  const recentLeads = (jobs || [])
    .filter((job) => String(job?.id || "").startsWith("lead-"))
    .slice()
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
    .slice(0, 5)
    .map((job) => ({
      id: job.id,
      title: job.title || job.id,
      createdLabel: formatDue(job.createdAt),
    }));

  const recent = visible
    .filter((claim) => claim.status === "submitted" || claim.status === "accepted" || claim.status === "rejected")
    .slice()
    .sort((a, b) => Number(b.submittedAt || b.reviewedAt || b.claimedAt || 0) - Number(a.submittedAt || a.reviewedAt || a.claimedAt || 0))
    .slice(0, 6)
    .map((claim) => ({
      id: claim.id,
      title: claim.title || claim.jobId || "Claim",
      handle: claim.handle || "",
      outcome: claim.status,
      score: Number.isFinite(claim.grade?.score) ? Number(claim.grade.score) : null,
      source: claim.grade?.source === "model" ? "model" : (claim.grade?.source === "verified" ? "verified" : (claim.grade?.source === "heuristic" ? "heuristic" : "")),
      verification: verificationLabel(claim.proof),
      atLabel: formatDue(claim.submittedAt || claim.reviewedAt || claim.claimedAt),
    }));

  const people = (members || [])
    .filter((member) => member.status === "active" || member.status === "pending")
    .map((member) => {
      const last = Math.max(Number(member.lastWorkPoll) || 0, Number(member.lastMcpRequest) || 0, Number(member.lastPairedWorkPoll) || 0);
      // Computed for this read. The same starts the daily cap uses. Nothing is stored.
      const counted = researchCapStarts(claims, member.id, now);
      const reason = member.lastWait?.reason || "";
      return {
        id: member.id,
        handle: member.handle || "",
        status: member.status,
        lastLabel: last ? formatDue(last) : "",
        researchToday: counted.length,
        researchCap: RESEARCH_CAP,
        researchCounted: counted.map((claim) => ({
          id: claim.id,
          jobId: String(claim.sourceJobId || ""),
          status: String(claim.status || ""),
          claimedAt: Number(claim.claimedAt) || 0,
        })),
        researchFreesAt: researchCapFreesAt(now, counted.length),
        paused: member.workLimit === 0,
        waiting: WAITING[reason] || "",
        working: member.workLimit === "continuous" || Number(member.workLimit) > 0,
      };
    });

  const leadRows = [];
  const seenLeads = new Set();
  for (const job of jobs || []) {
    const id = String(job?.id || "");
    if (!id.startsWith("lead-") || seenLeads.has(id)) continue;
    seenLeads.add(id);
    leadRows.push(job);
  }
  const leads_with_reward_floor = leadRows.filter((job) => statedRewardFloor(job)).length;
  const leads_total = leadRows.length;

  const owed = sumMoney((ledger || []).filter((row) => row.status === "owed"));
  const paid = sumMoney((ledger || []).filter((row) => row.status === "paid"));
  const proofClaims = (claims || []).filter((claim) => /^math-proof-/.test(researchId(claim)) && !["expired", "failed"].includes(claim.status));
  const proofSubmitted = proofClaims.filter((claim) => claim.status === "submitted" || claim.status === "accepted");

  return {
    inProgress,
    counts: {
      board: openJobs.length,
      leads: leadOpen.length,
      other: openJobs.length - leadOpen.length,
      live: liveTargets.length,
      progress: inProgress.length,
      submitted: submitted.length,
      graded: submitted.filter((claim) => Number.isFinite(claim.grade?.score)).length,
      accepted: visible.filter((claim) => claim.status === "accepted").length,
      rejected: visible.filter((claim) => claim.status === "rejected").length,
      rework: inProgress.filter((row) => row.rework).length,
      autoAccepted: (claims || []).filter((claim) => claim.autoReview?.action === "accept" && claim.autoReview.applied && !claim.autoReview.undone && !claim.autoReview.dryRun).length,
      autoReturned: (claims || []).filter((claim) => claim.autoReview?.action === "rework" && claim.autoReview.applied && !claim.autoReview.undone && !claim.autoReview.dryRun).length,
      needsVaughn: ownerCount,
    },
    recent,
    people,
    recentLeads,
    liveTargets,
    action: {
      review: ownerCount,
      regrade: submitted.filter((claim) => !claim.prizeProject && claim.grade?.source !== "model" && claim.grade?.source !== "verified").length,
      held: inProgress.length,
    },
    reviewQueue,
    reworkLoop: reworkLoopSummary(claims),
    workerHours: summarizeWorkerHours({ claims: visible, members, now }),
    automaticStarts24h: automaticStarts24h(claims, now),
    delivery: deliveryOverview(visible, now, closedJobs),
    leads_with_reward_floor,
    leads_total,
    failureReasons: failureReasonCounts(claims, now),
    money: { owed, paid },
    proximity: proximityOverview({ jobs, claims: valued.size ? [...valued.values()] : visible }),
    proof: {
      open: proofClaims.filter((claim) => claim.status === "open").length,
      submitted: proofSubmitted.length,
      staticPass: proofSubmitted.filter((claim) => claim.proof?.static === "pass").length,
      kernelPending: proofSubmitted.filter((claim) => claim.proof?.kernel === "pending").length,
      kernelPass: proofSubmitted.filter((claim) => claim.proof?.kernel === "pass").length,
      counterexample: proofSubmitted.filter((claim) => claim.proof?.kernel === "not-required").length,
      writeupPending: proofSubmitted.filter((claim) => !claim.proof?.writeupGrade).length,
      recent: proofSubmitted.slice().sort((a, b) => Number(b.submittedAt || 0) - Number(a.submittedAt || 0)).slice(0, 6).map((claim) => ({
        id: claim.id,
        title: claim.title || claim.proof?.title || claim.jobId || "Proof",
        handle: claim.handle || "",
        status: claim.status,
        verification: verificationLabel(claim.proof),
        score: Number.isFinite(claim.grade?.score) ? Number(claim.grade.score) : null,
      })),
    },
  };
}
