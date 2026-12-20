// Owner queue only. No ledger inputs, member identity, free-form job URLs or model tools.
import { protectedReviewReason } from "./auto-review.mjs";
import { isMaintenance } from "../fairgame/maintenance.mjs";
import { independentReviewStatus, submissionReviewStatus } from "./review.mjs";
import { allowsModelReview, nexusBrief, nexusView } from "./nexus-queue.mjs";
import { prepareReviewText, privateDetails } from "./review-input.mjs";
import { isProofJobId, sha256Hex } from "./proof.mjs";
import { verifyMath } from "../../services/guild-worker/review-math.mjs";
import { allowsTriage, assigned } from "../../services/guild-worker/review-triage.mjs";

const blocked = { ok: false, error: "Review unavailable or changed." };
const leaseTime = 10 * 60 * 1000;

export function validHolds(holds) {
  return Array.isArray(holds) && holds.length === 9 && new Set(holds).size === 9 &&
    holds.every(hash => /^[a-f0-9]{64}$/.test(hash));
}

export function hourlyReason(c, now) {
  const review = c.hourlyReview;
  if (!review || review.revision !== c.submissionRevision || c.status !== "submitted") return "";
  if (review.action === "reserved") return now < review.until ? "Hourly review in progress." : "Hourly review interrupted. Check this draft manually.";
  if (review.action === "hold") return "Hourly review held this draft. " + review.note;
  return "Previously returned for private rework.";
}

// Use only the stored assignment and submission. A public listing or forecast cannot
// establish payment terms, and a later edit to the listing cannot change the brief.
function candidate(book, c, now, holds) {
  const expired = c?.expiredReworkRevision > 0 && c.expiredReworkRevision === c.submissionRevision;
  const previousReturn = expired && c.autoReview?.action === "rework" && c.autoReview.applied === true;
  if (!c || c.status !== "submitted" || c.automatic !== true || c.jobId !== "draft-" + c.sourceJobId ||
      !c.sourceJobId || !Number.isSafeInteger(c.submissionRevision) || c.submissionRevision < 1 ||
      !c.submittedAt || c.reviewedAt || c.deliverableUrl || c.revisionRequest || c.autoReviewRetry ||
      c.reworkDeclined || c.reworkClosed === "protected" || c.supervisedRework || c.reviewFailure ||
      (c.autoReview && (c.autoReview.dryRun || (!previousReturn && (c.autoReview.action !== "hold" || c.autoReview.applied)))) ||
      c.upstreamUrl || c.outcomeUrl || c.sponsor || c.sponsorObligation || c.commissionId || c.agreement ||
      !allowsModelReview(c) || isMaintenance(c) || protectedReviewReason(c, { assignment: true }) ||
      holds.includes(sha256Hex(c.id)) || book.state.ledger.some(entry => entry.claimId === c.id)) return null;
  const member = book.member(c.memberId);
  if (member?.status !== "active" || independentReviewStatus(c, member, now) ||
      submissionReviewStatus(c, member, now)?.owner !== "owner") return null;
  const proof = isProofJobId(c.sourceJobId);
  const sat = /^math-3sat-\d+-\d+-\d+(?:-r\d+)?$/.test(c.sourceJobId);
  if (proof !== Boolean(c.proof) || (proof && (c.proof.static !== "pass" ||
      !["pending", "pass"].includes(c.proof.kernel) || c.proof.polarity !== "proof")) ||
      (!proof && !sat && !/^gh-[a-z0-9-]+-[1-9]\d*$/i.test(c.sourceJobId))) return null;
  if (c.reworkClosed && !expired) return null;
  if (c.hourlyReview?.revision === c.submissionRevision && c.hourlyReview.action !== "reserved" &&
      !(c.hourlyReview.action === "rework" && expired)) return null;
  try {
    const brief = prepareReviewText(nexusBrief(c));
    const text = prepareReviewText(c.workResult);
    const title = c.title ? prepareReviewText(c.title) : "";
    if (protectedReviewReason({ title: text }) || /\b(?:payout|commissioned|payment required|sponsor payment)\b/i.test(brief)) return null;
    const grade = c.proof?.writeupGrade || c.grade;
    const nexus = nexusView(c);
    if (["restricted", "running"].includes(nexus?.state) || c.nexusReview?.state === "pending") return null;
    const row = { id: c.id, sourceJobId: c.sourceJobId, title, brief, text,
      revision: c.submissionRevision, expired,
      returned: expired || c.reworkMeter?.resubmitted > 0 || Boolean(c.previousHourlyReturn) ||
        Boolean(c.autoReviewHistory?.some(r => r.action === "rework" && r.applied && !r.undone)),
      grade: grade && { score: grade.score, rationale: grade.rationale, flags: grade.flags },
      nexus: nexus?.state === "complete" ? nexus : undefined,
      ...(proof ? { proof: Object.fromEntries(["kind", "protocol", "jobId", "theorem", "challengeSha256",
        "solutionSha256", "toolchain", "mathlib", "static", "kernel", "polarity"].map(k => [k, c.proof[k]])) } : {}) };
    const advisory = JSON.stringify([row.grade, row.nexus]);
    if (prepareReviewText(advisory) !== advisory) return null;
    if (proof || sat) {
      if (text !== c.workResult) return null;
      row.mathType = proof ? "proof" : "sat";
    }
    const fingerprint = sha256Hex(JSON.stringify([row, c.memberId, c.submittedAt, c.versions?.length || 0,
      c.workResult, nexusBrief(c), c.note, c.autoReview, c.reviewText, c.proof, c.payLine, c.reworkClosed]));
    return { row, fingerprint };
  } catch { return null; }
}

function snapshot(book, holds, now) {
  const queue = [];
  let pinned = 0, waiting = 0;
  for (const c of book.state.claims) {
    if (c.status !== "submitted") continue;
    if (holds.includes(sha256Hex(c.id))) { pinned++; continue; }
    const item = candidate(book, c, now, holds);
    // A lease is consumed before any model call. A crash leaves owner review,
    // never a second paid request for the same revision.
    if (!item || (c.hourlyReview?.revision === c.submissionRevision && c.hourlyReview.action === "reserved")) {
      waiting++;
      continue;
    }
    queue.push({ c, ...item });
  }
  queue.sort((a, b) => a.c.submittedAt - b.c.submittedAt);
  return { first: queue[0], counts: { ok: true, eligible: queue.length, protected: pinned, held: waiting } };
}

function receipt(book, c, lease) {
  const r = c?.hourlyReview;
  if (!r || r.lease !== lease || r.action === "reserved" || r.revision !== c.submissionRevision ||
      r.status !== c.status || (r.action !== "hold" && r.note !== c.note) ||
      book.state.ledger.some(entry => entry.claimId === c.id)) return blocked;
  return { ok: true, status: c.status, action: r.action, note: r.note, ledgerClear: true };
}

export function hourlyReview(book, input, holds, now, submittedHold) {
  if (!validHolds(holds)) return blocked;
  const { op, id, lease, action } = input;
  if (op === "inspect" || op === "reserve") {
    const { first, counts } = snapshot(book, holds, now);
    if (op === "inspect") return counts;
    if (!first) return { ...counts, row: null };
    const { c, row, fingerprint } = first;
    const ticket = crypto.randomUUID();
    c.hourlyReview = { lease: ticket, fingerprint, revision: row.revision, action: "reserved", at: now, until: now + leaseTime };
    return { ok: true, row: { ...row, lease: ticket } };
  }
  const c = book.state.claims.find(claim => claim.id === id);
  const r = c?.hourlyReview;
  if (!r || !lease || r.lease !== lease || holds.includes(sha256Hex(id))) return blocked;
  if (op === "receipt") return receipt(book, c, lease);
  if (op !== "commit" || r.action !== "reserved" || now >= r.until ||
      !["accept", "triage", "reject", "rework", "hold"].includes(action)) return blocked;
  const current = candidate(book, c, now, holds);
  if (!current || r.fingerprint !== current.fingerprint || r.revision !== c.submissionRevision) return blocked;
  const { row } = current;
  let note = typeof input.note === "string" ? input.note.trim().replace(/\s+/g, " ") : "";
  if (note.length < 8 || note.length > 280 || privateDetails(note) || /https?:\/\/|\S+@\S+/.test(note)) return blocked;
  if (action === "rework" && (row.returned || row.mathType)) return blocked;
  if (row.expired && !["reject", "hold"].includes(action)) return blocked;
  if (row.expired && action === "reject" && assigned(row.text)) return blocked;
  if (action === "triage") {
    if (!/^gh-expensify-[1-9]\d*$/.test(row.sourceJobId) || !allowsTriage(row.brief) ||
        !assigned(row.text) || row.expired) return blocked;
    note = "Triage credit only. The issue was already assigned. No implementation or testing credit.";
  }
  if (action === "accept" && assigned(row.text)) return blocked;
  if (row.mathType && action !== "hold") {
    const check = verifyMath(c);
    if (!check.ok || check.kind !== row.mathType || action === "triage") return blocked;
    if (action === "accept" && check.kind === "proof" && c.proof.kernel === "pending") {
      const result = book.recordKernelNow({ claimId: id, verdict: "pass", checker: check.checker, note: check.note, now });
      if (!result.ok) throw new Error("Kernel record failed");
    }
  }
  const prior = action === "rework" ? submittedHold(c) : null;
  const args = { claimId: id, submissionRevision: r.revision, version: c.versions?.length || 0, note, now };
  if (action !== "hold") {
    const size = book.state.ledger.length;
    const result = prior ? book.reworkClaim(args) : book.reviewClaim({ ...args, decision: action === "reject" ? "reject" : "accept" });
    if (!result.ok || result.replayed || result.ledger || size !== book.state.ledger.length) throw new Error("Unpaid decision failed");
    if (prior) c.reworkPrior = prior;
    if (action === "triage") c.reviewScope = "triage";
  }
  c.hourlyReview = { lease, revision: r.revision, action, at: now, note, status: c.status };
  return receipt(book, c, lease);
}
