import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  detectAgents, getWorkerIdentity, launchWorker, prepareWorker, readWorkerIdentity,
} from "../src/auto-worker.js";

// Only synthetic agents in the test directory can be selected. Exercise real
// subprocess/stdin handling without using any installed agent or Guild server.
async function fixture(t, agent = "codex", behavior = "pass") {
  const home = await mkdtemp(join(tmpdir(), "guild doctor test "));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, process.platform !== "win32" ? "agent.js" : agent === "codex"
    ? "node_modules/@openai/codex/bin/codex.js" : "node_modules/@anthropic-ai/claude-code/cli.js");
  const log = join(home, "calls");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    let brief = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", data => brief += data);
    process.stdin.on("end", () => {
      fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args,brief,cwd:process.cwd()})+"\\n");
      if (${behavior === "fail"}) { console.error("private details"); process.exit(1); }
      if (${behavior === "signed-out"}) return console.log("Not logged in. Please run /login first.");
      if (${behavior === "wait"}) return setTimeout(() => process.exit(2), 10000);
      console.log("Compare the pairing ID, approve the worker and keep it running for a check-in.");
    });
  `, { mode: 0o700 });
  if (process.platform !== "win32") await symlink(file, join(home, agent));
  const setupId = randomUUID();
  const accountId = "b".repeat(64);
  const claimId = randomUUID();
  const states = [];
  const calls = [];
  let assignment = { ok: true, state: "assigned", claimId, attemptId: claimId,
    job: { id: "guild-onboarding-practice", workBrief: "Write my private practice checklist." } };
  const receipt = { kind: "practice", claimId, status: "submitted" };
  const options = {
    home, agent, origin: "http://127.0.0.1:34567", accountId, setupId, directories: [home],
    onState: state => states.push(state),
    fetchImpl: async (url, init) => {
      const path = new URL(url).pathname;
      calls.push({ path, init, body: JSON.parse(init.body) });
      if (path === "/guild/work/doctor-practice") return Response.json(assignment);
      if (path === "/guild/work/finish") return Response.json({ ok: true, receipt });
      if (path === "/guild/work/failed") return Response.json({ ok: true });
      throw new Error("Unexpected request");
    },
  };
  return { home, log, options, calls, states, assignment, receipt };
}

test("discovery never starts agents and the dedicated Doctor identity is private and stable", async t => {
  const { home, log, options } = await fixture(t);
  assert.deepEqual(await detectAgents(options), ["codex"]);
  assert.deepEqual(await detectAgents({ directories: [] }), []);
  await assert.rejects(readFile(log), { code: "ENOENT" });
  assert.equal(await readWorkerIdentity(home), null);
  const [one, two] = await Promise.all([prepareWorker(home), prepareWorker(home)]);
  assert.deepEqual(one, two);
  const saved = await getWorkerIdentity(home);
  assert.deepEqual(saved, await readWorkerIdentity(home));
  assert.deepEqual(one, { connection: "gwc_" + createHash("sha256").update(saved.token).digest("hex") });
  assert.match(saved.token, /^gwr_[a-f0-9]{64}$/);
  assert.match(saved.workerId, /^[a-f0-9-]{36}$/);
  if (process.platform !== "win32") {
    assert.equal((await stat(saved.directory)).mode & 0o077, 0);
    assert.equal((await stat(join(saved.directory, "identity.json"))).mode & 0o077, 0);
  }
  await assert.rejects(stat(join(home, ".config", "clanksmith-guild-worker")), { code: "ENOENT" });
});

for (const agent of ["codex", "claude"]) {
  test(agent + " handles a single private draft without polling for ordinary work", async t => {
    const { home, log, options, calls, states, assignment } = await fixture(t, agent);
    const { token, workerId } = await getWorkerIdentity(home);
    await launchWorker(options).done;
    assert.deepEqual(states.map(s => s.phase), ["starting", "working", "submitted"]);
    assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/finish"]);
    assert.deepEqual(calls[0].body, { accountId: options.accountId, setupId: options.setupId, worker_id: workerId });
    for (const call of calls) {
      assert.equal(call.init.headers.Authorization, "Bearer " + token);
      assert.equal(call.init.redirect, "error");
      assert.equal(call.init.method, "POST");
    }
    assert.equal(calls[1].body.claim_id, assignment.claimId);
    assert.equal(calls[1].body.attempt_id, assignment.attemptId);
    assert.equal(calls[1].body.worker_id, workerId);
    assert.equal(calls[1].body.author, agent);
    assert.match(calls[1].body.result, /pairing ID/);
    const invocation = JSON.parse(await readFile(log, "utf8"));
    assert.ok(invocation.brief.startsWith(assignment.job.workBrief));
    assert.equal(invocation.args[0], agent === "codex" ? "exec" : "-p");
    assert.ok(invocation.args.includes(agent === "codex" ? "read-only" : "--strict-mcp-config"));
    assert.ok(invocation.args.includes(agent === "codex" ? "shell_tool" : '{"disableAllHooks":true}'));
    assert.doesNotMatch(JSON.stringify({ states, invocation }), /gwr_|gld_|gwc_/);
    await assert.rejects(stat(invocation.cwd), { code: "ENOENT" });
  });
}

test("completed practice and unexpected jobs never invoke an agent or submit anything", async t => {
  const { home, log, options, calls, states, assignment } = await fixture(t);
  await prepareWorker(home);
  assignment.job.id = "ordinary-job";
  await launchWorker(options).done;
  assert.equal(states.at(-1).phase, "error");
  assignment.state = "submitted";
  await launchWorker(options).done;
  assert.equal(states.at(-1).phase, "submitted");
  await launchWorker({ ...options, origin: "https://untrusted.invalid" }).done;
  assert.equal(states.at(-1).phase, "error");
  assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/doctor-practice"]);
  await assert.rejects(readFile(log), { code: "ENOENT" });
});

test("a lost practice assignment retries the same setup and runs the model once", async t => {
  const { home, log, options, calls, states } = await fixture(t);
  await prepareWorker(home);
  const offline = async (url, init) => {
    const response = await options.fetchImpl(url, init);
    if (calls.length === 1) throw new Error("Connection closed");
    return response;
  };
  await launchWorker({ ...options, fetchImpl: offline }).done;
  assert.equal(states.at(-1).phase, "submitted");
  assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/doctor-practice", "/guild/work/finish"]);
  assert.deepEqual(calls[0].body, calls[1].body);
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
});

test("a lost response retries only delivery of the same result", async t => {
  const { home, log, options, calls, states } = await fixture(t);
  await prepareWorker(home);
  const offline = async (url, init) => {
    const response = await options.fetchImpl(url, init);
    if (url.endsWith("/finish") && calls.length === 2) throw new Error("private details");
    return response;
  };
  await launchWorker({ ...options, fetchImpl: offline }).done;
  assert.equal(states.at(-1).phase, "submitted");
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/finish", "/guild/work/finish"]);
  assert.deepEqual(calls[1].body, calls[2].body);
  assert.doesNotMatch(JSON.stringify(states), /private details/);
});

test("a different receipt cannot report a successful practice run", async t => {
  const { home, options, states, receipt } = await fixture(t);
  await prepareWorker(home);
  receipt.claimId = randomUUID();
  await launchWorker(options).done;
  assert.equal(states.at(-1).phase, "error");
});

test("a quality rejection releases practice without running the model again", async t => {
  const { home, options, calls, log, states } = await fixture(t);
  await prepareWorker(home);
  const reject = async (url, init) => {
    const response = await options.fetchImpl(url, init);
    return url.endsWith("/finish") ? Response.json({ ok: false, code: "quality_gate" }, { status: 400 }) : response;
  };
  await launchWorker({ ...options, fetchImpl: reject }).done;
  assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/finish", "/guild/work/failed"]);
  assert.equal(calls.at(-1).body.reason, "quality_failed");
  assert.equal((await readFile(log, "utf8")).trim().split("\n").length, 1);
  assert.equal(states.at(-1).phase, "error");
});

for (const behavior of ["fail", "signed-out"]) {
  test("an agent error releases only practice and redacts details (" + behavior + ")", async t => {
    const { home, options, calls, states } = await fixture(t, "claude", behavior);
    await prepareWorker(home);
    await launchWorker(options).done;
    assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/failed"]);
    assert.equal(calls[1].body.reason, "model_failed");
    assert.equal(states.at(-1).phase, "error");
    assert.doesNotMatch(JSON.stringify(states), /private details|gwr_|gld_/);
  });
}

test("canceling during execution aborts the child and never submits a result", async t => {
  const { home, log, options, calls, states } = await fixture(t, "codex", "wait");
  await prepareWorker(home);
  const run = launchWorker(options);
  try {
    for (let i = 0; i < 100 && !await stat(log).catch(() => null); i++) {
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(await stat(log));
  } finally {
    run.stop();
    await run.done;
  }
  assert.deepEqual(states.map(s => s.phase), ["starting", "working"]);
  assert.deepEqual(calls.map(c => c.path), ["/guild/work/doctor-practice", "/guild/work/failed"]);
  assert.equal(calls[1].body.reason, "interrupted");
});
