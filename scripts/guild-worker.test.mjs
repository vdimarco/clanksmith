import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createClient, runWorker, standaloneTick, validatedDraft } from "./guild-transport.mjs";

async function setup(t) {
  const stateDir = await mkdtemp(join(tmpdir(), "guild-worker-"));
  t.after(() => rm(stateDir, { force: true, recursive: true }));
  const workerId = randomUUID();
  const job = { id: "hidden-job", workBrief: "private brief" };
  const next = { ok: true, state: "assigned", claimId: randomUUID(), job };
  const calls = [], logs = [], drafts = [];
  const config = { response: (_, body) => Response.json({ ok: true, receipt: { claimId: body.claim_id, attemptId: body.attempt_id } }) };
  const request = async (url, opts) => {
    assert.equal(opts.redirect, "error");
    const action = url.split("/").pop();
    const body = JSON.parse(opts.body);
    calls.push({ action, body });
    return action === "next" ? Response.json(next) : config.response(action, body);
  };
  const restart = (extra = {}) => standaloneTick({
    token: "fixture", request, log: m => logs.push(m),
    workerId, stateDir, agent: "codex", revisions: true,
    draft: async brief => { drafts.push(brief); return "private result " + drafts.length; }, ...extra,
  });
  return { stateDir, workerId, job, next, calls, logs, drafts, config, restart };
}

test("resume the old worker's cached claim and use a separate attempt for rework", async t => {
  const { stateDir, workerId, next, calls, drafts, restart } = await setup(t);
  await writeFile(join(stateDir, next.claimId + ".txt"), "cached");
  await restart()();
  assert.deepEqual(calls[0].body, { worker_id: workerId, draft_only: true, revisions: true });
  assert.equal(calls[1].body.attempt_id, next.claimId);
  assert.equal(calls[1].body.result, "cached");
  next.attemptId = randomUUID();
  await restart()();
  assert.equal(calls[3].body.attempt_id, next.attemptId);
  assert.equal(calls[3].body.claim_id, next.claimId);
  assert.equal(drafts.length, 1);
});

test("a lost delivery response is replayed after restart without paying twice", async t => {
  const { restart, config, calls, drafts, logs } = await setup(t);
  config.response = () => { throw new Error("private reply"); };
  await assert.rejects(restart()(), /Guild finish connection failed/);
  config.response = () => Response.json({ ok: true, released: true });
  await restart()();
  assert.deepEqual(calls[1], calls[3]);
  assert.equal(drafts.length, 1);
  assert.doesNotMatch(logs.join(" "), /private|submitted|hidden-job/i);
});

test("a rejected lease does not report a submission or release", async t => {
  const { config, restart, logs, drafts } = await setup(t);
  for (const code of ["lease_owned", "lease_closed", "obsolete_attempt"]) {
    config.response = () => Response.json({ code }, { status: 400 });
    await assert.rejects(restart()(), new RegExp(code));
  }
  assert.equal(drafts.length, 1);
  assert.doesNotMatch(logs.join(" "), /submitted|released/);
});

test("only one quality repair, and a stale failure acknowledgement is reported accurately", async t => {
  const { config, restart, logs, drafts, calls } = await setup(t);
  config.response = action => Response.json(action === "failed" ? { error: "Unknown worker assignment." } : { code: "quality_gate" }, { status: 400 });
  await assert.rejects(restart()(), error => error.retryMs >= 120000);
  assert.deepEqual(calls.map(c => c.action), ["next", "finish", "finish", "failed"]);
  assert.equal(drafts.length, 2);
  assert.doesNotMatch(logs.join(" "), /submitted|released/);
});

test("deterministic research never falls through to the draft provider", async t => {
  const { config, restart, drafts, calls, job } = await setup(t);
  Object.assign(job, { research: true, experiment: { variables: 6, clauses: 18, seed: 1 } });
  config.response = action => action === "failed" ? Response.json({ ok: true }) : Response.json({ code: "quality_gate" }, { status: 400 });
  await restart()();
  assert.deepEqual(calls.map(c => c.action), ["next", "finish", "failed"]);
  assert.equal(drafts.length, 0);
  assert.equal(calls[1].body.author, "sat-trial");
  assert.equal(calls[2].body.reason, "quality_failed");
  assert.equal(calls[2].body.result, undefined);
});

test("provider errors never count as draft content", () => {
  for (const reply of ["Not logged in. Please run /login first.", "You've hit your usage limit. Try later.", "Rate limit exceeded. Please wait."])
    assert.throws(() => validatedDraft(reply), /provider unavailable/);
  assert.equal(validatedDraft("A proposal about quota management."), "A proposal about quota management.");
});

test("retry external failures with backoff, report recovery and stop on shutdown", async () => {
  const abort = new AbortController();
  const delays = [], logs = [];
  const responses = [400, 429, 503, 200, 502];
  const api = createClient({ token: "fixture", request: async () => {
    const status = responses.shift();
    return Response.json({ ok: status === 200, state: "waiting", error: "secret" }, { status, headers: status === 429 ? { "Retry-After": "85" } : {} });
  }, log: m => logs.push(m) });
  await runWorker(async () => { await api("next", {}); return 120000; }, {
    signal: abort.signal, log: m => logs.push(m),
    wait: async ms => { delays.push(ms); if (!responses.length) abort.abort(); },
  });
  assert.deepEqual(delays, [15000, 85000, 60000, 120000, 15000]);
  assert.match(logs.join(" "), /Guild next HTTP 400.*recovered/);
  assert.doesNotMatch(logs.join(" "), /secret/);
});

test("quota failure on the last retry delays taking more work", async t => {
  const { restart, calls } = await setup(t);
  const tick = restart({ draft: async () => "You've hit your usage limit. Try later." });
  await assert.rejects(tick(), /provider unavailable/);
  assert.equal(await tick(), 300000);
  assert.deepEqual(calls.map(c => c.action), ["next", "next", "failed"]);
});

test("shutdown during a poll prevents a new model call", async t => {
  const { restart, next, drafts } = await setup(t);
  const abort = new AbortController();
  const tick = restart({ signal: abort.signal, request: async url => {
    if (url.endsWith("/next")) {
      abort.abort();
      return Response.json(next);
    }
    assert.ok(url.endsWith("/failed"));
    return Response.json({ ok: true });
  } });
  await tick();
  assert.equal(drafts.length, 0);
});

test("a receipt for a different assignment is never reported as submitted", async t => {
  const { restart, config, logs } = await setup(t);
  config.response = () => Response.json({ ok: true, receipt: { claimId: randomUUID() } });
  await assert.rejects(restart()(), /mismatched receipt/);
  assert.doesNotMatch(logs.join(" "), /submitted/);
});
