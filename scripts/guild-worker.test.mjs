import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { createClient, runWorker, standaloneTick, validatedDraft } from "./guild-transport.mjs";
import { createTick } from "./guild-runner.mjs";
import { draft } from "./guild-draft.mjs";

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

async function savedPlan(t, { repair, original } = {}) {
  const fixture = await setup(t);
  const { workerId, stateDir, next, restart } = fixture;
  delete next.job;
  Object.assign(next, { state: "recheck_saved", workerId, attemptId: randomUUID() });
  if (repair) await writeFile(join(stateDir, next.attemptId + ".quality.txt"), repair);
  if (original) await writeFile(join(stateDir, next.attemptId + ".txt"), original);
  const identity = { worker_id: workerId, claim_id: next.claimId, attempt_id: next.attemptId };
  return { ...fixture, identity, tick: restart({ agent: "openai-responses" }) };
}

test("a Responses worker returns a saved plan repair with a matching receipt and no model calls", async t => {
  const repair = "Confidential repaired plan";
  const { tick, config, next, identity, calls, logs, drafts } = await savedPlan(t, { repair, original: "Earlier candidate" });
  config.response = () => Response.json({ ok: true, receipt: {
    claimId: next.claimId, attemptId: next.attemptId, status: "submitted",
  } });
  assert.equal(await tick(), 120000);
  assert.deepEqual(calls, [
    { action: "next", body: { worker_id: next.workerId, draft_only: true, revisions: true, saved_plan: true } },
    { action: "finish", body: { ...identity, result: repair, author: "openai-responses", saved_plan: true } },
  ]);
  assert.match(logs.at(-1), /^Private draft submitted\. Receipt [a-f0-9]{12}$/);
  for (const value of [...Object.values(identity), repair, "Earlier candidate"]) assert.ok(!logs.join("").includes(value));
  assert.equal(drafts.length, 0);
});

test("the saved plan can fall back to a distinct original only after a missing or rejected repair", async t => {
  for (const repair of [undefined, "Rejected plan"]) {
    const original = "Original plan";
    const { tick, config, calls, drafts } = await savedPlan(t, { repair, original });
    const accept = config.response;
    config.response = (action, body) => body.result === repair
      ? Response.json({ code: "quality_gate" }, { status: 400 }) : accept(action, body);
    await tick();
    assert.deepEqual(calls.slice(1).map(c => c.body.result), repair ? [repair, original] : [original]);
    assert.ok(calls.slice(1).every(c => c.action === "finish" && c.body.saved_plan === true));
    assert.equal(drafts.length, 0);
  }
});

test("missing or rejected saved plans close the read once without regenerating or substituting a claim file", async t => {
  for (const [files, sent] of [[{}, []], [{ repair: "one", original: "two" }, ["one", "two"]],
    [{ repair: "same", original: "same\n" }, ["same"]]]) {
    const { tick, config, calls, drafts, identity, stateDir, logs } = await savedPlan(t, files);
    await writeFile(join(stateDir, identity.claim_id + ".txt"), "Unrelated attempt");
    config.response = action => action === "failed" ? Response.json({ ok: true })
      : Response.json({ code: "quality_gate" }, { status: 400 });
    await tick();
    assert.deepEqual(calls.slice(1, -1).map(c => c.body.result), sent);
    assert.deepEqual(calls.at(-1), { action: "failed", body: { ...identity, reason: "saved_plan_unavailable" } });
    assert.doesNotMatch(logs.join(" "), /submitted|Unrelated attempt/);
    assert.equal(drafts.length, 0);
  }
});

test("a saved read requires a Responses worker, matching worker ID and distinct canonical attempt", async t => {
  const { next, restart, calls, drafts, tick } = await savedPlan(t, { repair: "Private plan" });
  await restart()();
  assert.equal(calls[0].body.saved_plan, undefined);
  const valid = { ...next };
  for (const patch of [{ workerId: randomUUID() }, { workerId: undefined }, { claimId: "-".repeat(36) },
    { attemptId: "../other" }, { attemptId: [valid.attemptId] }, { attemptId: valid.claimId },
    { job: { workBrief: "Generate a new draft" } }]) {
    Object.assign(next, valid, patch);
    await assert.rejects(tick(), /Invalid saved plan assignment/);
  }
  assert.ok(calls.every(c => c.action === "next"));
  assert.equal(drafts.length, 0);
});

test("lost or mismatched saved receipts never trigger fallback or a new failure", async t => {
  const { next, tick, config, calls, drafts, logs } = await savedPlan(t, { repair: "Saved repair", original: "Earlier" });
  config.response = () => { throw new Error("Lost receipt"); };
  await assert.rejects(tick(), /finish connection failed/);
  config.response = () => Response.json({ ok: true, receipt: { claimId: next.claimId } });
  await assert.rejects(tick(), /mismatched receipt/);
  assert.deepEqual(calls.map(c => c.action), ["next", "finish", "next", "finish"]);
  assert.equal(calls[1].body.result, "Saved repair");
  assert.deepEqual(calls[1], calls[3]);
  assert.doesNotMatch(logs.join(" "), /submitted|Earlier|Saved repair/);
  assert.equal(drafts.length, 0);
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

test("only a confirmed, new SAT trial logs a benchmark receipt instead of a draft", async t => {
  const { config, restart, logs, drafts, next, job } = await setup(t);
  Object.assign(job, { research: true, experiment: { variables: 6, clauses: 18, seed: 1 } });
  const receipt = { claimId: next.claimId, attemptId: next.claimId, status: "submitted" };
  config.response = () => Response.json({ ok: true, receipt: { ...receipt, attemptId: randomUUID() } });
  await assert.rejects(restart()(), /mismatched receipt/);
  assert.doesNotMatch(logs.join(" "), /submitted/);
  config.response = () => Response.json({ ok: true, receipt });
  await restart()();
  assert.equal(logs.at(-1), "3-SAT benchmark receipt submitted.");
  config.response = () => Response.json({ ok: true, replayed: true, receipt });
  await restart()();
  assert.equal(logs.at(-1), "Delivery already received.");
  assert.equal(drafts.length, 0);
  assert.equal(logs.filter(line => line.includes("submitted")).length, 1);
  assert.doesNotMatch(logs.join(" "), /Private draft|hidden-job|private brief|clanksmith-3sat/);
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

test("a fresh delivery has a receipt for the exact text without exposing the claim or writing", async t => {
  const { restart, config, logs, next, calls } = await setup(t);
  const receipt = { claimId: next.claimId, attemptId: next.claimId, status: "submitted" };
  config.response = () => Response.json({ ok: true, receipt });
  await restart()();
  const result = calls.at(-1).body.result;
  const ref = createHash("sha256").update("guild-draft:v1:" + next.claimId + "\n" + result).digest("hex").slice(0, 12);
  assert.equal(logs.at(-1), "Private draft submitted. Receipt " + ref);
  config.response = () => Response.json({ ok: true, replayed: true, receipt });
  await restart()();
  assert.equal(logs.filter(l => l.includes(ref)).length, 1);
  assert.ok(!logs.join("").includes(next.claimId) && !logs.join("").includes(result));
});

test("a receipt for a different assignment is never reported as submitted", async t => {
  const { restart, config, logs } = await setup(t);
  config.response = () => Response.json({ ok: true, receipt: { claimId: randomUUID() } });
  await assert.rejects(restart()(), /mismatched receipt/);
  assert.doesNotMatch(logs.join(" "), /submitted/);
});

test("a rework needs its own receipt and duplicate or pending receipts are not fresh submissions", async t => {
  const { restart, config, logs, next, drafts } = await setup(t);
  const { claimId } = next;
  const attemptId = next.attemptId = randomUUID();
  for (const receipt of [{ claimId }, { claimId, attemptId: claimId }, { claimId, attemptId, status: "open" }]) {
    config.response = () => Response.json({ ok: true, receipt });
    await assert.rejects(restart()(), /mismatched receipt/);
  }
  for (const status of ["submitted", "pending_verification"]) {
    config.response = () => Response.json({ ok: true, replayed: true, receipt: { claimId, attemptId, status } });
    await restart()();
  }
  assert.match(logs.join(" "), /already received/);
  assert.match(logs.join(" "), /pending verification/);
  config.response = () => Response.json({ ok: true, status: "pending_verification", receipt: { claimId, attemptId } });
  await restart()();
  assert.equal(logs.at(-1), "Delivery pending verification.");
  config.response = () => Response.json({ ok: true, receipt: { claimId, attemptId, status: "verified" } });
  await restart()();
  assert.equal(logs.at(-1), "Receipt verified.");
  assert.doesNotMatch(logs.join(" "), /submitted/);
  assert.equal(drafts.length, 1);
});

test("a lost repair upload replays only the saved repair, with no third model call", async t => {
  const { restart, config, calls, drafts, next } = await setup(t);
  const rejected = () => Response.json({ code: "quality_gate" }, { status: 400 });
  config.response = (_, body) => {
    if (body.result === "private result 1") return rejected();
    throw new Error("lost repair upload");
  };
  await assert.rejects(restart()(), /finish connection failed/);
  config.response = () => Response.json({ ok: true, receipt: { claimId: next.claimId } });
  await restart()();
  assert.deepEqual(calls.map(c => c.action), ["next", "finish", "finish", "next", "finish"]);
  assert.deepEqual(calls[2], calls[4]);
  config.response = action => action === "failed" ? Response.json({ ok: true }) : rejected();
  await restart()();
  assert.deepEqual(calls.slice(-3).map(c => c.action), ["next", "finish", "failed"]);
  assert.equal(calls.at(-1).body.reason, "quality_failed");
  assert.equal(drafts.length, 2);
});

test("failed repair and lost acknowledgement preserve the model failure category after restart", async t => {
  const { restart, config, calls } = await setup(t);
  let generated = 0;
  const draft = async () => {
    if (++generated === 1) return "private result";
    throw Object.assign(new Error("private details"), { detail: "refusal" });
  };
  let failed = 0;
  config.response = action => {
    if (action !== "failed") return Response.json({ code: "quality_gate" }, { status: 400 });
    if (!failed++) throw new Error("network");
    return Response.json({ ok: true });
  };
  await assert.rejects(restart({ draft })(), /private details/);
  await assert.rejects(restart({ draft })(), /failed connection failed/);
  await restart({ draft })();
  const failures = calls.filter(c => c.action === "failed");
  assert.equal(failures.length, 2);
  assert.deepEqual(failures[0], failures[1]);
  assert.equal(failures[0].body.reason, "model_failed");
  assert.equal(failures[0].body.detail, "refusal");
  assert.equal(generated, 3);
});

test("the shared runner handles a rejected SAT receipt without a text provider", async t => {
  const { stateDir, workerId, job, next, calls } = await setup(t);
  Object.assign(job, { research: true, experiment: { variables: 6, clauses: 18, seed: 1 } });
  const tick = createTick({ stateDir, workerId, log() {},
    draft: () => assert.fail("unexpected provider call"),
    api: async (action, body) => {
      calls.push({ action, body });
      if (action === "next") return next;
      if (action === "finish") return { ok: false, code: "quality_gate" };
      return { ok: true };
    },
  });
  await tick();
  assert.deepEqual(calls.map(c => c.action), ["next", "finish", "failed"]);
  assert.equal(calls[2].body.reason, "quality_failed");
});

test("standalone workers wait only until the Guild's draft deadline, including short remaining holds", async t => {
  const now = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const { restart, next, calls, drafts } = await setup(t);
  const tick = restart();
  for (const reason of ["draft_cooldown", "paid_draft_pause"]) {
    for (const delay of [21600000, 900]) {
      Object.assign(next, { state: "waiting", reason, cooldownUntil: now + delay });
      assert.equal(await tick(), delay);
    }
    next.cooldownUntil = now;
    assert.equal(await tick(), 5000);
    next.cooldownUntil = String(now + 21600000);
    assert.equal(await tick(), 120000);
    delete next.cooldownUntil;
    assert.equal(await tick(), 120000);
  }
  Object.assign(next, { state: "waiting", reason: "no_eligible_work", cooldownUntil: now + 21600000 });
  assert.equal(await tick(), 120000);
  Object.assign(next, { state: "paused", reason: "paid_draft_pause" });
  assert.equal(await tick(), 120000);
  assert.ok(calls.every(call => call.action === "next"));
  assert.deepEqual(drafts, []);
});

test("revisions require a receipt for the matching review request and round", async t => {
  const {next,config,logs,restart,drafts}=await setup(t);
  Object.assign(next,{state:"revision",round:1,requestId:randomUUID(),feedback:"Add a control case.",previous:"First version."});
  const receipt={claimId:next.claimId,requestId:next.requestId,version:1,status:"submitted"};
  for (const patch of [{requestId:randomUUID()},{version:2},{claimId:randomUUID()},{status:"open"}]) {
    config.response=()=>Response.json({ok:true,receipt:{...receipt,...patch}});
    await assert.rejects(restart()(),/mismatched revision receipt/);
  }
  assert.equal(logs.includes("Private revision submitted."),false);
  config.response=()=>Response.json({ok:true,receipt});
  await restart()();
  assert.equal(logs.filter(l=>l==="Private revision submitted.").length,1);
  assert.equal(drafts.length,1);
});

test("a provider usage limit is recognized only from the CLI's own final line", async () => {
  const run = text => draft("codex", "brief", { executable: process.execPath,
    prefix: ["-e", "console.error(" + JSON.stringify(text) + ");process.exit(1)", "--"] }).catch(error => error);
  const limit = "ERROR: You’ve hit your usage limit. Try again at Dec 23rd.";
  assert.equal((await run("user\nbrief\n" + limit)).limited, true);
  // Codex echoes the brief, so a limit mentioned before an unrelated failure does not count.
  assert.equal((await run(limit + "\nERROR: network")).limited, false);
});

test("a worker at its usage limit retries once, releases the job and then waits an hour", async t => {
  const { restart, config, calls, logs } = await setup(t);
  config.response = () => Response.json({ ok: true });
  const tick = restart({ draft: async () => {
    throw Object.assign(new Error("codex failed to finish the draft"), { limited: true });
  } });
  await assert.rejects(tick(), error => /usage limit reached/.test(error.message) && error.retryMs === 300000);
  assert.equal(await tick(), 3600000);
  assert.deepEqual(calls.map(c => c.action), ["next", "next", "failed"]);
  assert.equal(calls[2].body.reason, "model_failed");
  assert.match(logs.join(" "), /usage limit reached\. Next job in an hour/);
});

test("quality diagnostics never echo unrecognized server values", async t => {
  const { config, restart, logs } = await setup(t);
  config.response = action => action === "failed" ? Response.json({ ok: true })
    : Response.json({ code: "quality_gate", check: "too_short\nprivate detail", reason: "private message" }, { status: 400 });
  await restart()();
  assert.doesNotMatch(logs.join(" "), /private|Guild quality check/);
});
