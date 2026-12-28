import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { getWorkerIdentity, readWorkerIdentity } from "../src/auto-worker.js";
import { launchRegularWorker, regularWorkerStatus } from "../src/regular-worker.js";

async function until(predicate) {
  for (let i = 0; i < 250; i++) {
    if (await predicate()) return;
    await sleep(20);
  }
  assert.fail("Timed out waiting for the isolated worker");
}

// Restrict discovery to a synthetic CLI. All worker requests use the local
// responder, including the read-only check made before each poll.
async function fixture(t, { paired = true, holdDraft = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), "regular doctor "));
  const runs = [];
  t.after(async () => {
    await Promise.all(runs.map(run => run.stop()));
    await rm(home, { recursive: true, force: true });
  });
  const log = join(home, "calls");
  const cli = join(home, process.platform === "win32" ? "node_modules/@openai/codex/bin/codex.js" : "agent.js");
  await mkdir(dirname(cli), { recursive: true });
  await writeFile(cli, `
    let brief = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => brief += chunk);
    process.stdin.on("end", () => {
      require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ brief, cwd: process.cwd() }) + "\\n");
      if (${holdDraft}) return setTimeout(() => process.exit(1), 15000);
      console.log("A simulated private draft for the Guild review queue.");
    });
  `, { mode: 0o700 });
  if (process.platform !== "win32") await symlink(cli, join(home, "codex"));
  const identity = paired ? await getWorkerIdentity(home) : null;
  const calls = [];
  const states = [];
  const status = { accountId: "a".repeat(64), workLimit: 1, agent: "codex" };
  const job = {
    ok: true, state: "assigned", claimId: randomUUID(), attemptId: randomUUID(),
    job: { id: "example-brief", workBrief: "Write a short explanation of low tides." },
  };
  const respond = {
    "doctor-status": () => Response.json(status),
    next: () => Response.json(job),
    finish: () => Response.json({ ok: true, receipt: { claimId: job.claimId, attemptId: job.attemptId } }),
    failed: () => Response.json({ ok: true }),
  };
  const options = {
    home, directories: [home], origin: "http://127.0.0.1:34567", agent: "codex", accountId: status.accountId,
    onState: state => states.push(state),
    fetchImpl: async (url, init) => {
      const action = url.replace(options.origin + "/guild/work/", "");
      calls.push({ action, init, body: init.body && JSON.parse(init.body) });
      return respond[action](init);
    },
  };
  async function start(extra) {
    const run = await launchRegularWorker({ ...options, ...extra });
    runs.push(run);
    return run;
  }
  return { home, log, calls, states, status, job, respond, identity, options, start };
}

test("regular checks and launches never create a missing pairing or send it to another origin", async t => {
  const { options, start, home, calls, log } = await fixture(t, { paired: false });
  assert.equal(await regularWorkerStatus(options), null);
  await assert.rejects(start(), /paired agent/);
  assert.equal(await readWorkerIdentity(home), null);
  await getWorkerIdentity(home);
  const origin = "https://unrelated.invalid";
  assert.equal(await regularWorkerStatus({ ...options, origin }), null);
  await assert.rejects(start({ origin }), /paired agent/);
  await assert.rejects(start({ directories: [] }), /paired agent/);
  assert.equal(calls.length, 0);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("missing, malformed, rejected or mismatched allowance and pairing stop before the first poll", async t => {
  const { start, calls, states, respond, log, status } = await fixture(t);
  for (const mismatch of [
    { accountId: "another" }, { agent: "claude" }, { agent: "unknown" },
    ...[undefined, true, "1", -1, 1.5, 25].map(workLimit => ({ workLimit })),
  ]) {
    respond["doctor-status"] = () => Response.json({ ...status, ...mismatch });
    const count = states.length;
    const run = await start();
    await until(() => states.length > count);
    assert.equal(states.at(-1).phase, "error");
    await run.done;
  }
  respond["doctor-status"] = () => Response.json({ ...status, error: "private details" }, { status: 403 });
  const count = states.length;
  const run = await start();
  await until(() => states.length > count);
  assert.equal(states.at(-1).phase, "error");
  await run.done;
  assert.ok(calls.every(c => c.action === "doctor-status"));
  assert.doesNotMatch(JSON.stringify(states), /private details|gwr_|gld_/);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("a zero daily limit stays paused and Stop interrupts the idle timer", async t => {
  const { status, options, start, calls, states, log } = await fixture(t);
  status.workLimit = 0;
  assert.deepEqual(await regularWorkerStatus(options), { agent: "codex", workLimit: 0 });
  const run = await start();
  await until(() => states.length);
  assert.match(states[0].message, /paused/);
  await Promise.all([run.stop(), run.stop()]);
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "doctor-status"]);
  assert.deepEqual(states.map(s => s.phase), ["running"]);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("positive allowance runs one draft only, then rechecks the limit before another poll", async t => {
  const { status, start, respond, calls, identity, states, log, job } = await fixture(t);
  respond.finish = () => {
    status.workLimit = 0;
    return Response.json({ ok: true, receipt: { claimId: job.claimId, attemptId: job.attemptId } });
  };
  const run = await start();
  await until(() => states.some(s => /paused/.test(s.message)));
  await run.stop();
  assert.equal(states.find(s => s.activity === "submitted")?.message, "Private draft submitted for review.");
  assert.equal(states.at(-1).submitted, 1);
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next", "finish", "doctor-status"]);
  for (const { action, init } of calls) {
    assert.equal(init.redirect, "error");
    assert.equal(init.headers.authorization ?? init.headers.Authorization, "Bearer " + identity.token);
    assert.equal(init.method || "GET", action === "doctor-status" ? "GET" : "POST");
  }
  assert.deepEqual(calls[1].body, { worker_id: identity.workerId, draft_only: true, revisions: false });
  const delivery = calls[2].body;
  assert.equal(delivery.claim_id, job.claimId);
  assert.equal(delivery.attempt_id, job.attemptId);
  assert.equal(delivery.worker_id, identity.workerId);
  assert.equal(delivery.author, "codex");
  assert.match(delivery.result, /simulated private draft/);
  const invocation = JSON.parse(await readFile(log, "utf8"));
  assert.ok(invocation.brief.startsWith(job.job.workBrief));
  assert.doesNotMatch(JSON.stringify({ states, invocation }), /gwr_|gld_|gwc_/);
  await assert.rejects(stat(invocation.cwd), { code: "ENOENT" });
});

test("a 3-SAT result counts once without a draft or CLI invocation, including a replay", async t => {
  const { status, start, respond, calls, states, log, job } = await fixture(t);
  job.job = { research: true, experiment: { variables: 6, clauses: 18, seed: 1 } };
  let finishes = 0;
  respond.finish = () => {
    const replayed = ++finishes === 2;
    if (replayed) status.workLimit = 0;
    return Response.json({ ok: true, replayed, receipt: { claimId: job.claimId, attemptId: job.attemptId, status: "submitted" } });
  };
  const run = await start({ sleepImpl: (ms, _, options) => ms === 1000 ? Promise.resolve() : sleep(ms, _, options) });
  await until(() => states.at(-1)?.activity === "paused");
  await run.stop();
  const delivery = calls.find(c => c.action === "finish").body;
  assert.equal(delivery.author, "sat-trial");
  assert.equal(JSON.parse(delivery.result).protocol, "clanksmith-3sat-v1");
  assert.ok(states.some(s => s.activity === "benchmark"));
  assert.deepEqual(states.filter(s => s.activity === "benchmarkSubmitted").map(s => s.submitted), [1]);
  assert.equal(states.at(-1).submitted, 1);
  assert.ok(states.some(s => /already received this 3-SAT result/.test(s.message)));
  assert.ok(!states.some(s => s.activity === "submitted" || s.activity === "drafting"));
  assert.doesNotMatch(JSON.stringify(states), /draft|formulaAndModelCountSha256/i);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("verification receipts and ordinary drafts have separate activities and share one run total", async t => {
  const { status, start, respond, states, job } = await fixture(t);
  const results = [
    { receiptStatus: "pending_verification" }, { pendingVerification: true }, { status: "pending_verification" },
    { receiptStatus: "verified" }, { receiptStatus: "submitted" },
  ];
  respond.next = () => Response.json({ ...job, claimId: randomUUID(), attemptId: randomUUID() });
  respond.finish = ({ body }) => {
    const { claim_id: claimId, attempt_id: attemptId } = JSON.parse(body);
    const { receiptStatus, ...response } = results.shift();
    if (!results.length) status.workLimit = 0;
    return Response.json({ ok: true, ...response, receipt: { claimId, attemptId, status: receiptStatus } });
  };
  const run = await start({ sleepImpl: (ms, _, options) => ms === 1000 ? Promise.resolve() : sleep(ms, _, options) });
  await until(() => states.at(-1)?.activity === "paused");
  await run.stop();
  const counted = states.filter((s, i) => s.submitted > states[i - 1]?.submitted);
  assert.deepEqual(counted.map(s => s.activity), ["pendingVerification", "pendingVerification", "pendingVerification", "receiptVerified", "submitted"]);
  assert.ok(counted.slice(0, 4).every(s => !/draft/i.test(s.message)));
  assert.equal(states.at(-1).submitted, 5);
});

test("malformed or rejected assignments never reach the local CLI or expose request details", async t => {
  const { start, calls, states, respond, job, log } = await fixture(t);
  for (const next of [
    () => Response.json({ ...job, attemptId: "invalid" }),
    () => Response.json({ ...job, error: "private details" }, { status: 403 }),
    () => { throw Error("private details"); },
  ]) {
    respond.next = next;
    states.length = calls.length = 0;
    const run = await start();
    await until(() => states.some(s => s.phase === "error"));
    await run.done;
    assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next"]);
    assert.doesNotMatch(JSON.stringify(states), /private details|gwr_|gld_/);
  }
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("continuous work still cancels an in-flight poll without starting a draft", async t => {
  const { status, start, respond, calls, states, log } = await fixture(t);
  status.workLimit = "continuous";
  respond.next = ({ signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const run = await start();
  await until(() => calls.length === 2);
  await run.stop();
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next"]);
  assert.ok(calls[1].init.signal.aborted);
  assert.equal(states.at(-1).phase, "running");
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("canceling during a draft releases the interrupted assignment and never submits it", async t => {
  const { start, log, calls, states, identity, job } = await fixture(t, { holdDraft: true });
  const run = await start();
  await until(() => stat(log).catch(() => null));
  await run.stop();
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next", "failed"]);
  assert.equal(calls[2].init.signal.aborted, false);
  assert.equal(calls[2].body.reason, "interrupted");
  assert.equal(calls[2].body.worker_id, identity.workerId);
  assert.equal(calls[2].body.claim_id, job.claimId);
  assert.equal(calls[2].body.attempt_id, job.attemptId);
  assert.equal(states.some(s => s.phase === "error"), false);
});

test("temporary failures back off, respect Retry-After, revalidate and return to paused", async t => {
  const { status, respond, states, start, calls } = await fixture(t);
  const delays = [];
  const errors = [
    () => { throw new TypeError("private network details"); },
    () => { throw new DOMException("private timeout details", "TimeoutError"); },
    () => new Response("unavailable", { status: 503 }),
    () => new Response("limited", { status: 429, headers: { "Retry-After": "90" } }),
    () => new Response("unavailable", { status: 502 }),
    () => new Response("unavailable", { status: 504 }),
    () => new Response("unavailable", { status: 408 }),
  ];
  respond["doctor-status"] = () => errors.length ? errors.shift()() : Response.json({ ...status, workLimit: 0 });
  const run = await start({ sleepImpl: async (ms, _, options) => {
    delays.push(ms);
    if (delays.length > 7) await sleep(ms, _, options);
  } });
  await until(() => states.at(-1)?.activity === "paused");
  await run.stop();
  assert.deepEqual(delays, [5000, 10000, 20000, 90000, 180000, 300000, 300000, 30000]);
  assert.equal(calls.every(c => c.action === "doctor-status"), true);
  assert.ok(states.slice(0, -1).every(s => s.phase === "running" && s.activity === "retrying" && s.retryAt > 0));
  assert.equal(states.at(-1).workLimit, 0);
  assert.equal(states.at(-1).lastPollAt, 0);
  assert.doesNotMatch(JSON.stringify(states), /private|gwr_|gld_/);
});

test("Stop interrupts retry backoff and an expired pairing never retries", async t => {
  const { start, respond, states, calls } = await fixture(t);
  respond.next = () => new Response("", { status: 500 });
  const waiting = await start();
  await until(() => states.at(-1)?.activity === "retrying");
  await waiting.stop();
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next"]);
  respond.next = () => new Response("", { status: 401 });
  await (await start()).done;
  assert.equal(states.at(-1).phase, "error");
  assert.equal(states.at(-1).pairingInvalid, true);
  assert.equal(calls.length, 4);
});

test("a lost delivery rechecks allowance and retries the cached draft without a second CLI run", async t => {
  const { start, respond, states, calls, log, job } = await fixture(t);
  let deliveries = 0;
  respond.finish = () => {
    if (++deliveries === 1) throw new TypeError("connection closed");
    return Response.json({ ok: true, receipt: { claimId: job.claimId, attemptId: job.attemptId } });
  };
  respond.next = () => Response.json(deliveries === 2 ?
    { ok: true, state: "waiting", reason: "capacity_full", message: "private content" } : job);
  const run = await start({ sleepImpl: (ms, _, options) => ms === 120000 ? sleep(ms, _, options) : Promise.resolve() });
  await until(() => states.at(-1)?.activity === "waiting");
  await run.stop();
  assert.deepEqual(calls.map(c => c.action), [
    "doctor-status", "next", "finish", "doctor-status", "next", "finish", "doctor-status", "next",
  ]);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  assert.deepEqual(calls[2].body, calls[5].body);
  assert.equal(states.at(-1).submitted, 1);
  assert.equal(states.at(-1).workLimit, 1);
  assert.ok(states.at(-1).lastPollAt > 0);
  assert.equal(states.at(-1).retryAt, 0);
  assert.match(states.at(-1).message, /slots/);
  assert.doesNotMatch(JSON.stringify(states), /private content|low tides|example-brief|gwr_|gld_/);
});

test("an unconfirmed delivery stops without reporting a submission or polling again", async t => {
  const { start, respond, states, job, calls } = await fixture(t);
  for (const receipt of [
    undefined, { claimId: job.claimId },
    { claimId: randomUUID(), attemptId: job.attemptId },
    { claimId: job.claimId, attemptId: randomUUID() },
    { claimId: job.claimId, attemptId: job.attemptId, status: "rejected" },
  ]) {
    states.length = calls.length = 0;
    respond.finish = () => Response.json({ ok: true, receipt });
    await (await start({ sleepImpl: async () => { throw new Error("Unexpected second poll"); } })).done;
    assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next", "finish"]);
    assert.equal(states.at(-1).phase, "error");
    assert.ok(!states.some(s => s.submitted || s.activity === "submitted"));
    assert.doesNotMatch(JSON.stringify(states), new RegExp(job.claimId + "|" + job.attemptId));
  }
});

test("stale, released and replayed receipts do not count as new submissions", async t => {
  const { start, respond, states, status, job } = await fixture(t);
  const receipts = [
    Response.json({ ok: true, obsolete: true }),
    Response.json({ ok: true, released: true }),
    Response.json({ ok: true, replayed: true, receipt: { claimId: job.claimId, attemptId: job.attemptId } }),
    Response.json({ ok: false, code: "lease_closed" }, { status: 400 }),
  ];
  respond.finish = () => {
    const result = receipts.shift();
    if (!receipts.length) status.workLimit = 0;
    return result;
  };
  const run = await start({ sleepImpl: (ms, _, options) => ms === 1000 ? Promise.resolve() : sleep(ms, _, options) });
  await until(() => states.at(-1)?.activity === "paused");
  await run.stop();
  assert.ok(states.every(state => state.submitted === 0));
  assert.ok(states.some(state => state.activity === "released"));
});

for (const [reason, message] of [["draft_cooldown", /cooldown/], ["paid_draft_pause", /Paid drafts are paused/]]) {
  test(reason + " shows the server deadline and waits until that time without starting a draft", async t => {
    const { start, respond, states, calls, log } = await fixture(t);
    const cooldownUntil = Date.now() + 3600000;
    respond.next = () => Response.json({ ok: true, state: "waiting", reason, cooldownUntil, message: "private details" });
    let delay;
    const run = await start({ sleepImpl: (ms, _, options) => {
      delay = ms;
      return sleep(ms, _, options);
    } });
    await until(() => delay);
    await run.stop();
    const state = states.at(-1);
    assert.equal(state.activity, "waiting");
    assert.equal(state.retryAt, cooldownUntil);
    assert.match(state.message, message);
    assert.doesNotMatch(state.message, /private details/);
    assert.ok(delay > 3500000 && delay <= 3600000);
    assert.deepEqual(calls.map(call => call.action), ["doctor-status", "next"]);
    await assert.rejects(readFile(log), { code: "ENOENT" });
  });
}

test("a sign-in changed outside the app during polling stops work before the local CLI", async t => {
  const { start, respond, states, calls, log, job } = await fixture(t);
  let current = true;
  respond.next = () => {
    current = false;
    return Response.json(job);
  };
  const run = await start({ isCurrent: () => current });
  await run.done;
  assert.equal(states.at(-1).pairingInvalid, true);
  assert.deepEqual(calls.map(c => c.action), ["doctor-status", "next"]);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("an agent at its usage limit waits and says so instead of stopping", async t => {
  const { home, start, calls, states } = await fixture(t);
  const cli = join(home, process.platform === "win32" ? "node_modules/@openai/codex/bin/codex.js" : "agent.js");
  await writeFile(cli, `process.stdin.resume();process.stdin.on("end", () => {
    console.error("ERROR: You\u2019ve hit your usage limit. Try again later."); process.exit(1);
  });`, { mode: 0o700 });
  const delays = [];
  const run = await start({ sleepImpl: async delay => { if (delays.push(delay) === 2) run.stop(); } });
  await run.done;
  assert.deepEqual(delays, [300000, 3600000]);
  assert.deepEqual(calls.map(call => call.action), ["doctor-status", "next", "doctor-status", "next", "failed"]);
  const limited = states.filter(state => state.activity === "limited");
  assert.equal(limited.length, 2);
  assert.match(limited[0].message, /Codex has reached its usage limit/);
  assert.ok(limited[0].retryAt > Date.now());
  assert.equal(states.some(state => state.phase === "error"), false);
});
