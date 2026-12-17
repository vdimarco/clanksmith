import { protectedReviewReason } from "./auto-review.mjs";

const INDEPENDENT_REVIEW_WINDOW_MS = 48 * 60 * 60 * 1000;
const REVISION_WORK_WINDOW_MS = 30 * 60 * 1000;

export function independentReviewDeadline(claim, now = Date.now()) {
  const startedAt = Number(claim.submittedAt || claim.claimedAt) || now;
  return startedAt + INDEPENDENT_REVIEW_WINDOW_MS;
}

function revisionDeadline(claim, now = Date.now()) {
  const request = claim.revisionRequest;
  const queuedAt = Number(request?.queuedAt || claim.submittedAt || claim.claimedAt) || now;
  const startedAt = Number(request?.startedAt) || 0;
  const queueDeadline = queuedAt + INDEPENDENT_REVIEW_WINDOW_MS;
  return startedAt ? Math.min(queueDeadline, startedAt + REVISION_WORK_WINDOW_MS) : queueDeadline;
}

export function activeRevision(claim, now = Date.now()) {
  return Boolean(claim.revisionRequest && !claim.revisionRequest.failure && now < revisionDeadline(claim, now));
}

export function canReceiveClaudeReview(author) {
  return author === "codex" || author === "openai-responses";
}

export function usesAutomaticReview(claim, member) {
  return member?.workLimit && member.reviewAll && claim.automatic && claim.autoRevise &&
    canReceiveClaudeReview(claim.workAuthor) && !claim.commissioned && !claim.amount && !claim.currency &&
    claim.sourceJobId?.startsWith("gh-expensify-") && claim.status === "submitted";
}

// A private reviewer gets a bounded window. Advisory reviews need not hide
// the owner's controls, and a failed or late review returns to the owner.
export function independentReviewStatus(claim, member, now = Date.now()) {
  if (claim.status !== "submitted" || claim.autoReview?.undone) return null;
  const revision = claim.revisionRequest;
  if (revision?.failure) return { pending: false, reason: "The requested revision failed." };
  if (claim.reviewFailure === "review_failed" && !claim.reviewText)
    return { pending: false, reason: "The independent review failed." };
  const queued = claim.reviewQueued && !claim.reviewText;
  if (!revision && !queued) {
    return /^REVISE\r?\n/.test(claim.reviewText || "")
      ? { pending: false, reason: "The independent reviewer requested changes." } : null;
  }
  const retryAt = claim.reviewFailure === "quota_limited" ? Number(claim.reviewRetryAt) || 0 : 0;
  const escalateAt = revision ? revisionDeadline(claim, now) : independentReviewDeadline(claim, now);
  if (now >= escalateAt || retryAt >= escalateAt) {
    return { pending: false, reason: revision ? "The requested revision expired." : "The independent review window ended." };
  }
  return {
    pending: Boolean(revision || usesAutomaticReview(claim, member)),
    reason: revision ? "The worker is preparing a requested revision."
      : retryAt ? "The independent reviewer reached its usage limit." : "An independent review is queued.",
    retryAt,
    escalateAt,
  };
}

export function submissionReviewStatus(claim, member, now = Date.now(), ownerHold = "") {
  if (claim.status === "open" && claim.note) {
    return { owner: "worker", reason: claim.note, retryAt: 0, nextAction: "Submit a revised draft." };
  }
  if (claim.status !== "submitted") return null;
  // A protected submission can still have a stale review reservation or retry timer.
  const explicitRevision = ["Guild owner", "Worker operator"].includes(claim.revisionRequest?.source);
  if (ownerHold && !explicitRevision) {
    return { owner: "owner", reason: ownerHold, ownerOnly: true, retryAt: 0, nextAction: "The Guild owner can review this draft." };
  }
  const independent = independentReviewStatus(claim, member, now);
  if (independent) {
    const { pending, reason, retryAt = 0, escalateAt = 0 } = independent;
    return { owner: pending ? "independent" : "owner", reason, retryAt, escalateAt,
      nextAction: pending ? "Wait for the independent reviewer or worker." : "The Guild owner can review this draft." };
  }
  if (claim.autoReviewRetry && !claim.autoReview) {
    return { owner: "grader", reason: "The grading provider is temporarily unavailable.", retryAt: claim.autoReviewRetry.retryAt,
      nextAction: "Automatic grading will retry." };
  }
  const reasons = !claim.autoReview?.undone ? claim.autoReview?.reasons : null;
  const currentReasons = (reasons || []).filter((reason) => reason !== "independent review is already queued");
  return { owner: "owner", reason: currentReasons.join(". ") || "Awaiting an owner decision.", retryAt: 0,
    nextAction: "The Guild owner can review this draft." };
}

function sameResearchTrial(sourceJobId, receipt) {
  const match = /^math-3sat-(\d+)-(\d+)-(\d+)(?:-r([1-9]\d*))?$/.exec(sourceJobId || "");
  return Boolean(match) && Number(match[1]) === receipt.variables && Number(match[2]) === receipt.clauses && Number(match[3]) === receipt.seed;
}

export function isRoutineSatReceipt(claim) {
  if (claim.commissioned || !claim.sourceJobId?.startsWith("math-3sat-") ||
      !["submitted", "accepted"].includes(claim.status) || !claim.workResult) return false;
  if (claim.status === "submitted" && (claim.reviewStatus?.ownerOnly || protectedReviewReason(claim))) return false;
  try {
    const receipt = JSON.parse(claim.workResult);
    return receipt?.protocol === "clanksmith-3sat-v1" &&
      receipt.instances === 64 && receipt.decisionsCrossChecked === receipt.instances &&
      Number.isInteger(receipt.satisfiable) && receipt.satisfiable >= 0 && receipt.satisfiable <= receipt.instances &&
      receipt.certificatesChecked === receipt.satisfiable &&
      receipt.satisfiable + receipt.unsatisfiable === receipt.instances &&
      sameResearchTrial(claim.sourceJobId, receipt) &&
      /^[a-f0-9]{64}$/.test(receipt.formulaAndModelCountSha256);
  } catch {
    return false;
  }
}
