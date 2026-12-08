import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { gradeWriteup, heuristicGrade } from "./grade.mjs";
import { renderAdmin } from "./pages.mjs";

const FINDING = "No issue found after reviewing contracts/Token.sol at commit abc1234. I read the transfer function. Expected effect: the balance stays. Actual effect: the balance stays.";

test("the heuristic grades a passing write-up and an LLM grade replaces it without approving", async () => {
  const heuristic = heuristicGrade(FINDING);
  assert.equal(heuristic.source, "heuristic");
  assert.ok(heuristic.score >= 0 && heuristic.score <= 100);
  assert.match(heuristic.rationale, /Heuristic grade/);
  assert.equal(heuristic.rationale.includes("\u2014") || heuristic.rationale.includes("\u2013"), false);

  let seenKey = "";
  const grade = await gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key", REPLY_MODEL: "x-ai/grok-4.3" }, async (url, init) => {
    seenKey = init.headers.authorization;
    assert.equal(url, "https://inference-api.nousresearch.com/v1/chat/completions");
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"score":91,"rationale":"The note names a file and a commit.","flags":["no repro"]}' } }] }),
    };
  });
  assert.equal(seenKey, "Bearer grade-test-key");
  assert.equal(grade.source, "model");
  assert.equal(grade.score, 91);
  assert.deepEqual(grade.flags, ["no repro"]);
  assert.equal(JSON.stringify(grade).includes("grade-test-key"), false);

  const fallback = await gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key" }, async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: { content: "not json" } }] }),
  }));
  assert.equal(fallback.source, "heuristic");

  const offline = await gradeWriteup(FINDING, {});
  assert.equal(offline.source, "heuristic");

  const book = new GuildBook();
  const member = await book.upsertJoin({ email: "grade@example.com", handle: "grader", now: 1 });
  await book.saveLink({ memberId: member.member.id, tokenHash: "g", expiresAt: 50, now: 1 });
  await book.consumeLink({ tokenHash: "g", sessionHash: "s", sessionExpires: 100, agentTokenHash: "a", agentToken: "gld_test", now: 2 });
  const job = { id: "job-grade", title: "Grade me", url: "/jobs/job-grade", payLine: "1 ETH", amount: "1", currency: "ETH" };
  const claimed = await book.claim({ memberId: member.member.id, job, now: 3 });
  const finished = await book.finishWork({ memberId: member.member.id, claimId: claimed.claim.id, result: FINDING, now: 4 });
  assert.equal(finished.passedGate, true);
  const claim = book.state.claims.find((row) => row.id === claimed.claim.id);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.grade.source, "heuristic");
  const saved = await book.saveGrade({
    claimId: claim.id,
    grade: { score: 100, rationale: "Strong evidence.", flags: ["none"], source: "model" },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.status, "submitted");
  assert.equal(claim.status, "submitted");
  assert.equal(book.state.ledger.length, 0);
});

test("the review page sorts by grade and shows the payout wallet", () => {
  const state = {
    settings: { memberBps: 8000 },
    members: [
      { id: "m1", handle: "ada", email: "ada@example.com", payout: "0x1111111111111111111111111111111111111111", payoutSource: "privy", status: "active" },
      { id: "m2", handle: "bea", email: "bea@example.com", payout: "", status: "active" },
    ],
    claims: [
      { id: "c-low", memberId: "m2", handle: "bea", status: "submitted", title: "Low", jobId: "j-low", url: "/jobs/j-low", amount: "1", currency: "ETH", workResult: FINDING, grade: { score: 40, rationale: "Thin notes.", flags: ["short write-up"], source: "heuristic" } },
      { id: "c-high", memberId: "m1", handle: "ada", status: "submitted", title: "High", jobId: "j-high", url: "/jobs/j-high", amount: "2", currency: "ETH", workResult: FINDING, grade: { score: 90, rationale: "Names the file and the commit.", flags: [], source: "model" } },
    ],
    ledger: [
      { id: "led-1", memberId: "m1", handle: "ada", status: "owed", memberAmount: "1.6", guildAmount: "0.4", currency: "ETH", memberBps: 8000, guildBps: 2000, gross: "2", jobId: "j-high" },
    ],
    commissions: [],
  };
  const html = renderAdmin({ state, notice: "" });
  assert.ok(html.indexOf("Grade 90 of 100") < html.indexOf("Grade 40 of 100"));
  assert.match(html, /Privy wallet: 0x1111111111111111111111111111111111111111/);
  assert.match(html, /Payout wallet: none yet/);
  assert.match(html, /The owner still approves/);
  assert.match(html, /Mark paid/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.doesNotMatch(html, /auto-approv/i);
});
