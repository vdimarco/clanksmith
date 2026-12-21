import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { FALLBACK_REPLY_MODEL, HERMES_URL } from "../x/compose.mjs";
import { gradeWriteup, heuristicGrade } from "./grade.mjs";
import { isNoDeliverable, isNoPayableFinding } from "./ev.mjs";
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
  assert.equal(claim.gradeHistory, undefined);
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
  const claims = renderAdmin({ state, notice: "", page: "claims" });
  const ledger = renderAdmin({ state, notice: "", page: "ledger" });
  assert.ok(claims.indexOf("Grade 90 of 100") < claims.indexOf("Grade 40 of 100"));
  assert.match(claims, /Privy wallet: 0x1111111111111111111111111111111111111111/);
  assert.match(claims, /Payout wallet: none yet/);
  assert.match(claims, /Model grade/);
  assert.match(claims, /Heuristic grade\. The model did not grade this write-up/);
  assert.match(claims, /The owner still approves/);
  assert.match(ledger, /Mark paid/);
  assert.equal((claims + ledger).includes("\u2014") || (claims + ledger).includes("\u2013"), false);
  assert.doesNotMatch(claims, /auto-approv/i);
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
  const logged = missed.lines.map((line) => JSON.parse(line));
  const line = logged.filter((entry) => entry.reason === "http").at(-1);
  assert.equal(line.event, "guild.grade");
  assert.equal(line.result, "fallback");
  assert.equal(line.reason, "http");
  assert.equal(line.status, 404);
  assert.equal(line.url, "inference-api.nousresearch.com/v1/chat/completions");
  assert.match(line.error, /Model not found/);
  assert.equal(logged.at(-1).reason, "workers_ai_missing");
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
  assert.equal(line.error, "Model not found");
  assert.equal(grade.lines.join("").includes("grade-test-key"), false);
});

test("Workers AI grades after every Nous model returns a credits 404", async () => {
  const models = [];
  let seen = null;
  const grade = await captureLogs(() => gradeWriteup(FINDING, {
    HERMES_API_KEY: "grade-test-key",
    REPLY_MODEL: "x-ai/grok-4.3",
    AI: {
      run(model, input) {
        seen = { model, input };
        return {
          choices: [{ message: { content: '{"score":81,"rationale":"Workers AI graded after Nous refused.","flags":[]}' } }],
        };
      },
    },
  }, async (url, init) => {
    const body = JSON.parse(init.body);
    models.push(body.model);
    assert.equal(url, HERMES_URL);
    return {
      ok: false,
      status: 404,
      json: async () => ({ error: { message: "requires available credits" } }),
    };
  }));
  assert.deepEqual(models, ["x-ai/grok-4.3", FALLBACK_REPLY_MODEL]);
  assert.equal(seen.model, "@cf/openai/gpt-oss-120b");
  assert.equal(seen.input.max_tokens, 1500);
  assert.equal(seen.input.temperature, 0);
  assert.deepEqual(Object.keys(seen.input).sort(), ["max_tokens", "messages", "temperature"]);
  assert.equal(seen.input.messages[1].content, FINDING);
  assert.equal(grade.value.source, "model");
  assert.equal(grade.value.score, 81);
  assert.equal(grade.value.httpStatus, 200);
  assert.equal(grade.value.model, "@cf/openai/gpt-oss-120b");
  assert.equal(/llama/i.test(grade.value.model), false);
  const http = grade.lines.map((line) => JSON.parse(line)).filter((line) => line.reason === "http");
  assert.equal(http.length, 2);
  assert.equal(http[0].status, 404);
  assert.equal(http[0].error, "Insufficient credits");
  assert.equal(grade.lines.join("").includes("grade-test-key"), false);
  assert.equal(JSON.stringify(grade.value).includes("\u2014") || JSON.stringify(grade.value).includes("\u2013"), false);
});

test("a missing or blank Nous key grades with Workers AI", async () => {
  const calls = [];
  const ai = {
    run(model, input) {
      calls.push({ model, input });
      return { response: '{"score":73,"rationale":"The response field graded the note.","flags":["short write-up"]}' };
    },
  };
  const missing = await captureLogs(() => gradeWriteup(FINDING, { AI: ai }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "@cf/openai/gpt-oss-120b");
  assert.equal(calls[0].input.max_tokens, 1500);
  assert.equal(calls[0].input.temperature, 0);
  assert.equal(calls[0].input.messages[0].role, "system");
  assert.equal(calls[0].input.messages[1].role, "user");
  assert.equal(missing.value.source, "model");
  assert.equal(missing.value.score, 73);
  assert.equal(missing.value.httpStatus, 200);
  assert.equal(missing.value.model, "@cf/openai/gpt-oss-120b");
  assert.deepEqual(missing.value.flags, ["short write-up"]);
  assert.equal(missing.lines.length, 0);

  const blank = await gradeWriteup(FINDING, {
    HERMES_API_KEY: "   ",
    AI: {
      run(model) {
        calls.push({ model });
        return { choices: [{ message: { content: '{"score":74,"rationale":"A blank key used Workers AI.","flags":[]}' } }] };
      },
    },
  });
  assert.equal(calls.at(-1).model, "@cf/openai/gpt-oss-120b");
  assert.equal(blank.source, "model");
  assert.equal(blank.score, 74);
  assert.equal(blank.httpStatus, 200);
  assert.equal(blank.model, "@cf/openai/gpt-oss-120b");
});

test("a Workers AI failure keeps the heuristic grade", async () => {
  const failed = await captureLogs(() => gradeWriteup(FINDING, {
    HERMES_API_KEY: "grade-test-key",
    REPLY_MODEL: "x-ai/grok-4.3",
    AI: {
      run() {
        throw new Error("workers ai down");
      },
    },
  }, async () => ({
    ok: false,
    status: 404,
    json: async () => ({ error: { message: "requires available credits. grade-test-key" } }),
  })));
  assert.equal(failed.value.source, "heuristic");
  assert.equal(failed.value.httpStatus, 404);
  assert.equal(failed.value.model, "x-ai/grok-4.3");
  const logged = failed.lines.map((line) => JSON.parse(line));
  const ai = logged.find((line) => line.reason === "workers_ai_error");
  assert.ok(ai);
  assert.equal(ai.error, undefined);
  assert.equal(failed.lines.join("").includes("grade-test-key"), false);

  const missingBinding = await captureLogs(() => gradeWriteup(FINDING, {}));
  assert.equal(missingBinding.value.source, "heuristic");
  const reasons = missingBinding.lines.map((line) => JSON.parse(line).reason);
  assert.equal(reasons[0], "workers_ai_missing");
  assert.equal(reasons.at(-1), "missing_key");

  const thrown = await captureLogs(() => gradeWriteup(FINDING, {
    AI: { run() { throw new Error("workers ai down"); } },
  }));
  assert.equal(thrown.value.source, "heuristic");
  assert.equal(thrown.value.httpStatus, undefined);
  const thrownReasons = thrown.lines.map((line) => JSON.parse(line).reason);
  assert.ok(thrownReasons.includes("workers_ai_error"));
  assert.equal(thrownReasons.at(-1), "missing_key");

  const ignoredResponse = await captureLogs(() => gradeWriteup(FINDING, {
    AI: {
      run() {
        return { choices: [], response: '{"score":99,"rationale":"Choices were present, so this response must not grade.","flags":[]}' };
      },
    },
  }));
  assert.equal(ignoredResponse.value.source, "heuristic");
  assert.ok(ignoredResponse.lines.map((line) => JSON.parse(line).reason).includes("workers_ai_empty"));
});

test("commit detection accepts a markdown label and a 7 to 40 hex sha", () => {
  const sha = "abc1234";
  const long = "a".repeat(40);
  const evidence = " I ran npm test. 12 passed. Expected the gate to hold. Actual: it held.";
  const accepted = [
    `Reviewed worker/guild/grade.mjs at commit ${sha}.${evidence}`,
    `Reviewed worker/guild/grade.mjs.\n**Commit:** ${sha}\n${evidence}`,
    `Reviewed worker/guild/grade.mjs.\nCommit: ${sha}\n${evidence}`,
    `Reviewed worker/guild/grade.mjs.\n**Commit:** \`${long}\`\n${evidence}`,
    `Reviewed worker/guild/grade.mjs.\nCommit: ${"ABCDEF0"}\n${evidence}`,
  ];
  for (const body of accepted) {
    const grade = heuristicGrade(body);
    assert.equal(grade.flags.includes("no commit"), false, body);
  }
  const missing = heuristicGrade(`Reviewed worker/guild/grade.mjs.${evidence}`);
  assert.ok(missing.flags.includes("no commit"));
  const short = heuristicGrade(`Reviewed worker/guild/grade.mjs at commit abc123.${evidence}`);
  assert.ok(short.flags.includes("no commit"));
  const huge = heuristicGrade(`Reviewed worker/guild/grade.mjs at commit ${"a".repeat(41)}.${evidence}`);
  assert.ok(huge.flags.includes("no commit"));
  assert.equal(missing.rationale.includes("\u2014") || missing.rationale.includes("\u2013"), false);
});

test("Workers AI uses a 15 second timeout and then the heuristic", async () => {
  const original = globalThis.setTimeout;
  let delay = null;
  globalThis.setTimeout = (fn, ms, ...args) => {
    delay = ms;
    return original(fn, 0, ...args);
  };
  try {
    const run = await captureLogs(() => gradeWriteup(FINDING, {
      AI: { run() { return new Promise(() => {}); } },
    }));
    assert.equal(delay, 15000);
    assert.equal(run.value.source, "heuristic");
    const reasons = run.lines.map((line) => JSON.parse(line).reason);
    assert.ok(reasons.includes("workers_ai_timeout"));
    assert.equal(reasons.at(-1), "missing_key");
  } finally {
    globalThis.setTimeout = original;
  }
});

test("primary and fallback models receive the same redacted saved brief and draft", async () => {
  const inputs = [];
  const brief = "Write a layout test plan for finance@example.org without running it.";
  const draft = "On a narrow screen, confirm that both labels wrap. Control with a wider display.";
  const grade = await captureLogs(() => gradeWriteup(draft, {
    HERMES_API_KEY: "test-only",
    AI: { run(_model, {messages}) {
      inputs.push(messages);
      return {response: JSON.stringify({score:84, rationale:"Both cases are present.", flags:[]})};
    } }
  }, async (_url,init) => {
    assert.equal(init.redirect,"manual");
    inputs.push(JSON.parse(init.body).messages);
    return new Response("",{status:404});
  }, {brief}));
  assert.ok(inputs.length > 1);
  for (const messages of inputs) {
    assert.deepEqual(JSON.parse(messages[1].content), { brief:brief.replace("finance@example.org","[email removed]"), draft });
    assert.match(messages[0].content,/proposal or test plan/);
  }
  assert.equal(grade.value.briefUsed,true);
  const denied = await gradeWriteup(draft, {AI:{run(){inputs.push("unexpected");}}}, undefined, {brief:"Do not disclose. Bearer example12345"});
  assert.equal(denied.restricted,true);
  assert.equal(inputs.includes("unexpected"),false);
});

test("heuristic grades cap empty hold memos and keep genuine findings", () => {
  const pad = " Background notes from the listing without a file path or commit. ".repeat(28);
  const memos = [
    "**Status:** Unverified candidate. Not ready for submission. No specific vulnerability, affected component, source code, or impact is established. Expected a finding. Actual: none observed.",
    "**Disposition:** No reportable vulnerability established. Recommended action: Hold submission pending new evidence. Expected a finding. Actual: none established.",
    "**Disposition — Hold for evidence.** The supplied material establishes a bounty opportunity but contains no reproducible security finding. Expected a defect. Actual: none named.",
    "**Status:** Incomplete — not ready for submission. The draft restates the listing and names no defect. Expected a finding. Actual: incomplete notes.",
    "**Review disposition — HOLD: insufficient evidence for a vulnerability submission** The supplied notes do not establish a defect. Expected a claim. Actual: insufficient evidence.",
    "**Status:** Insufficient evidence for a vulnerability submission. This memo records that the packet does not support a claim. Expected a named issue. Actual: the write-up remains a hold.",
    "**Disposition — Insufficient evidence for a vulnerability claim** This write-up identifies no specific defect. Expected a defect. Actual: none identified.",
  ];
  for (const memo of memos) {
    const body = memo + pad;
    assert.ok(body.length > 1800, body.slice(0, 48));
    const grade = heuristicGrade(body);
    assert.equal(grade.source, "heuristic", memo);
    assert.ok(grade.score <= 40, memo + " scored " + grade.score);
    assert.ok(grade.flags.includes("no finding"), memo);
    assert.ok(grade.flags.includes("hold memo"), memo);
    assert.ok(grade.flags.includes("no technical evidence"), memo);
    assert.equal(isNoPayableFinding({ grade }), true, memo);
    assert.equal(isNoDeliverable({ status: "submitted", grade }), true, memo);
  }

  const genuine = heuristicGrade("Reviewed worker/guild/quality.mjs and src/a.ts at commit abc1234. I ran npm test. 12 passed. Expected the gate to reject n/a. Actual: it rejected n/a. This is a specific vulnerability in the gate.");
  assert.ok(genuine.score > 40);
  assert.equal(genuine.flags.includes("no finding"), false);
  assert.equal(genuine.flags.includes("hold memo"), false);
  assert.equal(genuine.flags.includes("no technical evidence"), false);
  assert.equal(isNoPayableFinding({ grade: genuine }), false);
  assert.equal(isNoDeliverable({ status: "submitted", grade: genuine }), false);

  const evidencedHold = heuristicGrade("No issue found after reviewing contracts/Token.sol at commit abc1234. I ran forge test. 12 passed. Expected effect: the balance stays. Actual effect: the balance stays.");
  assert.ok(evidencedHold.score > 40);
  assert.equal(evidencedHold.flags.includes("hold memo"), false);
  assert.equal(evidencedHold.flags.includes("no technical evidence"), false);

  const ready = heuristicGrade("Reviewed worker/guild/grade.mjs at commit abc1234. I ran npm test. 12 passed. Expected a named defect. Actual: withdraw pays the caller. Ready for submission.");
  assert.ok(ready.score > 40);
  assert.equal(ready.flags.includes("hold memo"), false);
  assert.equal(ready.flags.includes("no finding"), false);
});

test("a malformed, refused or unfinished response cannot cause a zero or perfect score", async () => {
  const raw = score => JSON.stringify({score,rationale:"Test verdict."});
  const invalid = [null,false,"",[],101,-1,89.6].map(score => ({message:{content:raw(score)}}));
  invalid.push({message:{content:"", reasoning_content:raw(100)}},
    {finish_reason:"length",message:{content:raw(0)}}, {message:{refusal:"refused",content:raw(0)}});
  for (const choice of invalid) {
    const result = await captureLogs(() => gradeWriteup("Small example.", {AI:{run:()=>({choices:[choice]})}}));
    assert.equal(result.value.source,"heuristic");
  }
  const book = new GuildBook();
  book.state.claims.push({id:"m", status:"submitted",grade:{score:78,source:"model"}});
  assert.equal((await book.saveGrade({claimId:"m",grade:{score:null,source:"model"}})).ok,false);
  assert.equal((await book.saveGrade({claimId:"m",grade:{score:35,source:"model"},initialOnly:true})).ok,false);
  assert.equal(book.state.claims[0].grade.score,78);
});
