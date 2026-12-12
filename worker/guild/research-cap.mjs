import { isCappedResearchId } from "./proof.mjs";
import { activeRevision } from "./review.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

// A submitted proof or 3-SAT draft that is still waiting on review is not the
// member's open work. After this long, it stops counting toward the daily cap
// so a review backlog does not bench the member until midnight UTC.
// A fresh submission still counts, which is what stops a flood of new drafts.
export const RESEARCH_CAP_REVIEW_HOLD_MS = 2 * 60 * 60 * 1000;

// Each membership may start the daily research cap of proof targets and 3-SAT
// batches. A start is an automatic claim whose sourceJobId is one of those jobs
// and whose claimedAt falls on the current UTC day. Open, accepted, rejected,
// released, and expired claims still count. A submitted claim still counts
// until it has been awaiting review for RESEARCH_CAP_REVIEW_HOLD_MS, and an
// active revision still counts because the worker owes that draft. A claim
// from an earlier UTC day does not, even when it is still unreviewed.
// These starts stop counting at the next midnight UTC.
function awaitingReviewPastHold(claim, now) {
  if (claim?.status !== "submitted") return false;
  const submittedAt = Number(claim.submittedAt);
  if (!Number.isFinite(submittedAt) || submittedAt <= 0) return false;
  if (Number(now) - submittedAt < RESEARCH_CAP_REVIEW_HOLD_MS) return false;
  if (activeRevision(claim, now)) return false;
  return true;
}

export function researchCapStarts(claims, memberId, now) {
  const day = Math.floor(Number(now) / DAY_MS);
  return (claims || []).filter((claim) => (
    claim?.memberId === memberId
    && claim.automatic
    && Math.floor(Number(claim.claimedAt) / DAY_MS) === day
    && isCappedResearchId(claim.sourceJobId)
    && !awaitingReviewPastHold(claim, now)
  ));
}

// Null when nothing from today counts. Otherwise the next midnight UTC.
export function researchCapFreesAt(now, count) {
  if (!count) return null;
  const day = Math.floor(Number(now) / DAY_MS);
  return (day + 1) * DAY_MS;
}
