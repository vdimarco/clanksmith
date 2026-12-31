import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runDoctorWorker } from "./guild-doctor-idle.mjs";

const enabled = { GUILD_DOCTOR_IDLE_RESTART: "1", INVOCATION_ID: "a".repeat(32) };
const token = "gwr_" + "b".repeat(64);
const workerId = randomUUID();
const idle = () => Response.json({ ok: true, restart: false });
const restart = (boot_id, now) => ({ ok: true, restart: true, boot_id, expiresAt: now + 180000 });

// Exercise the actual transport and wait loop with a virtual clock and fake HTTP.
async function simulate({ env, next, control = idle, runFor = 120000, latency = 0, ...extra } = {}) {
  const shutdown = new AbortController();
  const runtime = { env: { ...enabled, ...env } };
  const calls = [], checks = [], delays = [], logs = [];
  let now = Date.now(), finish = now + runFor;
  const wait = async delay => {
    delays.push(delay);
    now += delay;
    if (now >= finish || delays.length > 150) shutdown.abort();
  };
  const request = async (url, init) => {
    const action = url.split("/").pop();
    calls.push(action);
    const body = JSON.parse(init.body);
    if (action === "next") return next ? next(body) : Response.json({ ok: true, state: "waiting" });
    if (action === "failed") return Response.json({ ok: true });
    checks.push({ url, init, body });
    now += latency;
    if (checks.length === 1) finish += latency;
    return control(body.boot_id, now, checks.length, shutdown);
  };
  await runDoctorWorker({ token, workerId, signal: shutdown.signal, request, log: line => logs.push(line), ...extra },
    shutdown, { runtime, wait, now: () => now });
  assert.equal(shutdown.signal.aborted, true);
  assert.ok(!logs.join("\n").includes(token));
  return { code: runtime.exitCode, calls, checks, delays, logs };
}

test("an enabled paired systemd worker waits for a successful idle tick and only stops itself", async () => {
  const { code, checks, calls, delays } = await simulate({
    control: (boot, now, index) => index === 2 ? idle() : Response.json(restart(boot, now)),
  });
  assert.equal(code, 75);
  assert.deepEqual(calls, ["doctor-idle", "next", "doctor-idle", "doctor-idle"]);
  assert.deepEqual(delays, [30000]);
  const boot_id = checks[0].body.boot_id;
  assert.match(boot_id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  for (const { url, init, body } of checks) {
    assert.equal(url, "https://clanksmith.com/guild/work/doctor-idle");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(body, { worker_id: workerId, boot_id });
  }
});

test("without all three opt-ins and a stable ID, the worker never checks for a restart", async () => {
  for (const options of [
    { env: { GUILD_DOCTOR_IDLE_RESTART: undefined } }, { env: { GUILD_DOCTOR_IDLE_RESTART: "true" } },
    { env: { INVOCATION_ID: undefined } }, { env: { INVOCATION_ID: "invalid" } },
    { token: "gld_" + "b".repeat(64) }, { token: "gwr_invalid" }, { workerId: "mcp" },
  ]) {
    const result = await simulate(options);
    assert.deepEqual(result.calls, ["next"]);
    assert.deepEqual(result.delays, [120000]);
    assert.equal(result.code, undefined);
  }
});

test("paused, daily limit and extended Guild holds remain reachable without early work polls", async () => {
  for (const [state, reason] of [["paused"], ["daily_limit"], ["waiting", "paid_draft_pause"], ["waiting", "draft_cooldown"]]) {
    const result = await simulate({
      next: () => Response.json({ ok: true, state, reason, cooldownUntil: Date.now() + 3600000 }),
      runFor: reason ? 180000 : 120000, latency: 800,
    });
    assert.equal(result.code, undefined);
    assert.equal(result.calls.filter(action => action === "next").length, 1);
    assert.deepEqual(result.delays, Array(reason ? 6 : 4).fill(29200));
  }
});

test("malformed, stale, oversized, unauthenticated or failed responses preserve the wait", async () => {
  const invalid = [
    reply => Response.json({ ...reply, ok: false }), reply => Response.json({ ...reply, restart: 1 }),
    reply => Response.json({ ...reply, boot_id: randomUUID() }), reply => Response.json({ ...reply, extra: true }),
    reply => Response.json({ ...reply, expiresAt: reply.expiresAt - 180000 }),
    reply => Response.json({ ...reply, expiresAt: reply.expiresAt + 1 }),
    reply => Response.json({ ...reply, expiresAt: reply.expiresAt - 0.5 }),
    reply => Response.json({ ...reply, expiresAt: String(reply.expiresAt) }),
    reply => Response.json(reply, { status: 403 }), reply => Response.json(reply, { status: 201 }),
    reply => new Response(JSON.stringify(reply)), () => Response.redirect("https://example.invalid"),
    reply => new Response(" ".repeat(512) + JSON.stringify(reply), { headers: { "content-type": "application/json" } }),
    () => new Response("{", { headers: { "content-type": "application/json" } }),
    () => { throw new Error(token); },
  ];
  for (const bad of invalid) {
    const result = await simulate({ control: (boot, now) => bad(restart(boot, now)) });
    assert.equal(result.code, undefined);
    assert.deepEqual(result.delays, [30000, 30000, 30000, 30000]);
  }
});

test("a failed poll after an idle tick cannot interrupt the transport retry delay", async () => {
  let polls = 0;
  const result = await simulate({
    next: () => ++polls === 1 ? Response.json({ ok: true, state: "waiting" }) :
      new Response("", { status: 429, headers: { "retry-after": "300" } }),
    runFor: 420000,
  });
  assert.deepEqual(result.delays, [30000, 30000, 30000, 30000, 300000]);
  assert.equal(result.calls.at(-1), "next");
  assert.equal(result.checks.length, 5);
});

test("a busy or unrecognized poll and a short hold cannot authorize restart", async () => {
  for (const state of ["busy", "unknown", "waiting"]) {
    const result = await simulate({
      next: () => Response.json({ ok: true, state, reason: "draft_cooldown", cooldownUntil: Date.now() + 60000 }),
      control: (boot, now) => Response.json(restart(boot, now)), runFor: 1000,
    });
    assert.deepEqual(result.calls, ["doctor-idle", "next"]);
    assert.equal(result.code, undefined);
  }
});

test("both the first quota retry and the hour-long backoff remain uninterrupted", async t => {
  const stateDir = await mkdtemp(join(tmpdir(), "guild-idle-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const claimId = randomUUID();
  const result = await simulate({
    stateDir, runFor: 3900000,
    next: () => Response.json({ ok: true, state: "assigned", claimId, job: { workBrief: "Write a short guide." } }),
    draft: async () => { throw Object.assign(new Error("quota"), { limited: true }); },
    control: (boot, now) => Response.json(restart(boot, now)),
  });
  assert.deepEqual(result.delays, [300000, 3600000]);
  assert.deepEqual(result.calls, ["doctor-idle", "next", "next", "failed"]);
  assert.equal(result.code, undefined);
});

test("a shutdown during the heartbeat always wins over a late restart", async () => {
  for (const at of [1, 2]) {
    const result = await simulate({ control: (boot, now, index, shutdown) => {
      if (index === at) shutdown.abort();
      return Response.json(restart(boot, now));
    } });
    assert.equal(result.code, undefined);
    assert.equal(result.checks.length, at);
    assert.deepEqual(result.delays, []);
    assert.equal(result.calls.includes("next"), at === 2);
  }
});

const wake = (boot_id, now) => ({ ok: true, wake: true, boot_id, expiresAt: now + 30000 });

test("a paired retry signal interrupts only an opted-in idle wait and the next poll uses the usual transport", async () => {
  const result = await simulate({
    retryRejected: true, runFor: 60000,
    control: (boot, now, index) => index === 3 ? Response.json(wake(boot, now)) : idle(),
  });
  assert.deepEqual(result.calls, ["doctor-idle", "next", "doctor-idle", "doctor-idle", "next"]);
  assert.deepEqual(result.delays, [30000, 30000]);
  assert.equal(result.code, undefined);
});

test("wake replies remain bounded even when repeated and cannot cancel shutdown", async () => {
  const result = await simulate({
    retryRejected: true,
    control: (boot, now) => Response.json(wake(boot, now)),
  });
  assert.equal(result.calls.filter(c => c === "next").length, 5);
  assert.deepEqual(result.delays, [30000, 30000, 30000, 30000]);
  assert.equal(result.code, undefined);
  const stopped = await simulate({
    retryRejected: true,
    control: (boot, now, i, shutdown) => {
      if (i === 2) shutdown.abort();
      return Response.json(wake(boot, now));
    },
  });
  assert.deepEqual(stopped.calls, ["doctor-idle", "next", "doctor-idle"]);
  assert.deepEqual(stopped.delays, []);
  assert.equal(stopped.code, undefined);
});

test("a wake reply with the wrong scope, shape or expiry cannot start a poll", async () => {
  for (const overrides of [
    { retryRejected: false }, { retryRejected: "true" },
    ...[{ state: "paused" }, { state: "daily_limit" }, { state: "busy" }, { reason: "capacity_full" },
      { reason: "paid_draft_pause" }, { reason: "draft_cooldown", cooldownUntil: Date.now() + 3600000 },
    ].map(fields => ({ next: () => Response.json({ ok: true, state: "waiting", ...fields }) })),
    ...[{ wake: 1 }, { ok: false }, { restart: true }, { claimId: "other" }, { boot_id: randomUUID() },
      { expiresAt: Date.now() }, { expiresAt: Date.now() + 3600000 },
    ].map(fields => ({ control: (boot, now) => Response.json({ ...wake(boot, now), ...fields }) })),
  ]) {
    const result = await simulate({
      retryRejected: true, control: (boot, now) => Response.json(wake(boot, now)), ...overrides,
    });
    assert.equal(result.calls.filter(c => c === "next").length, 1);
    assert.equal(result.code, undefined);
  }
});

test("an early poll that reaches provider quota cannot shorten either provider backoff", async t => {
  const stateDir = await mkdtemp(join(tmpdir(), "guild-retry-idle-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const claimId = randomUUID();
  let polls = 0;
  const result = await simulate({
    stateDir, retryRejected: true, runFor: 3900000,
    next: () => !polls++ ? Response.json({ ok: true, state: "waiting" }) :
      Response.json({ ok: true, state: "assigned", claimId, job: { workBrief: "Write a short guide." } }),
    draft: async () => { throw Object.assign(new Error("quota"), { limited: true }); },
    control: (boot, now) => Response.json(wake(boot, now)),
  });
  assert.deepEqual(result.delays, [300000, 3600000]);
  assert.deepEqual(result.calls, ["doctor-idle", "next", "doctor-idle", "next", "next", "failed"]);
  assert.equal(result.code, undefined);
});
