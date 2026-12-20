import assert from "node:assert/strict";
import test from "node:test";
import { decideReview, protectedReviewReason, reviewFacts } from "../guild/auto-review.mjs";
import { emptyBook, GuildBook } from "../guild/book.mjs";
import { sha256Hex } from "../guild/proof.mjs";

const now = Date.now();
const memberId = "member";
const workerId = crypto.randomUUID();
const sourceJobId = "market-" + "b".repeat(32);
const jobId = "draft-" + sourceJobId;
const result = "A private planning draft describing two proposed local checks and their expected outcomes.";
const feedback = "Please revise the private draft with additional detail.";

// Exercise restored claims with only the reserved identifiers left as evidence.
function fixture(overrides = {}) {
  const state = emptyBook();
  const claim = {
    id: crypto.randomUUID(), jobId, sourceJobId, memberId, workerId, automatic: true,
    title: "Private task", reviewBrief: "Draft a private plan.", workAuthor: "openai-responses",
    status: "submitted", claimedAt: now - 1000, expiresAt: now + 600000,
    submittedAt: now - 500, submissionRevision: 1, workResult: result,
    ...overrides,
  };
  state.members.push({ id: memberId, status: "active", workLimit: 3, reviewAll: true });
  state.claims.push(claim);
  const book = new GuildBook(state);
  const args = { memberId, workerId, claimId: claim.id, attemptId: claim.id, pairedWorker: true, now };
  return { book, claim, args };
}

test("market jobs cannot enter the manual board, submission path or agent view", async () => {
  const { book, claim, args } = fixture({
    automatic: false, status: "open", note: feedback, workResult: "", submittedAt: 0,
  });
  const jobs = [sourceJobId, jobId].map(id => ({ id, title: claim.title }));
  for (const job of jobs) assert.equal((await book.claim({ ...args, job })).ok, false);
  assert.equal((await book.submit({ ...args, jobId, url: "https://example.org/draft" })).ok, false);
  book.member(memberId).releaseLog = [{ jobId, title: claim.title }];
  const view = await book.agentView({ memberId, jobs, now });
  for (const key of ["jobs", "claims", "rework", "released"]) assert.deepEqual(view[key], []);
  assert.doesNotMatch(JSON.stringify(view), /Private task|private draft/);
  assert.equal(book.state.claims.length, 1);
  assert.equal(claim.status, "open");
});

test("only the assigned paired worker with the current attempt can act on a private market lease", async () => {
  const { book, claim, args } = fixture({ status: "open", workResult: "", submittedAt: 0 });
  for (const change of [{ pairedWorker: false }, { workerId: crypto.randomUUID() }, { attemptId: "" }, { attemptId: crypto.randomUUID() }]) {
    const request = { ...args, ...change, result };
    assert.equal((await book.checkWork(request)).ok, false);
    assert.equal((await book.finishWork(request)).ok, false);
    assert.equal((await book.declineWork({ ...request, reason: "Unavailable" })).ok, false);
    assert.equal((await book.updateWorkerDraft({ ...request, action: "failed", reason: "model_failed" })).ok, false);
    assert.equal(claim.status, "open");
  }
  assert.equal((await book.declineWork({ ...args, reason: "Unavailable" })).ok, true);
  assert.equal(claim.status, "released");
});

test("the reserved ID alone holds market drafts out of grading, independent review, Nexus and hourly review", async () => {
  const { book, claim, args } = fixture();
  for (const evidence of [{ jobId }, { sourceJobId }, { marketDraft: true }])
    assert.match(protectedReviewReason(evidence), /owner review/);
  for (const score of [5, 100]) {
    const grade = { score, source: "model", model: "fixture" };
    assert.equal(decideReview(reviewFacts({ ...claim, grade })).action, "hold");
    assert.equal((await book.saveGrade({ ...args, grade })).ok, false);
  }
  assert.equal((await book.claimsToRegrade(args)).ok, false);
  assert.deepEqual((await book.claimsToRegrade({})).claims, []);
  assert.deepEqual(await book.autoReviewQueue({ now }), []);
  assert.equal((await book.nextDraftReview({ ...args, reserve: true })).state, "waiting");
  assert.equal((await book.enqueueNexus({ now })).private, 1);
  assert.deepEqual((await book.reserveNexus({ now })).tasks, []);
  const holds = Array.from({ length: 9 }, (_, index) => sha256Hex(String(index)));
  assert.equal((await book.hourlyReview({ input: { op: "reserve" }, holds, now })).row, null);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.grade, undefined);
  assert.equal(claim.reviewQueued, undefined);
});

test("an older review reservation or revision request cannot change the stored text", async () => {
  const { book, claim, args } = fixture({ reviewAttemptAt: now - 100, reviewAttemptVersion: 0 });
  const review = await book.saveDraftReview({ ...args, version: 0, model: "claude-sonnet-fixture", text: "READY\nThe draft addresses the assignment." });
  assert.equal(review.obsolete, true);
  assert.equal(claim.reviewText, undefined);
  claim.revisionRequest = { id: "old-request", round: 1, source: "Guild owner", queuedAt: now - 100, startedAt: now - 50 };
  const revision = await book.updateWorkerDraft({ ...args, action: "finish-revision", requestId: "old-request",
    version: 1, result: "A replacement draft with the proposed changes to src/Menu.js and their expected behavior." });
  assert.equal(revision.obsolete, true);
  assert.equal(claim.workResult, result);
  assert.equal(claim.submissionRevision, 1);
});

test("owner decisions on a market draft allow only unpaid approval or rejection", async () => {
  const { book, claim, args } = fixture();
  const accept = { ...args, decision: "accept", submissionRevision: 1 };
  for (const price of [{ gross: "2" }, { currency: "NEAR" }, { gross: "0.01", currency: "USD" }])
    assert.equal((await book.review({ ...accept, ...price })).ok, false);
  const priced = fixture({ amount: "5", currency: "USD" });
  assert.equal((await priced.book.review({ ...priced.args, decision: "accept" })).ok, false);
  assert.equal(priced.book.state.ledger.length, 0);
  assert.equal((await book.review({ ...args, decision: "revise", version: 0, note: feedback })).ok, false);
  assert.equal((await book.updateWorkerDraft({ ...args, action: "request-revision", version: 0, feedback })).ok, false);
  assert.equal((await book.returnToRework({ ...args, note: feedback })).ok, false);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.revisionRequest, undefined);
  assert.equal((await book.review(accept)).claim.status, "accepted");
  assert.equal((await book.review(accept)).replayed, true);
  assert.equal((await book.review({ ...accept, gross: "4", currency: "USD" })).ok, false);
  assert.equal((await book.recordUpstreamLink({ ...args, url: "https://example.org/result" })).ok, false);
  assert.equal((await book.recordPayoutOutcome({ ...args, outcome: "paid", paidAmount: 5, paidCurrency: "USD" })).ok, false);
  assert.equal(claim.outcome, undefined);
  assert.equal(book.state.ledger.length, 0);
  const other = fixture();
  assert.equal((await other.book.review({ ...other.args, decision: "reject" })).claim.status, "rejected");
});

test("an inconsistent market ledger record cannot trigger a payment or payout notice", async () => {
  const { book, claim } = fixture({ status: "accepted" });
  const ledger = { id: "ledger", jobId, claimId: claim.id, status: "owed", payoutNotices: { approved: { dueAt: now } } };
  book.state.ledger.push(ledger);
  assert.equal((await book.markPaid({ ledgerId: ledger.id, reference: "receipt", now })).ok, false);
  assert.deepEqual(await book.claimDuePayoutNotes({ now }), []);
  assert.equal(ledger.status, "owed");
});
