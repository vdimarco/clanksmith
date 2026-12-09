import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { FALLBACK_REPLY_MODEL, HERMES_URL } from "../x/compose.mjs";
import { gradeWriteup, heuristicGrade } from "./grade.mjs";
import { renderAdmin } from "./pages.mjs";

function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((value) => ({ value, lines }));
}

const FINDING = "No issue found after reviewing contracts/Token.sol at commit abc1234. I read the transfer function. Expected effect: the balance stays. Actual effect: the balance stays.";

test("the heuristic grades a passing write-up and an LLM grade replaces it without approving", async () => {
  const heuristic = heuristicGrade(FINDING);
  assert.equal(heuristic.source, "heuristic");
  assert.ok(heuristic.score >= 0 && heuristic.score <= 100);
  assert.match(heuristic.rationale, /Heuristic grade/);
  assert.equal(heuristic.rationale.includes("\u2014") || heuristic.rationale.includes("\u2013"), false);

  let seenKey = "";
  let seenBody = null;
  const grade = await gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key", REPLY_MODEL: "x-ai/grok-4.3" }, async (url, init) => {
    seenKey = init.headers.authorization;
    seenBody = JSON.parse(init.body);
    assert.equal(url, HERMES_URL);
    assert.equal(init.headers["content-type"], "application/json");
    assert.equal(init.headers.accept, "application/json");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"score":91,"rationale":"The note names a file and a commit.","flags":["no repro"]}' } }] }),
    };
  });
  assert.equal(seenBody.model, "x-ai/grok-4.3");
  assert.equal(seenBody.stream, false);
  assert.equal(seenBody.reasoning_effort, "low");
  assert.equal(seenBody.messages[0].role, "system");
  assert.equal(seenBody.messages[1].role, "user");
  assert.equal(seenKey, "Bearer grade-test-key");
  assert.equal(grade.source, "model");
  assert.equal(grade.score, 91);
  assert.deepEqual(grade.flags, ["no repro"]);
  assert.equal(JSON.stringify(grade).includes("grade-test-key"), false);

  const fallbackRun = await captureLogs(() => gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key" }, async () => ({
    ok: true,
    status: 200,
    json: async () => ({ choices: [{ message: { content: "not json" } }] }),
  })));
  assert.equal(fallbackRun.value.source, "heuristic");
  const fallbackLog = JSON.parse(fallbackRun.lines.at(-1));
  assert.equal(fallbackLog.event, "guild.grade");
  assert.equal(fallbackLog.result, "fallback");
  assert.equal(fallbackLog.reason, "bad_json");
  assert.equal(fallbackLog.status, 200);
  assert.equal(fallbackRun.lines.join("").includes("grade-test-key"), false);

  const offlineRun = await captureLogs(() => gradeWriteup(FINDING, {}));
  assert.equal(offlineRun.value.source, "heuristic");
  assert.equal(JSON.parse(offlineRun.lines.at(-1)).reason, "missing_key");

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
  assert.match(html, /Model grade/);
  assert.match(html, /Heuristic grade\. The model did not grade this write-up/);
  assert.match(html, /The owner still approves/);
  assert.match(html, /Mark paid/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.doesNotMatch(html, /auto-approv/i);
});

test("a write-up that did not run, or has no command and no output, stays at 50 or below", () => {
  const skipped = heuristicGrade("I didn't clone the repo or run anything. See worker/guild/quality.mjs for the note. ".repeat(2));
  assert.ok(skipped.score <= 50);
  assert.ok(skipped.flags.includes("did not run"));
  const bare = heuristicGrade("Reviewed worker/guild/quality.mjs at commit abc1234. I read the function and the comments around the gate.");
  assert.ok(bare.score <= 50);
  assert.ok(bare.flags.includes("no command or output"));
  assert.ok(bare.flags.includes("no file path") === false);
  const slash = heuristicGrade(("The note says n/a and/or yes/no and a/b after a careful read of the handler. ").repeat(3));
  assert.ok(slash.flags.includes("no file path"));
  assert.ok(slash.score <= 50);
  const ran = heuristicGrade("Reviewed worker/guild/quality.mjs and src/a.ts. I ran npm test. 12 passed. Expected the gate to reject n/a. Actual: it rejected n/a.");
  assert.ok(ran.score > 50);
  assert.equal(ran.flags.includes("no file path"), false);
});

test("the grade request retries without reasoning_effort and reads content parts", async () => {
  const calls = [];
  const parts = await captureLogs(() => gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key" }, async (url, init) => {
    calls.push(JSON.parse(init.body));
    assert.equal(url, HERMES_URL);
    if (calls.length === 1) return { ok: false, status: 400, json: async () => ({ error: { message: "reasoning_effort is not supported" } }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: [{ type: "text", text: '{"score":77,"rationale":"The parts parser found the JSON.","flags":[]}' }] } }],
      }),
    };
  }));
  assert.equal(calls[0].reasoning_effort, "low");
  assert.equal(calls[1].reasoning_effort, undefined);
  assert.equal(parts.value.source, "model");
  assert.equal(parts.value.score, 77);
  assert.equal(parts.lines.length, 0);

  const denied = await captureLogs(() => gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key" }, async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: { message: "invalid api key grade-test-key" } }),
  })));
  assert.equal(denied.value.source, "heuristic");
  const line = JSON.parse(denied.lines.at(-1));
  assert.equal(line.reason, "http_auth");
  assert.equal(line.status, 401);
  assert.equal(denied.lines.join("").includes("grade-test-key"), false);
});

test("the grade request uses the Nous chat completions URL and a 404 names that path", async () => {
  const exact = "https://inference-api.nousresearch.com/v1/chat/completions";
  let seen = "";
  let body = null;
  const grade = await gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key", REPLY_MODEL: "x-ai/grok-4.3" }, async (url, init) => {
    seen = url;
    body = JSON.parse(init.body);
    assert.equal(init.headers.authorization, "Bearer grade-test-key");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"score":88,"rationale":"The note names a file.","flags":[]}' } }] }),
    };
  });
  assert.equal(seen, exact);
  assert.equal(seen, HERMES_URL);
  assert.equal(body.model, "x-ai/grok-4.3");
  assert.equal(body.reasoning_effort, "low");
  assert.equal(grade.source, "model");
  assert.equal(grade.score, 88);

  const missed = await captureLogs(() => gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key" }, async () => ({
    ok: false,
    status: 404,
    json: async () => ({ error: { message: "Model not found. grade-test-key" } }),
  })));
  assert.equal(missed.value.source, "heuristic");
  const line = JSON.parse(missed.lines.at(-1));
  assert.equal(line.event, "guild.grade");
  assert.equal(line.result, "fallback");
  assert.equal(line.reason, "http");
  assert.equal(line.status, 404);
  assert.equal(line.url, "inference-api.nousresearch.com/v1/chat/completions");
  assert.match(line.error, /Model not found/);
  assert.equal(missed.lines.join("").includes("grade-test-key"), false);
});

test("a model-not-found 404 retries the fallback model on the same chat URL", async () => {
  const models = [];
  const grade = await captureLogs(() => gradeWriteup(FINDING, { HERMES_API_KEY: "grade-test-key", REPLY_MODEL: "x-ai/grok-4.3" }, async (url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    assert.equal(url, HERMES_URL);
    if (body.model === "x-ai/grok-4.3") {
      return { ok: false, status: 404, json: async () => ({ status: 404, message: "Model 'x-ai/grok-4.3' not found. key grade-test-key" }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"score":84,"rationale":"The fallback model graded the note.","flags":[]}' } }] }),
    };
  }));
  assert.deepEqual(models, ["x-ai/grok-4.3", FALLBACK_REPLY_MODEL]);
  assert.equal(grade.value.source, "model");
  assert.equal(grade.value.model, FALLBACK_REPLY_MODEL);
  assert.equal(grade.value.httpStatus, 200);
  assert.equal(grade.value.score, 84);
  const line = JSON.parse(grade.lines[0]);
  assert.equal(line.status, 404);
  assert.equal(line.url, "inference-api.nousresearch.com/v1/chat/completions");
  assert.match(line.error, /Model 'x-ai\/grok-4\.3' not found/);
  assert.equal(grade.lines.join("").includes("grade-test-key"), false);
});
