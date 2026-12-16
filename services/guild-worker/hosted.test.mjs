import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { diagnosis, probe, model } from "./probe.mjs";
import { prepare } from "./hosted.mjs";

async function fixture(t) {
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
        return Response.json({ ok: true, state: "assigned", claimId, attemptId, job: { id: "private", workBrief: "Sensitive brief" } });
      }
      assert.equal(action, "finish");
      assert.equal(body.author, "codex");
      assert.equal(body.result, "A successful mock private draft.");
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
      assert.match(brief, /Sensitive brief/);
      calls.push("draft");
      return "A successful mock private draft.";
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
  assert.doesNotMatch(logs.join(" "), /fixture-key|gwr_|Sensitive|successful mock/);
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
  assert.match(logs.join(" "), /API project accepted. Configured model listed/);
  assert.doesNotMatch(logs.join(" "), /PRIVATE|fixture|gwr_/);
  await assert.rejects(prepare({ ...config, request, project: "proj_other", mode: "active" }), /verify mode/);
});
