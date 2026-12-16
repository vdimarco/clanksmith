import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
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
    generate: async (agent, brief, { env }) => {
      assert.equal(agent, "codex");
      assert.deepEqual(env, { CODEX_API_KEY: key });
      if (brief.includes("Sensitive brief")) {
        calls.push("draft");
        return "A successful mock private draft.";
      }
      calls.push("probe");
      return "The Guild worker is ready.";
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
  await assert.rejects(prepare({ ...config, generate: async () => "Not logged in. Please try again." }), /unexpected response/);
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
