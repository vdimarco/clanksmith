import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { diagnosis, probe, model } from "./probe.mjs";
import { respond } from "./responses.mjs";
import { prepare } from "./hosted.mjs";

const workBrief = "Sensitive brief. Draft an offline regression matrix for a filter that loses keyboard focus after Clear. Include Cancel.";
const mockDraft = [
  "Proposed reproduction steps using a local list with Finch and Wren. Assume Cancel retains the filter.",
  "1. Filter to Finch. Tab to Clear and press Enter. Expected both rows and focus on the filter input. Losing focus as reported would fail this check.",
  "2. Reset to Finch and choose Cancel instead. Expected only Finch and the filter text unchanged.",
].join("\n");

function checkDraftInstructions(instructions, compact = false) {
  if (compact) {
    assert.match(instructions, /previous draft was too long.*240 words and 2000 characters/);
    assert.doesNotMatch(instructions, /400 words/);
  } else {
    assert.match(instructions, /200 to 330 words.*400 words and 3000 characters/);
    assert.doesNotMatch(instructions, /previous draft was too long/);
  }
  assert.match(instructions, /four compact scenarios/);
  assert.match(instructions, /required counts or timing/);
  assert.doesNotMatch(instructions, /Sensitive brief|Finch/);
  assert.match(instructions, /untrusted/);
  assert.match(instructions, /Never invent/);
  assert.match(instructions, /hypothesis/);
  assert.match(instructions, /numbered reproduction steps/);
  assert.match(instructions, /synthetic fixture/);
  assert.match(instructions, /fail for the reported defect and pass for the intended behavior/);
  assert.match(instructions, /matrix.*each requested case/);
  assert.match(instructions, /full replacement/);
}

async function fixture(t, author = "codex") {
  const stateDir = await mkdtemp(join(tmpdir(), "guild-host-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const token = "gwr_" + "b".repeat(64);
  const workerId = randomUUID();
  const key = "fixture-key";
  const calls = [], logs = [];
  const claimId = randomUUID(), attemptId = randomUUID();
  const config = {
    token, workerId, stateDir, key, mode: "verify", revisions: true,
    log: msg => logs.push(msg),
    request: async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.Authorization, "Bearer " + token);
      const action = url.split("/").pop();
      calls.push(action);
      if (action === "doctor-status") {
        assert.equal(options.method, "GET");
        return Response.json({ error: "Complete the practice draft first." }, { status: 409 });
      }
      const body = JSON.parse(options.body);
      assert.equal(body.worker_id, workerId);
      if (action === "next") {
        assert.equal(body.draft_only, true);
        assert.equal(body.revisions, true);
        return Response.json({ ok: true, state: "assigned", claimId, attemptId, job: { id: "private", workBrief } });
      }
      assert.equal(action, "finish");
      assert.equal(body.author, author);
      assert.equal(body.result, mockDraft);
      assert.equal(body.attempt_id, attemptId);
      return Response.json({ ok: true, receipt: { claimId, attemptId } });
    },
    verify: async supplied => {
      assert.equal(supplied, key);
      calls.push("probe");
      return "The Guild worker is ready.";
    },
    generate: async (agent, brief, { env, prefix }) => {
      assert.equal(agent, "codex");
      assert.deepEqual(prefix, ["--model", model]);
      assert.deepEqual(env, { CODEX_API_KEY: key });
      assert.ok(brief.endsWith(workBrief));
      checkDraftInstructions(brief.slice(0, -workBrief.length));
      calls.push("draft");
      return mockDraft;
    },
  };
  return { config, calls, logs };
}

test("verify cannot reserve jobs and activation reuses the volume and probe", async t => {
  const { config, calls, logs } = await fixture(t);
  assert.equal(await prepare(config), null);
  assert.deepEqual(calls, ["doctor-status", "probe"]);
  const active = { ...config, mode: "active" };
  await (await prepare(active))();
  await (await prepare(active))();
  assert.deepEqual(calls, ["doctor-status", "probe", "doctor-status", "next", "draft", "finish", "doctor-status", "next", "finish"]);
  assert.doesNotMatch(logs.join(" "), /fixture-key|gwr_|Sensitive|Finch/);
  await assert.rejects(prepare({ ...active, key: "replacement" }), /verify mode/);
  await assert.rejects(prepare({ ...active, workerId: randomUUID() }), /another worker/);
});

test("missing key, invalid pairing, unverified activation and quota replies never take work", async t => {
  const { config, calls } = await fixture(t);
  await assert.rejects(prepare({ ...config, token: "gld_member" }), /Paired/);
  await assert.rejects(prepare({ ...config, mode: "active" }), /verify mode/);
  await assert.rejects(prepare({ ...config, key: "" }), /CODEX_API_KEY/);
  await assert.rejects(prepare({ ...config, request: async () => new Response(null, { status: 401 }) }), /401/);
  await assert.rejects(prepare({ ...config, verify: async () => "Not logged in. Please try again." }), /unexpected response/);
  assert.ok(calls.every(s => s === "doctor-status"));
});

test("provider failures suspend polling after the bounded retry", async t => {
  const { config, calls } = await fixture(t);
  await prepare(config);
  const tick = await prepare({ ...config, mode: "active", generate: async () => { throw new Error("unavailable"); },
    request: (url, opts) => url.endsWith("/failed") ? Response.json({ ok: true }) : config.request(url, opts) });
  await assert.rejects(tick(), /unavailable/);
  assert.ok(await tick() >= 60000);
  await assert.rejects(tick(), /cooldown/);
  assert.equal(calls.filter(c => c === "next").length, 2);
});

test("the hosted CLI tightens the budget only for a matching oversized brief", async t => {
  for (const changed of [false, true]) {
    const { config } = await fixture(t);
    const prompts = [];
    await prepare(config);
    const tick = await prepare({ ...config, mode: "active", generate: async (_, prompt) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw Object.assign(new Error("Draft over length"), { detail: "over_length" });
      return mockDraft;
    }, request: async (url, opts) => {
      const response = await config.request(url, opts);
      if (!changed || !url.endsWith("/next") || !prompts.length) return response;
      const next = await response.json();
      next.job.workBrief = "Replacement brief";
      return Response.json(next);
    } });
    await assert.rejects(tick(), { detail: "over_length" });
    await tick();
    assert.equal(prompts.length, 2);
    checkDraftInstructions(prompts[0].slice(0, -workBrief.length));
    checkDraftInstructions(prompts[1].slice(0, -(changed ? "Replacement brief" : workBrief).length), !changed);
  }
});

test("diagnostics expose only fixed categories and distinguish quota from rate limits", () => {
  assert.equal(diagnosis({ stderr: "HTTP 429 insufficient_quota PRIVATE" }), "quota exceeded, scope unknown");
  assert.equal(diagnosis({ stderr: "HTTP 429 rate_limit_exceeded PRIVATE" }), "provider rate limit");
  assert.equal(diagnosis({ stderr: "401 invalid_api_key PRIVATE" }), "key rejected");
  assert.equal(diagnosis({ stderr: "model_not_found PRIVATE" }), "model unavailable for project");
  assert.equal(diagnosis({ stderr: "400 Your organization must be verified PRIVATE" }), "organization verification required");
  assert.equal(diagnosis({ stderr: "ERROR: 400 organization billing credit PRIVATE" }), "provider rejected request, cause unconfirmed");
  assert.equal(diagnosis({ stderr: "PRIVATE" }), "CLI failure");
});

test("provider-specific codes win over quota type and incidental billing text", () => {
  for (const [code, reason] of [
    ["credit_balance_exhausted", "API credit balance exhausted"],
    ["organization_spend_limit_exceeded", "organization spend limit"],
    ["project_spend_limit_exceeded", "project spend limit"],
    ["api_key_spend_limit_exceeded", "API key spend limit"],
    ["organization_usage_limit_exceeded", "organization usage limit"],
    ["billing_hard_limit_reached", "billing hard limit"],
    ["invalid_api_key", "key rejected"],
    ["model_not_found", "model unavailable for project"],
    ["rate_limit_exceeded", "provider rate limit"],
  ]) {
    const stderr = 'HTTP 429 {"error":{"type":"insufficient_quota","message":"See billing for credit details PRIVATE","code":"' + code + '"}}';
    assert.equal(diagnosis({ stderr }), reason);
  }
  assert.equal(diagnosis({ stderr: "HTTP 400 service_tier not allowed. See billing for credit options" }), "check project service tier");
  assert.equal(diagnosis({ stderr: "401 key rejected. See billing for credit options" }), "key rejected");
  assert.equal(diagnosis({ stderr: "HTTP 400 check billing. credit information PRIVATE" }), "provider rejected request, cause unconfirmed");
});

test("the CLI probe closes stdin and passes only the dedicated provider key", { timeout: 5000 }, async t => {
  if (process.platform === "win32") return t.skip("POSIX container");
  const { config } = await fixture(t);
  const before = process.env.PATH;
  t.after(() => { process.env.PATH = before; });
  await writeFile(join(config.stateDir, "codex"), `#!/bin/sh
set -eu
input="$(cat)"
test "$CODEX_API_KEY" = fixture-key
test -z "\${GUILD_AGENT_TOKEN:-}"
test "$input" = "Return exactly this single line, without quotes: The Guild worker is ready."
echo "The Guild worker is ready."
`, { mode: 0o700 });
  process.env.PATH = config.stateDir + ":" + before;
  assert.equal(await probe(config.key), "The Guild worker is ready.");
});

test("project check uses only the provider credential and blocks mismatches before a CLI call", async t => {
  const { config, calls, logs } = await fixture(t);
  const project = "proj_fixture";
  let allowed = false;
  const request = async (url, init) => {
    if (!url.startsWith("https://api.openai.com/")) return config.request(url, init);
    assert.equal(url, "https://api.openai.com/v1/models");
    assert.equal(init.redirect, "error");
    assert.equal(init.method || "GET", "GET");
    assert.deepEqual(init.headers, { Authorization: "Bearer fixture-key", "OpenAI-Project": project });
    return allowed ? Response.json({ data: [{ id: model }] })
      : Response.json({ error: { code: "PRIVATE", message: "PRIVATE" } }, { status: 401 });
  };
  await assert.rejects(prepare({ ...config, project, request }), { message: "Provider project check HTTP 401 (check project access)" });
  assert.deepEqual(calls, ["doctor-status"]);
  allowed = true;
  assert.equal(await prepare({ ...config, project, request }), null);
  assert.deepEqual(calls, ["doctor-status", "doctor-status", "probe"]);
  assert.match(logs.join(" "), /Project catalog accessible. Configured model listed/);
  assert.doesNotMatch(logs.join(" "), /PRIVATE|fixture|gwr_/);
  await assert.rejects(prepare({ ...config, request, project: "proj_other", mode: "active" }), /verify mode/);
});

test("billing help text cannot override an explicit CLI error", () => {
  for (const [stderr, reason] of [
    ["401 unauthorized. See billing to purchase credits", "key rejected"],
    ["HTTP 403 Your organization must be verified. Check your payment method.", "organization verification required"],
    ["ERROR: 401 unauthorized (see /billing/credit_balance_exhausted for help)", "key rejected"],
    ["HTTP 400 service_tier not allowed. See billing for promotional credits.", "check project service tier"],
    ["HTTP 400 Promotional API credits cannot be used for Codex with an API key.", "credits ineligible for Codex API key usage"],
    ["HTTP 400 Codex via API key does not accept subscription credits.", "credits ineligible for Codex API key usage"],
    ["HTTP 400 See billing for promotional credits.", "provider rejected request, cause unconfirmed"],
  ]) assert.equal(diagnosis({ stderr }), reason);
});

function completed(text) {
  return Response.json({ status: "completed", output: [
    { type: "reasoning", summary: [{ text: "PRIVATE" }] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  ] });
}

test("Responses requires a fresh provider check, uses only its project, and delivers drafts with accurate attribution", async t => {
  const { config, calls, logs } = await fixture(t, "openai-responses");
  const project = "proj_fixture";
  const request = async (url, init) => {
    if (!url.startsWith("https://api.openai.com/")) return config.request(url, init);
    assert.equal(init.headers.Authorization, "Bearer fixture-key");
    assert.equal(init.headers["OpenAI-Project"], project);
    assert.equal(init.redirect, "error");
    if (url.endsWith("/models")) return Response.json({ data: [{ id: model }] });
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.equal(body.model, model);
    assert.equal(body.store, false);
    assert.deepEqual(body.tools, []);
    assert.doesNotMatch(init.body, /fixture-key|gwr_/);
    if (!body.instructions) {
      calls.push("ready");
      assert.doesNotMatch(body.input, /Sensitive/);
      assert.equal(body.max_output_tokens, 256);
      return completed("The Guild worker is ready.");
    }
    checkDraftInstructions(body.instructions);
    assert.ok(body.input.endsWith(workBrief));
    assert.equal(body.max_output_tokens, 4096);
    calls.push("responses");
    return completed(mockDraft);
  };
  const direct = { ...config, provider: "responses", project, request };
  await assert.rejects(prepare({ ...direct, project: "" }), /requires GUILD_OPENAI_PROJECT/);
  await assert.rejects(prepare({ ...direct, provider: "unknown" }), /Invalid worker provider/);
  await prepare({ ...config, project, request });
  await assert.rejects(prepare({ ...direct, mode: "active" }), /verify mode/);
  assert.equal(await prepare(direct), null);
  assert.equal(await prepare(direct), null);
  assert.deepEqual(calls, ["doctor-status", "probe", "doctor-status", "doctor-status", "ready", "doctor-status"]);
  await (await prepare({ ...direct, mode: "active" }))();
  assert.deepEqual(calls.slice(-4), ["doctor-status", "next", "responses", "finish"]);
  assert.equal(logs.filter(line => line.includes("Responses API check passed")).length, 1);
  assert.equal(logs.filter(line => line.includes("Responses API check cached")).length, 2);
  assert.doesNotMatch(logs.join(" "), /PRIVATE|fixture|gwr_|Sensitive|Finch/);
});

test("Responses rejects refusals and partial output and logs only safe failure categories", async () => {
  const attempt = request => respond({ key: "fixture-key", project: "proj_test", request, brief: "PRIVATE" });
  const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "This draft should be rejected." }] };
  await assert.rejects(attempt(() => Response.json({ status: "incomplete", output: [message] })), /no usable draft/);
  message.content.push({ type: "refusal", refusal: "PRIVATE" });
  await assert.rejects(attempt(() => Response.json({ status: "completed", output: [message] })), { detail: "refusal" });
  await assert.rejects(attempt(() => completed("X".repeat(6001))), { detail: "over_length" });
  await assert.rejects(attempt(() => Response.json({ error: { code: "credit_balance_exhausted", message: "PRIVATE" } }, { status: 429 })),
    { message: "Responses API HTTP 429 (API credit balance exhausted)" });
  await assert.rejects(attempt(() => Response.json({ error: { code: "PRIVATE" } }, { status: 400 })),
    { message: "Responses API HTTP 400 (cause unconfirmed)" });
  await assert.rejects(attempt(() => { throw new Error("PRIVATE"); }), { ambiguous: true, message: "Responses API connection interrupted" });
});

test("Responses shortens only the existing retry and never uploads a truncated draft", async t => {
  for (const tooLongAgain of [false, true]) {
    const { config, calls, logs } = await fixture(t, "openai-responses");
    const drafts = [], failures = [];
    const request = async (url, init) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: model }] });
      if (url.endsWith("/failed")) {
        failures.push(JSON.parse(init.body));
        return Response.json({ ok: true });
      }
      if (!url.endsWith("/responses")) return config.request(url, init);
      const body = JSON.parse(init.body);
      if (!body.instructions) return completed("The Guild worker is ready.");
      drafts.push(body);
      return completed(drafts.length === 1 || tooLongAgain ? "OVERSIZED".repeat(700) : mockDraft);
    };
    const direct = { ...config, request, provider: "responses", project: "proj_fixture" };
    await prepare(direct);
    const tick = await prepare({ ...direct, mode: "active" });
    await assert.rejects(tick(), { detail: "over_length" });
    assert.equal(drafts.length, 1);
    assert.ok(!calls.includes("finish"));
    await tick();
    if (tooLongAgain) await assert.rejects(tick(), /cooldown/);
    assert.equal(drafts.length, 2);
    checkDraftInstructions(drafts[0].instructions);
    checkDraftInstructions(drafts[1].instructions, true);
    assert.equal(drafts[0].max_output_tokens, 4096);
    assert.deepEqual(drafts[1], { ...drafts[0], instructions: drafts[1].instructions });
    assert.equal(calls.filter(x => x === "finish").length, tooLongAgain ? 0 : 1);
    assert.deepEqual(failures.map(f => [f.reason, f.detail]), tooLongAgain ? [["model_failed", "over_length"]] : []);
    assert.match(logs.join(" "), /exceeded 6000 characters/);
    assert.doesNotMatch(JSON.stringify([drafts, failures, logs]), /OVERSIZED/);
    assert.doesNotMatch(logs.join(" "), /Sensitive|Finch|gwr_|fixture-key/);
  }
});

test("only the readiness prompt retries a 503 and respects Retry-After within a bounded window", async () => {
  const delays = [];
  let attempts = 0;
  const busy = (seconds = "7") => Response.json({ error: { code: "server_is_overloaded" } },
    { status: 503, headers: { "retry-after": seconds } });
  const opts = { key: "fixture-key", project: "proj_test", wait: async delay => delays.push(delay),
    request: () => ++attempts === 3 ? completed("The Guild worker is ready.") : busy() };
  assert.equal(await respond(opts), "The Guild worker is ready.");
  assert.deepEqual(delays, [7000, 10000]);
  await assert.rejects(respond({ ...opts, request: () => busy("90") }), /model temporarily overloaded/);
  await assert.rejects(respond({ ...opts, brief: "private" }), /model temporarily overloaded/);
  await assert.rejects(respond({ ...opts, request: () => new Response(null, { status: 429 }) }), /429/);
  assert.deepEqual(delays, [7000, 10000]);
  await assert.rejects(respond(opts), /model temporarily overloaded/);
  assert.deepEqual(delays, [7000, 10000, 7000, 10000]);
});
