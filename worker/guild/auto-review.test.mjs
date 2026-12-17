import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild, sweepAutoReview } from "../guild.mjs";
import { AUTO_REVIEW, decideReview, decisionNote, reviewFacts } from "./auto-review.mjs";

const TEXT = "No issue found after reviewing worker/guild/grade.mjs at commit abc1234. I ran npm test. 4 passed. Expected the gate to hold. Actual: it held. See https://example.com/notes";

function facts(overrides = {}) {
  return reviewFacts({
    text: TEXT,
    sourceJobId: "gh-expensify-1",
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Names the file and the test output.", flags: [] },
    priorFinished: true,
    priorRejected: false,
    ...overrides,
  });
}

test("clear passes auto-accept, clear misses return, and hard calls wait", () => {
  assert.equal(AUTO_REVIEW.enabled, true);
  assert.equal(AUTO_REVIEW.dryRun, false);
  assert.equal(AUTO_REVIEW.acceptScore, 90);
  assert.equal(AUTO_REVIEW.reworkScore, 40);
  const accept = decideReview(facts());
  assert.equal(accept.action, "accept");
  assert.match(decisionNote(accept), /Accepted automatically/);
  const rework = decideReview(facts({
    grade: { score: 30, source: "model", model: "x-ai/grok-4.3", rationale: "The note names no file.", flags: ["short write-up"] },
  }));
  assert.equal(rework.action, "rework");
  assert.match(decisionNote(rework), /Returned automatically/);
  assert.match(decisionNote(rework), /short write-up/);
  assert.equal(decideReview(facts({ grade: { score: 75, source: "model", model: "x-ai/grok-4.3", rationale: "Mixed.", flags: [] } })).action, "hold");
  assert.equal(decideReview(facts({ sourceJobId: "lead-paraloom" })).action, "hold");
  assert.equal(decideReview(facts({ amount: "2", currency: "ETH" })).action, "hold");
  assert.equal(decideReview(facts({ priorFinished: false })).action, "hold");
  assert.equal(decideReview(facts({ priorRejected: true })).action, "hold");
  assert.equal(decideReview(facts({
    grade: { score: 95, source: "model", model: "@cf/openai/gpt-oss-120b", rationale: "Fallback.", flags: [] },
  })).action, "hold");
  assert.equal(decideReview(facts({
    proof: { kernel: "pending", static: "pass" },
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Fine.", flags: [] },
  })).action, "hold");
  assert.equal(decideReview(facts({ secondScore: 70 })).action, "hold");
  const seeded = [
    facts(),
    facts({ grade: { score: 22, source: "model", model: "x-ai/grok-4.3", rationale: "Too thin.", flags: ["no file path"] } }),
    facts({ grade: { score: 80, source: "model", model: "x-ai/grok-4.3", rationale: "Borderline.", flags: [] } }),
    facts({ sourceJobId: "lead-one" }),
    facts({ proof: { kernel: "pending", static: "pass" } }),
    facts({ priorFinished: false }),
  ].map((row) => decideReview(row).action);
  assert.deepEqual(seeded, ["accept", "rework", "hold", "hold", "hold", "hold"]);
});

test("an unpaid automatic acceptance leaves the ledger empty and one undo puts the claim back", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m1", handle: "ada", status: "active" });
  book.state.claims.push({
    id: "older", memberId: "m1", status: "accepted", title: "Older", submittedAt: 1,
  });
  book.state.claims.push({
    id: "c1", memberId: "m1", handle: "ada", status: "submitted", title: "Clear pass",
    sourceJobId: "gh-expensify-1", jobId: "draft-gh-expensify-1",
    submittedAt: 2, workResult: TEXT,
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Names the file and the test output.", flags: [] },
  });
  const decision = decideReview(reviewFacts({
    text: TEXT, sourceJobId: "gh-expensify-1",
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Names the file and the test output.", flags: [] },
    priorFinished: true,
  }));
  const applied = await book.applyAutoReview({
    expected: (await book.autoReviewQueue({ claimId: "c1" }))[0],
    claimId: "c1", action: decision.action, reasons: decision.reasons, note: decisionNote(decision), dryRun: false, now: 3,
  });
  assert.equal(applied.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === "c1").status, "accepted");
  assert.equal(book.state.ledger.length, 0);
  const undone = await book.undoAutoReview({ claimId: "c1", now: 4 });
  assert.equal(undone.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === "c1").status, "submitted");
  assert.equal(book.state.ledger.length, 0);

  book.state.claims.push({
    id: "c2", memberId: "m1", handle: "ada", status: "submitted", title: "Clear miss",
    sourceJobId: "gh-expensify-2", submittedAt: 5, workResult: "Too short.",
    grade: { score: 20, source: "model", model: "x-ai/grok-4.3", rationale: "The note names no file.", flags: ["short write-up"] },
  });
  const miss = decideReview(reviewFacts({
    text: "Too short.", sourceJobId: "gh-expensify-2",
    grade: { score: 20, source: "model", model: "x-ai/grok-4.3", rationale: "The note names no file.", flags: ["short write-up"] },
    priorFinished: true,
  }));
  assert.equal(miss.action, "rework");
  const returned = await book.applyAutoReview({
    expected: (await book.autoReviewQueue({ claimId: "c2" }))[0],
    claimId: "c2", action: "rework", reasons: miss.reasons, note: decisionNote(miss), dryRun: false, now: 6,
  });
  assert.equal(returned.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === "c2").status, "open");
  assert.match(book.state.claims.find((row) => row.id === "c2").note, /Returned automatically/);
  assert.equal((await book.undoAutoReview({ claimId: "c2", now: 7 })).ok, true);
  assert.equal(book.state.claims.find((row) => row.id === "c2").status, "submitted");
});

test("the admin page shows the Vaughn queue and can undo a dry run record", async () => {
  const book = new GuildBook();
  const env = {
    GUILD: { async get() { return null; }, async put() {}, async list() { return { keys: [], list_complete: true }; } },
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: "review-secret",
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  book.state.members.push({ id: "m1", handle: "ada", email: "ada@example.com", status: "active" });
  book.state.claims.push({
    id: "c-hold", memberId: "m1", handle: "ada", status: "submitted", title: "Needs Vaughn",
    sourceJobId: "lead-bounty", submittedAt: Date.now(), workResult: TEXT,
    grade: { score: 96, source: "model", model: "x-ai/grok-4.3", rationale: "Strong.", flags: [] },
    autoReview: { action: "hold", reasons: ["real-money bounty"], at: Date.now(), dryRun: false, applied: false, undone: false },
  });
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer review-secret" },
  }), env);
  const html = await page.text();
  assert.match(html, /waiting for the Guild owner/);
  const claim = await handleGuild(new Request("https://clanksmith.com/guild/admin/claim?id=c-hold", {
    headers: { authorization: "Bearer review-secret" },
  }), env);
  const review = await claim.text();
  assert.match(review, /Automatic hold/);
  assert.match(review, /real-money bounty/);
  assert.match(review, /Undo automatic decision/);
  assert.equal(review.includes("\u2014") || review.includes("\u2013"), false);
  const undo = await handleGuild(new Request("https://clanksmith.com/guild/admin/auto-review/undo", {
    method: "POST",
    headers: { authorization: "Bearer review-secret", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ claimId: "c-hold" }),
  }), env);
  assert.equal((await undo.json()).ok, true);
  assert.equal(book.state.claims[0].autoReview.undone, true);
});

function nousReply(score, model) {
  return async (_url, init) => {
    const body = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ score, rationale: "The note names a file and a test result.", flags: [], model: body.model }) } }],
      }),
    };
  };
}

test("a fallback grade is regraded through Nous before a live decision", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m1", handle: "ada", status: "active" });
  book.state.claims.push({ id: "older", memberId: "m1", status: "accepted", submittedAt: 1 });
  book.state.claims.push({
    id: "c-fallback", memberId: "m1", handle: "ada", status: "submitted", title: "Fallback",
    sourceJobId: "gh-expensify-9", submittedAt: 2, workResult: TEXT,
    grade: { score: 40, source: "model", model: "@cf/openai/gpt-oss-120b", rationale: "Workers AI.", flags: [] },
  });
  const env = {
    GUILD_BOOK: book,
    HERMES_API_KEY: "grade-test-key",
    REPLY_MODEL: "x-ai/grok-4.3",
    GUILD_FETCH: nousReply(95),
  };
  const swept = await sweepAutoReview(env, { claimId: "c-fallback" });
  assert.equal(swept.results[0].action, "accept");
  const claim = book.state.claims.find((row) => row.id === "c-fallback");
  assert.equal(claim.status, "accepted");
  assert.equal(claim.grade.model, "x-ai/grok-4.3");
  assert.equal(claim.grade.source, "model");

  book.state.claims.push({
    id: "c-border", memberId: "m1", handle: "ada", status: "submitted", title: "Border",
    sourceJobId: "gh-expensify-8", submittedAt: 3, workResult: TEXT,
    grade: { score: 80, source: "model", model: "x-ai/grok-4.3", rationale: "Mixed.", flags: [] },
  });
  env.GUILD_FETCH = nousReply(55);
  const border = await sweepAutoReview(env, { claimId: "c-border" });
  assert.equal(border.results[0].action, "hold");
  const held = book.state.claims.find((row) => row.id === "c-border");
  assert.equal(held.status, "submitted");
  assert.match(held.autoReview.reasons.join(" "), /disagreement/);
  assert.equal(held.autoReview.second.score, 55);
});

test("automatic review refuses a draft revised while grading", async () => {
  const book = new GuildBook();
  const claim = { id: "changed", status: "submitted", memberId: "m1", workResult: "First draft" };
  book.state.claims.push(claim);
  const expected = (await book.autoReviewQueue())[0];
  claim.workResult = "Second draft";
  const result = await book.applyAutoReview({ expected, claimId: claim.id, action: "accept", now: 10 });
  assert.equal(result.ok, false);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.autoReview, undefined);
  assert.equal(book.state.ledger.length, 0);
});

test("a resubmission gets a fresh decision, even for identical text and timestamps", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m", status: "active" });
  const claim = { id: "c", jobId: "ui", memberId: "m", status: "open", expiresAt: 5000, claimedAt: 1 };
  book.state.claims.push(claim);
  const args = { memberId: "m", claimId: "c", result: TEXT, now: 100 };
  const first = await book.finishWork(args);
  const [before] = await book.autoReviewQueue();
  assert.equal((await book.applyAutoReview({ claimId: "c", expected: before, action: "rework", now: 100 })).ok, true);
  assert.equal((await book.finishWork({ ...args, result: "TODO" })).ok, false);
  assert.equal(claim.autoReview.action, "rework");
  const next = await book.finishWork(args);
  assert.ok(next.submissionRevision > first.submissionRevision);
  assert.equal((await book.finishWork(args)).replayed, true);
  assert.equal(claim.autoReviewHistory.length, 1);
  assert.equal((await book.saveGrade({ claimId: "c", submissionRevision: first.submissionRevision, grade: { score: 99 } })).ok, false);
  assert.equal((await book.applyAutoReview({ claimId: "c", expected: before, action: "accept", now: 101 })).ok, false);
  const [current] = await book.autoReviewQueue();
  assert.equal((await book.applyAutoReview({ claimId: "c", expected: current, action: "hold", now: 102 })).ok, true);
  assert.deepEqual(await book.autoReviewQueue(), []);
  await book.undoAutoReview({ claimId: "c", now: 103 });
  assert.deepEqual(await book.autoReviewQueue(), []);
});

test("a failed resubmission reaches the owner instead of looping through automatic rework", async () => {
  const book = new GuildBook();
  const oldDecision = { action: "rework", at: 10, applied: true, prior: { submittedAt: 1, version: 0 } };
  const result = "I couldn’t submit the private review for /jobs/ui because finish_guild_work isn’t available in this session. No tests were run.";
  const claim = { id: "returned", memberId: "m", jobId: "ui", status: "submitted", submittedAt: 20, workResult: result,
    autoReview: oldDecision, grade: { source: "model", model: "nous-test", score: 10, flags: ["no tests"] } };
  book.state.claims.push({ id: "older", memberId: "m", status: "accepted" }, claim,
    { id: "held", status: "submitted", submittedAt: 1, autoReview: { action: "hold", at: 10 } });
  await book.repairSubmissions({ now: 30 });
  await book.repairSubmissions({ now: 31 });
  assert.deepEqual(claim.autoReviewHistory, [oldDecision]);
  assert.deepEqual((await book.autoReviewQueue()).map(row => row.id), ["returned"]);
  const swept = await sweepAutoReview({ GUILD_BOOK: book });
  assert.deepEqual(swept.results, [{ claimId: "returned", action: "hold", ok: true }]);
  assert.equal(claim.status, "submitted");
  assert.match(claim.autoReview.reasons.join(" "), /already returned/);
  await book.settleStaleHolds({ now: 32 });
  assert.equal(claim.status, "submitted");
  assert.deepEqual((await sweepAutoReview({ GUILD_BOOK: book })).results, []);
  assert.equal(book.state.ledger.length, 0);
});

test("startup catch-up processes only pending resubmissions", async () => {
  const book = new GuildBook();
  const grade = { score: 10, source: "model", model: "nous-test" };
  const setup = { memberId: "m", status: "submitted", submittedAt: 20, workResult: TEXT, grade };
  book.state.claims.push({ ...setup, id: "new" },
    { ...setup, id: "recovered", autoReviewHistory: [{ at: 1, action: "rework" }], submissionRevision: 1 },
    { ...setup, id: "resubmitted", submissionRevision: 2 },
    { ...setup, id: "decided", submissionRevision: 2, autoReview: { at: 21, action: "hold" } });
  const result = await sweepAutoReview({ GUILD_BOOK: book }, { resubmissionsOnly: true });
  assert.deepEqual(result.results.map(row => [row.claimId, row.ok]), [["recovered", true], ["resubmitted", true], ["decided", true]]);
  assert.equal(book.state.claims.find((row) => row.id === "decided").status, "open");
  assert.equal(book.state.claims.find((row) => row.id === "new").status, "submitted");
  assert.deepEqual((await book.autoReviewQueue()).map(row => row.id), ["new"]);
  assert.deepEqual((await sweepAutoReview({ GUILD_BOOK: book }, { resubmissionsOnly: true })).results, []);
});

test("review, rework and undo forms opened on an older submission cannot change the new one", async () => {
  const book = new GuildBook();
  const claim = { id: "c", status: "submitted", submissionRevision: 2, autoReview: { action: "hold", at: 20 } };
  book.state.claims.push(claim);
  const env = { GUILD_BOOK: book, X_REVIEW_TOKEN: "test-review" };
  for (const path of ["review", "rework", "auto-review/undo"]) {
    for (const revision of [undefined, "1"]) {
      const body = new URLSearchParams({ claim_id: "c", decision: "accept", version: "0" });
      if (revision) body.set("submission_revision", revision);
      const response = await handleGuild(new Request("https://clanksmith.com/guild/admin/" + path, {
        method: "POST", headers: { authorization: "Bearer test-review", accept: "application/json" }, body,
      }), env);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error, /Reload the latest submission/);
    }
  }
  assert.equal(claim.status, "submitted");
  assert.equal(claim.autoReview.undone, undefined);
  assert.equal(book.state.ledger.length, 0);
});

test("a transient grading outage backs off and the next available sweep resumes it", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m1", status: "active" });
  book.state.claims.push(
    { id: "previous", memberId: "m1", status: "accepted", submittedAt: 1 },
    { id: "retry", memberId: "m1", jobId: "draft-ui", status: "submitted", workResult: TEXT, submittedAt: 2 },
  );
  let calls = 0;
  const env = { GUILD_BOOK: book, HERMES_API_KEY: "fixture", REPLY_MODEL: "x-ai/grok-4.3",
    GUILD_FETCH: async () => {
      calls++;
      return Response.json({ error: "Provider unavailable" }, { status: 503 });
    } };
  const initial = await sweepAutoReview(env);
  assert.equal(initial.results[0].action, "retry");
  assert.ok(initial.results[0].retryAt > Date.now());
  assert.equal(book.state.claims[1].autoReview, undefined);
  assert.deepEqual((await sweepAutoReview(env)).results, []);
  const before = calls;
  const restored = new GuildBook(structuredClone(book.state));
  env.GUILD_BOOK = restored;
  env.GUILD_FETCH = (...args) => { calls++; return nousReply(95)(...args); };
  const snapshot = await restored.adminState({ now: Date.now(), jobs: [] });
  assert.equal(snapshot.overview.action.review, 0);
  assert.equal(snapshot.claims[1].reviewStatus.owner, "grader");
  assert.deepEqual((await sweepAutoReview(env)).results, []);
  assert.equal(calls, before);
  restored.state.claims[1].autoReviewRetry.retryAt = Date.now() - 1;
  const recovered = await sweepAutoReview(env);
  assert.equal(recovered.results[0].action, "accept");
  assert.equal(restored.state.claims[1].status, "accepted");
  assert.equal(restored.state.claims[1].autoReviewRetry, undefined);
});

test("independent review and the manual queue share ownership through quota and completion", async () => {
  const book = new GuildBook();
  const now = Date.now();
  book.state.members.push({ id: "m1", status: "active", workLimit: 1, reviewAll: true });
  const claim = {
    id: "queued", memberId: "m1", workerId: "local", jobId: "draft-gh-expensify-1", sourceJobId: "gh-expensify-1",
    automatic: true, autoRevise: true, workAuthor: "codex", status: "submitted", workResult: TEXT,
    submittedAt: now, reviewQueued: true, grade: { source: "model", model: "nous-fixture", score: 72 },
    autoReview: { action: "hold", reasons: ["independent review is already queued"], at: now },
  };
  book.state.claims.push(claim);
  const reservation = await book.nextDraftReview({ memberId: "m1", workerId: "local", now, reserve: true });
  assert.equal(reservation.state, "assigned");
  await book.saveDraftReview({ memberId: "m1", workerId: "local", claimId: "queued", now, version: 0, failure: "quota_limited" });
  const status = (await book.adminState({ now })).claims[0].reviewStatus;
  assert.equal(status.owner, "independent");
  assert.ok(status.retryAt > now);
  assert.equal((await book.adminState({ now })).overview.action.review, 0);
  const rendered = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims", {
    headers: { authorization: "Bearer fixture" },
  }), { GUILD_BOOK: book, X_REVIEW_TOKEN: "fixture" });
  const html = await rendered.text();
  assert.match(html, /0 waiting for the Guild owner/);
  assert.match(html, /independent reviewer reached its usage limit/);
  const fallback = await book.adminState({ now: status.escalateAt });
  assert.equal(fallback.claims[0].reviewStatus.owner, "owner");
  assert.equal(fallback.overview.action.review, 1);
  // A successful advisory result also retires a previously recorded queue hold
  // without losing its history.
  book.state.members[0].reviewAll = false;
  await book.saveDraftReview({ memberId: "m1", workerId: "local", claimId: "queued", now, version: 0,
    model: "claude-sonnet-test", text: "READY\nThe fixture has adequate evidence." });
  assert.equal(claim.reviewQueued, undefined);
  assert.equal(claim.autoReview, undefined);
  assert.equal(claim.autoReviewHistory[0].action, "hold");
  assert.equal((await book.autoReviewQueue())[0].id, "queued");
});

test("a rejection from an older admin tab cannot discard open rework", async () => {
  const book = new GuildBook();
  book.state.claims.push({ id: "c", status: "submitted", submissionRevision: 2 });
  await book.returnToRework({ claimId: "c", submissionRevision: 2, note: "Check the layout.", now: 10 });
  const lateReject = await book.review({ claimId: "c", decision: "reject", submissionRevision: 2, now: 11 });
  assert.equal(lateReject.ok, false);
  assert.match(lateReject.error, /no longer awaiting review/);
  assert.equal(book.state.claims[0].status, "open");
});

test("real-money leads go directly to the owner without contacting the grading provider", async () => {
  const book = new GuildBook();
  const now = Date.now();
  book.state.members.push({ id: "m", status: "active" });
  book.state.claims.push(
    { id: "first", memberId: "m", status: "submitted", submittedAt: now - 2, sourceJobId: "lead-fixture", workResult: TEXT },
    { id: "second", memberId: "m", status: "submitted", submittedAt: now - 1, sourceJobId: "lead-fixture", workResult: TEXT,
      grade: { score: 96, source: "model", model: "fixture" } },
  );
  let calls = 0;
  const result = await sweepAutoReview({
    GUILD_BOOK: book, HERMES_API_KEY: "fixture",
    GUILD_FETCH: async () => { calls++; return new Response(null, { status: 503 }); },
  });
  assert.equal(calls, 0);
  assert.deepEqual(result.results.map(row => row.action), ["hold", "hold"]);
  for (const claim of book.state.claims) {
    assert.equal(claim.autoReviewRetry, undefined);
    assert.ok(claim.autoReview.reasons.includes("real-money bounty"));
  }
  const view = await book.adminState({ now });
  assert.equal(view.overview.action.review, 2);
  assert.deepEqual(view.claims.map(row => row.reviewStatus.owner), ["owner", "owner"]);
});

test("expired revisions and late independent feedback leave the decision with the owner", async () => {
  const book = new GuildBook();
  const past = Date.now() - 49 * 60 * 60 * 1000;
  const now = Date.now();
  book.state.members.push({ id: "m", status: "active", workLimit: 1, reviewAll: true });
  const fixture = {
    memberId: "m", status: "submitted", submittedAt: past, workerId: "local", automatic: true,
    autoRevise: true, workAuthor: "codex", sourceJobId: "gh-expensify-fixture",
    jobId: "draft-gh-expensify-fixture", workResult: TEXT, reviewQueued: true,
    reviewAttemptAt: past, reviewAttemptVersion: 0,
  };
  const revision = { ...fixture, id: "rev",
    revisionRequest: { id: "old", round: 1, queuedAt: past, feedback: "Add a mobile case." } };
  const independent = { ...fixture, id: "review" };
  book.state.claims.push(revision, independent);
  const before = await book.adminState({ now });
  assert.equal(before.overview.action.review, 2);
  assert.equal(before.claims[0].revisionExpired, true);
  const next = await book.nextWork({ memberId: "m", workerId: "local", revisions: true, jobs: [], now });
  assert.notEqual(next.state, "revision");
  assert.equal(revision.revisionRequest.startedAt, undefined);

  const argumentsForRevision = { memberId: "m", workerId: "local", claimId: "rev", version: 1, now };
  revision.revisionRequest.startedAt = past + 1000;
  const stale = await book.updateWorkerDraft({ ...argumentsForRevision, action: "finish-revision",
    requestId: "old", result: TEXT + " This also covers phone layout." });
  assert.equal(stale.obsolete, true);
  assert.equal(revision.workResult, TEXT);

  assert.equal((await book.review({ claimId: "rev", decision: "revise", note: "Add a mobile case.", version: 0, now })).ok, true);
  assert.notEqual(revision.revisionRequest.id, "old");
  const late = await book.saveDraftReview({ memberId: "m", workerId: "local", claimId: "review", now, version: 0,
    text: "READY\nThe fixture can be accepted.", model: "claude-sonnet-test" });
  assert.equal(late.obsolete, true);
  assert.equal(independent.reviewText, undefined);
  assert.equal(independent.status, "submitted");
  const owners = (await book.adminState({ now })).claims.map(row => row.reviewStatus.owner);
  assert.deepEqual(owners, ["independent", "owner"]);
});

test("a missing score cannot trigger automatic rework", () => {
  for (const score of [null, undefined, false, ""]) {
    const decision = decideReview(facts({grade:{score, source:"model", model:"test", flags:[]}}));
    assert.equal(decision.action, "hold");
  }
});

test("a sweep recovers an interrupted grade with the original brief, keeping the draft in review", async () => {
  const book = new GuildBook();
  const brief = "Summarize the evidence in a short paragraph.";
  book.state.members.push({ id: "one", handle: "one", status: "active", workLimit: 2 });
  book.state.claims.push({
    id: "recovery", memberId: "one", jobId: "draft-fixture", status: "submitted", submittedAt: 1,
    reviewBrief: brief, workResult: TEXT, grade: { score: 58, source: "heuristic" },
  });
  const inputs = [];
  const env = { GUILD_BOOK: book, AI: { run(_model, { messages }) {
    inputs.push(JSON.parse(messages[1].content));
    return { response: JSON.stringify({ score: 77, rationale: "The summary matches.", flags: [] }) };
  } } };
  const run = await sweepAutoReview(env, { claimId: "recovery" });
  assert.deepEqual(inputs, [{ brief, draft: TEXT }]);
  assert.equal(run.results[0]?.action, "hold");
  const claim = book.state.claims[0];
  assert.equal(claim.grade.score, 77);
  assert.equal(claim.grade.briefUsed, true);
  assert.equal(claim.status, "submitted");
  assert.equal(book.state.ledger.length, 0);
  await sweepAutoReview(env, { claimId: "recovery" });
  assert.equal(inputs.length, 1);
});

test("payout and specialist holds precede either score cutoff and survive a restart", async () => {
  const cases = [
    { amount: "10", currency: "USD" }, { currency: "CAD" }, { amount: "0" }, { amount: 0 },
    { amount: "0.001", currency: "ETH" }, { payLine: "Reward of 10 USDC" }, { commissioned: true },
    { outcome: "pending" }, { paidAmount: "1" }, { sourceJobId: "draft-lead-example" },
    { requiresSpecialistReview: true }, { kind: "bug_bounty" }, { boardBrief: "A specialist must review this." },
    { title: "Security review" }, { programUrl: "https://hackenproof.com/example" },
    { proof: { kernel: "pending", static: "pass" } }, { sourceJobId: "draft-math-proof-example" },
    { sourceJobId: "math-3sat-6-18-1" }, { sourceJobId: "prize-plan-test" }, { sourceJobId: "prox-test" },
  ];
  for (const extra of cases) {
    for (const score of [1, 80, 99]) {
      const book = new GuildBook();
      book.state.members.push({ id: "m", status: "active" });
      const claim = { id: "test", memberId: "m", submittedAt: 10, status: "submitted", workResult: TEXT,
        grade: { score, source: "model", model: "fixture" }, ...extra };
      book.state.claims.push({ id: "previous", memberId: "m", status: "accepted" }, claim);
      const [expected] = await book.autoReviewQueue();
      assert.ok(expected.ownerHold, JSON.stringify(extra));
      for (const action of ["accept", "rework", "retry"]) {
        const forced = await book.applyAutoReview({ claimId: claim.id, expected, action, now: 11 });
        assert.equal(forced.ok, false);
      }
      let calls = 0;
      const result = await sweepAutoReview({ GUILD_BOOK: book, HERMES_API_KEY: "fixture",
        GUILD_FETCH: async () => { calls++; return new Response(null, { status: 503 }); } });
      assert.deepEqual(result.results, [{ claimId: claim.id, action: "hold", ok: true }]);
      assert.equal(calls, 0);
      const restored = new GuildBook(structuredClone(book.state));
      await restored.repairSubmissions({ now: 15 });
      assert.deepEqual((await sweepAutoReview({ GUILD_BOOK: restored })).results, []);
      assert.equal(restored.state.claims[1].status, "submitted");
      assert.deepEqual(restored.state.ledger, []);
    }
  }
});

test("assignment-only flags and partial prices survive claim creation and leave the owner in control", async () => {
  for (const extra of [{ kind: "bug_bounty" }, { specialistReview: true }, { currency: "USD" },
    { workBrief: "Requires specialist review." }, { programUrl: "https://immunefi.com/example" }]) {
    const book = new GuildBook();
    const member = { id: "m", status: "active" };
    book.state.members.push(member);
    const { claim } = book.createClaim(member, { id: "job", title: "Example", ...extra }, 10, 10000);
    const submitted = await book.finishWork({ memberId: member.id, claimId: claim.id, result: TEXT, now: 20 });
    assert.equal(submitted.ownerReviewOnly, true);
    const [candidate] = await book.autoReviewQueue();
    assert.ok(candidate.ownerHold);
    const manual = await book.review({ claimId: claim.id, decision: "reject", now: 40 });
    assert.equal(manual.ok, true);
    assert.deepEqual(book.state.ledger, []);
  }
});

test("a ledger entry added during grading or independent review invalidates the pending result", async () => {
  const book = new GuildBook();
  const now = Date.now();
  const ctx = { memberId: "m", workerId: "local", now };
  book.state.members.push({ id: "m", status: "active", workLimit: 1, reviewAll: true });
  const row = { ...ctx, id: "test", status: "submitted", sourceJobId: "gh-expensify-123", automatic: true,
    autoRevise: true, submittedAt: now, workResult: TEXT, workAuthor: "codex" };
  book.state.claims.push(row);
  const [expected] = await book.autoReviewQueue();
  book.state.ledger.push({ claimId: row.id, memberId: "m", currency: "CAD", memberAmount: "1", status: "owed" });
  const original = structuredClone(book.state.ledger);
  assert.equal((await book.applyAutoReview({ claimId: row.id, expected, action: "accept", now })).ok, false);
  Object.assign(row, { reviewQueued: true, reviewAttemptAt: now, autoReviewRetry: { retryAt: now + 10000 } });
  const late = await book.saveDraftReview({ ...ctx, claimId: row.id, version: 0, text: "READY\nTest", model: "fixture" });
  assert.equal(late.obsolete, true);
  assert.equal((await book.nextDraftReview({ ...ctx, reserve: true })).pending, 0);
  assert.equal((await book.adminState({ now })).claims[0].reviewStatus.owner, "owner");
  assert.equal((await book.workerOverview({ now })).claims[0].reviewStatus.owner, "owner");
  assert.equal(row.status, "submitted");
  assert.deepEqual(book.state.ledger, original);
});
