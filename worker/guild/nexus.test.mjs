import assert from "node:assert/strict";
import test from "node:test";
import { assessNexus } from "./nexus.mjs";

const env = { GUILD_NEXUS_KEY: "fixture-only" };
const input = {
  brief: "Write a private two-step proposal. Include a control and a pass condition.",
  draft: "1. Select dark mode. 2. Refresh. Pass if it persists. Control with the default theme. No tests ran.",
};
const review = {
  fit: 39, evidence: 38, clarity: 18, recommendation: "ready_for_review",
  reason: "The proposal includes both the requested control and the pass condition.", next: "none",
};
const model = "accounts/fireworks/models/example-1";
const reply = (content = JSON.stringify(review)) => ({
  model, usage: { cost: 0.003 },
  choices: [{ finish_reason: "stop", message: { role: "assistant", content, reasoning_content: "Private reasoning" } }],
});
const fake = data => async () => Response.json(data);

test("Nexus sends only the supplied brief and draft once and returns an advisory score", async () => {
  const calls = [];
  const result = await assessNexus({ ...input, claim: "private", email: "hidden@example.org" }, env, async (...args) => {
    calls.push(args);
    return Response.json(reply());
  });
  assert.equal(calls.length, 1);
  const [[url, init]] = calls;
  assert.equal(url, "https://api.fireworks.ai/inference/v1/chat/completions");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.authorization, "Bearer fixture-only");
  const { messages, ...options } = JSON.parse(init.body);
  assert.deepEqual(options, { model: "auto", temperature: 0, reasoning_effort: "low", max_tokens: 1800,
    response_format: { type: "json_object" } });
  assert.deepEqual(messages.map(m => m.role), ["system", "user"]);
  assert.match(messages[0].content, /administrative completeness only/);
  assert.match(messages[0].content, /Never assess technical correctness/);
  assert.match(messages[0].content, /Do not require implementation/);
  assert.deepEqual(JSON.parse(messages[1].content), input);
  assert.deepEqual(result, { ...review, score: 95, model, costUSD: 0.003 });
});

test("scope and evidence are relative to the actual brief, including revision and ambiguous cases", async () => {
  const other = { ...input, brief: "Deliver an implementation plus before and after results." };
  for (const [recommendation, next] of [["revise", "Identify the missing deliverable."],
    ["needs_context", "Ask the owner to clarify the scope."]]) {
    const verdict = { ...review, fit: 0, evidence: 0, clarity: 20, recommendation, next,
      reason: "The brief requests observed results but the draft describes a proposal." };
    const data = reply(JSON.stringify(verdict));
    delete data.usage;
    const result = await assessNexus(other, env, fake(data));
    assert.deepEqual(result, { ...verdict, model, costUSD: null, score: 20 });
  }
});

test("ordinary technical references survive email redaction in both inputs", async () => {
  let sent;
  const reference = "A basic regression proposal for https://github.com/org/repo/issues/123 and @scope/ui, src/theme.ts:9, version 1.2.3.";
  await assessNexus({ brief: reference + " Owner <name+label@example.org>", draft: "From 山田@example.org. " + reference },
    env, async (_, init) => { sent = init.body; return Response.json(reply()); });
  assert.doesNotMatch(sent, /example\.org|name\+label|山田/);
  assert.deepEqual(JSON.parse(JSON.parse(sent).messages[1].content), {
    brief: reference + " Owner <[email removed]>", draft: "From [email removed]. " + reference,
  });
});

test("a reason may describe evidence categories and a reported zero cost stays zero", async () => {
  const reason = "The plan includes the requested categories: test cases, controls and expected results.";
  const data = reply(JSON.stringify({ ...review, reason }));
  data.usage.cost = 0;
  const result = await assessNexus(input, env, fake(data));
  assert.equal(result.reason, reason);
  assert.equal(result.costUSD, 0);
});

test("input checks refuse secrets, contact details and oversize inputs before any request", async () => {
  let calls = 0;
  const send = async () => { calls++; return Response.json(reply()); };
  for (const bad of ["Bearer abc123", "gwr_12345678", "sk-proj-abcdefgh", "fw_123456789",
    "-----BEGIN PRIVATE KEY-----", "GUILD_NEXUS_KEY=private-string", '{"access_token":"abcdef"}',
    "https://user:pass@example.org", "https://example.org/?token=secret", "DM @handle", "phone: (555) 123-4567",
    "+1 202 555 0137", "name＠example.org", "Discord: member", "https://t.me/member", env.GUILD_NEXUS_KEY]) {
    for (const field of ["brief", "draft"]) {
      await assert.rejects(assessNexus({ ...input, [field]: input[field] + " " + bad }, env, send),
        { message: "Redact private details before review" });
    }
  }
  for (const value of [null, {}, "", "  ", "a".repeat(18001)]) {
    await assert.rejects(assessNexus({ ...input, brief: value }, env, send), /Invalid review input/);
  }
  for (const key of [undefined, "", "invalid key", "test\nvalue"]) {
    await assert.rejects(assessNexus(input, { GUILD_NEXUS_KEY: key }, send), /Nexus configuration missing/);
  }
  assert.equal(calls, 0);
});

test("strict output rejects malformed, incomplete, unsafe or non-administrative responses", async () => {
  for (const patch of [{ score: 100 }, { fit: 41 }, { evidence: -1 }, { clarity: 20.5 }, { clarity: "9" },
    { recommendation: "accept" }, { reason: "   " }, { reason: "m".repeat(601) }, { next: null },
    { reason: "See example.com." }, { reason: "Ask a@example.org." }, { reason: env.GUILD_NEXUS_KEY },
    { reason: "Run the test command." }, { reason: "You should modify the settings." },
    { next: "Install a package." }, { reason: "<script>bad</script>" }]) {
    await assert.rejects(assessNexus(input, env, fake(reply(JSON.stringify({ ...review, ...patch })))),
      { message: "Invalid Nexus response" });
  }
  const choice = reply().choices[0];
  for (const data of [null, reply("malformed"), reply('{"fit":1,' + JSON.stringify(review).slice(1)),
    { ...reply(), error: "private" }, { ...reply(), model: "unsuitable model" }, { ...reply(), model: null },
    { ...reply(), model: "https://example.org" },
    { ...reply(), choices: [choice, choice] }, { ...reply(), choices: [{ ...choice, finish_reason: "length" }] },
    { ...reply(), choices: [{ ...choice, message: { ...choice.message, tool_calls: [{}] } }] }]) {
    await assert.rejects(assessNexus(input, env, fake(data)), { message: "Invalid Nexus response" });
  }
});

test("provider errors never leak details or trigger retries, secondary models or logs", async t => {
  const log = t.mock.method(console, "log", () => {});
  const secret = env.GUILD_NEXUS_KEY + input.draft;
  for (const [fetch, message] of [
    [() => { throw new Error(secret); }, "Nexus request failed"],
    [() => { throw new DOMException(secret, "TimeoutError"); }, "Nexus request timed out"],
    [() => Response.redirect("https://example.invalid/", 307), "Nexus HTTP 307"],
    [() => new Response(secret, { status: 429 }), "Nexus HTTP 429"],
    [() => new Response(secret), "Invalid Nexus response"],
  ]) {
    const request = t.mock.fn(fetch);
    await assert.rejects(assessNexus(input, env, request), { message });
    assert.equal(request.mock.callCount(), 1);
  }
  assert.equal(log.mock.callCount(), 0);
});
