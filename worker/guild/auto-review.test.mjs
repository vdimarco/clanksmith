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

test("a live accept writes the ledger and one undo puts the claim back", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m1", handle: "ada", status: "active" });
  book.state.claims.push({
    id: "older", memberId: "m1", status: "accepted", title: "Older", submittedAt: 1,
  });
  book.state.claims.push({
    id: "c1", memberId: "m1", handle: "ada", status: "submitted", title: "Clear pass",
    sourceJobId: "gh-expensify-1", jobId: "draft-gh-expensify-1", amount: "10", currency: "USD",
    submittedAt: 2, workResult: TEXT,
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Names the file and the test output.", flags: [] },
  });
  const decision = decideReview(reviewFacts({
    text: TEXT, sourceJobId: "gh-expensify-1", amount: "10", currency: "USD",
    grade: { score: 95, source: "model", model: "x-ai/grok-4.3", rationale: "Names the file and the test output.", flags: [] },
    priorFinished: true,
  }));
  const applied = await book.applyAutoReview({
    expected: (await book.autoReviewQueue({ claimId: "c1" }))[0],
    claimId: "c1", action: decision.action, reasons: decision.reasons, note: decisionNote(decision), dryRun: false, now: 3,
  });
  assert.equal(applied.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === "c1").status, "accepted");
  assert.equal(book.state.ledger.length, 1);
  assert.equal(book.state.ledger[0].auto, true);
  assert.equal(book.state.ledger[0].status, "owed");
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
  assert.match(html, /waiting for Vaughn/);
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
    sourceJobId: "gh-expensify-9", amount: "10", currency: "USD", submittedAt: 2, workResult: TEXT,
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
