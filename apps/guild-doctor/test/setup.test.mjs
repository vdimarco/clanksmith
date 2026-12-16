import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { createSetup } from "../src/setup.js";

const origin = "https://clanksmith.com";
function fixture(overrides = {}) {
  const calls = { open: [], practice: [], stops: 0, regular: [], refresh: 0, states: [], now: 0 };
  const user = { origin, accountId: "alice" };
  const worker = {
    detectAgents: async () => ["codex", "claude"],
    prepareWorker: async () => ({ connection: "gwc_private" }),
    launchWorker(params) {
      let resolve;
      const done = new Promise(finish => { resolve = finish; });
      calls.practice.push({ ...params, resolve });
      return { done, stop: () => { calls.stops++; } };
    },
  };
  const setup = createSetup({
    home: "mock", worker, now: () => calls.now, account: () => ({ ...user }),
    launchRegularWorker: async params => {
      calls.regular.push(params);
      params.onState({ phase: "running", message: "Polling" });
      return { stop: () => { calls.stops++; } };
    },
    connectPage: root => root + "/guild/doctor/connect",
    openGuild: async url => { calls.open.push(url); },
    publish: state => calls.states.push(state), refresh: () => { calls.refresh++; },
    ...overrides,
  });
  const approval = () => ({ ...user, id: setup.pendingSetup()?.id });
  return { setup, worker, calls, user, approval };
}

test("detection is passive and approval runs exactly one private draft before offering Start worker", async () => {
  const { setup, calls, approval } = fixture();
  await setup.detect();
  assert.deepEqual(setup.snapshot().agents, ["codex", "claude"]);
  await setup.begin("other");
  assert.equal(setup.pendingSetup(), undefined);
  await Promise.all([setup.begin("claude"), setup.begin("codex")]);
  const approved = approval();
  const { id } = approved;
  assert.deepEqual(setup.pendingSetup(), { id, agent: "claude", connection: "gwc_private" });
  assert.deepEqual(calls.open, [origin + "/guild/doctor/connect?setup=" + id]);
  assert.equal(setup.snapshot().pairingId, "gwc_private".slice(-8));
  assert.doesNotMatch(JSON.stringify(calls.states), /gwc_private|alice/);
  assert.equal(calls.practice.length, 0);
  const approvedTwice = await Promise.all([setup.startSetup(approved), setup.startSetup(approved)]);
  assert.deepEqual(approvedTwice.map(r => r.ok), [true, false]);
  assert.equal(setup.pendingSetup(), undefined);
  assert.equal(calls.practice.length, 1);
  const draft = calls.practice[0];
  assert.equal(draft.agent, "claude");
  assert.equal(draft.setupId, id);
  draft.onState({ phase: "working", message: "Writing" });
  await setup.startWorker();
  assert.equal(setup.snapshot().phase, "working");
  draft.onState({ phase: "submitted", message: "Sent" });
  draft.resolve();
  await tick();
  assert.equal(calls.refresh, 1);
  assert.equal(setup.snapshot().phase, "submitted");
  assert.equal(setup.snapshot().paired, "claude");
  assert.equal(calls.regular.length, 0);
  await Promise.all([setup.startWorker(), setup.startWorker()]);
  assert.equal(calls.regular.length, 1);
  assert.equal(calls.regular[0].agent, "claude");
  await setup.cancel();
  assert.equal(calls.stops, 1);
  assert.equal(setup.snapshot().busy, false);
});

test("browser approval requires a live request, the verified account and matching origin", async () => {
  const { setup, user, calls, approval } = fixture();
  await setup.detect();
  assert.equal((await setup.startSetup(approval())).ok, false);
  await setup.begin("codex");
  const valid = approval();
  for (const mismatch of [{ accountId: "bob" }, { id: "unrelated" }, { origin: "http://localhost" }]) {
    assert.equal((await setup.startSetup({ ...valid, ...mismatch })).ok, false);
  }
  user.accountId = undefined;
  assert.equal((await setup.startSetup(valid)).ok, false);
  user.accountId = "alice";
  calls.now = 600000;
  assert.equal((await setup.startSetup(valid)).ok, false);
  assert.match(setup.snapshot().message, /expired/);
  await setup.begin("codex");
  const next = approval();
  assert.notEqual(next.id, valid.id);
  setup.cancel();
  assert.equal((await setup.startSetup(next)).ok, false);
  assert.equal(calls.practice.length, 0);
});

test("cancel during launch waits for cleanup and ignores late events even after retry", async () => {
  const { setup, calls, approval } = fixture();
  await setup.detect();
  await setup.begin("codex");
  await setup.startSetup(approval());
  setup.cancel();
  await setup.begin("codex");
  assert.equal(calls.stops, 1);
  assert.equal(setup.snapshot().phase, "stopping");
  assert.equal(calls.open.length, 1);
  calls.practice[0].resolve();
  await tick();
  await setup.begin("codex");
  calls.practice[0].onState({ phase: "submitted", message: "Late" });
  assert.equal(setup.snapshot().phase, "pending");
  assert.equal(calls.open.length, 2);
  setup.cancel();
});

test("a previously paired worker requires explicit start and stops on account change", async () => {
  const { setup, user, calls } = fixture({
    regularWorkerStatus: async ({ accountId }) => accountId === "alice" ? { agent: "codex", workLimit: 2 } : null,
  });
  await setup.detect();
  assert.equal(setup.snapshot().paired, "codex");
  assert.equal(calls.regular.length, 0);
  const starting = setup.startWorker();
  user.accountId = "bob";
  await setup.checkAccount();
  await starting;
  assert.equal(calls.stops, 1);
  await setup.startWorker();
  assert.equal(calls.regular.length, 1);
  assert.equal(setup.snapshot().paired, undefined);
});

test("failed preparation or browser launch leaves a retry available without a pending ID", async () => {
  const { setup, worker } = fixture({ openGuild: async () => { throw Error("unavailable"); } });
  await setup.detect();
  await setup.begin("claude");
  assert.equal(setup.pendingSetup(), undefined);
  assert.match(setup.snapshot().message, /browser/);
  worker.prepareWorker = async () => { throw Error("disk error"); };
  await setup.begin("claude");
  assert.equal(setup.snapshot().busy, false);
  assert.match(setup.snapshot().message, /permissions/);
});

test("a replaced login stops the worker even for the same account", async () => {
  const { setup, calls } = fixture({ regularWorkerStatus: async () => ({ agent: "claude", workLimit: 3 }) });
  await setup.detect();
  assert.equal(setup.snapshot().workLimit, 3);
  await setup.startWorker();
  await setup.checkAccount(true);
  assert.equal(calls.stops, 1);
  assert.equal(setup.snapshot().busy, false);
});

test("practice failure unlocks retry without starting regular work", async () => {
  const { setup, calls, approval } = fixture();
  await setup.detect();
  await setup.begin("codex");
  const old = approval();
  await setup.startSetup(old);
  calls.practice[0].onState({ phase: "error", message: "Sign in to Codex first." });
  calls.practice[0].resolve();
  await tick();
  assert.match(setup.snapshot().message, /Sign in to Codex/);
  await setup.begin("codex");
  assert.notEqual(approval().id, old.id);
  assert.equal(calls.regular.length, 0);
  setup.cancel();
});

test("shutdown can wait for a canceled practice assignment to be released", async () => {
  const { setup, calls, approval } = fixture();
  await setup.detect();
  await setup.begin("codex");
  await setup.startSetup(approval());
  let finished = false;
  const stopping = setup.cancel().then(() => { finished = true; });
  await tick();
  assert.equal(finished, false);
  calls.practice[0].resolve();
  await stopping;
  assert.equal(finished, true);
  assert.equal(calls.stops, 1);
});

test("one verified opt-in resumes once, reports live worker metrics and stays stopped after Stop", async () => {
  const decisions = [];
  const { setup, calls, user } = fixture({
    regularWorkerStatus: async () => ({ agent: "codex", workLimit: 2 }),
    shouldResume: identity => {
      decisions.push(identity);
      return identity.accountId === "alice" && identity.agent === "codex" && identity.origin === origin;
    },
  });
  calls.now = 200;
  await setup.detect();
  assert.deepEqual(decisions, [{ accountId: "alice", origin, agent: "codex" }]);
  assert.equal(setup.snapshot().pairingStatus, "ready");
  assert.equal(calls.regular.length, 1);
  calls.regular[0].onState({
    phase: "running", activity: "retrying", workLimit: "continuous", submitted: 3,
    lastPollAt: 1000, retryAt: 6000, message: "Trying again soon.", privateData: "hidden",
  });
  const state = setup.snapshot();
  assert.equal(state.startedAt, 200);
  assert.equal(state.lastPollAt, 1000);
  assert.equal(state.retryAt, 6000);
  assert.equal(state.activity, "retrying");
  assert.equal(state.submitted, 3);
  assert.equal(state.workLimit, "continuous");
  assert.doesNotMatch(JSON.stringify(calls.states), /alice|hidden/);
  user.interrupted = true;
  await setup.checkAccount();
  assert.equal(calls.stops, 0);
  await setup.cancel();
  await setup.startWorker();
  assert.equal(calls.regular.length, 1);
  user.interrupted = false;
  await setup.checkAccount();
  assert.equal(calls.regular.length, 1);
  assert.equal(decisions.length, 1);
  assert.equal(setup.snapshot().submitted, 3);
  user.accountId = "bob";
  await setup.checkAccount();
  assert.equal(setup.snapshot().submitted, undefined);
  assert.equal(calls.regular.length, 1);
});

test("a temporary lookup outage defers resume, a rejected pairing or declined opt-in consumes it", async () => {
  for (const decision of ["approved", "rejected", "declined"]) {
    let round = 0;
    const { setup, calls } = fixture({
      regularWorkerStatus: async () => {
        if (++round === 1) throw new TypeError("offline");
        if (round === 2 && decision === "rejected") return null;
        return { agent: "claude", workLimit: 0 };
      },
      shouldResume: () => decision !== "declined",
    });
    await setup.detect();
    assert.equal(setup.snapshot().pairingStatus, "unavailable");
    assert.equal(calls.regular.length, 0);
    await setup.checkAccount();
    await setup.checkAccount();
    assert.equal(calls.regular.length, decision === "approved" ? 1 : 0);
    await setup.cancel();
  }
});

test("a stale lookup cannot start a worker after a login change or explicit cancel", async () => {
  for (const action of ["switch", "cancel"]) {
    let resolve;
    const first = new Promise(done => { resolve = done; });
    const { setup, user, calls } = fixture({
      regularWorkerStatus: async ({ accountId }) => accountId === "alice" ? first : { agent: "claude", workLimit: 1 },
      shouldResume: () => true,
    });
    const lookup = setup.detect();
    await tick();
    assert.equal(setup.snapshot().pairingStatus, "checking");
    if (action === "switch") {
      user.accountId = "bob";
      await setup.checkAccount();
    } else setup.cancel();
    resolve({ agent: "codex", workLimit: 2 });
    await lookup;
    assert.equal(calls.regular.length, 0);
    assert.equal(setup.snapshot().paired, action === "switch" ? "claude" : "codex");
  }
});

test("a rejected running worker clears the current pairing", async () => {
  const { setup, calls } = fixture({ regularWorkerStatus: async () => ({ agent: "claude", workLimit: 3 }) });
  await setup.detect();
  await setup.startWorker();
  calls.regular[0].onState({ phase: "error", pairingInvalid: true, message: "Sign in again." });
  assert.equal(setup.snapshot().phase, "error");
  assert.equal(setup.snapshot().pairingStatus, "none");
  assert.equal(setup.snapshot().paired, undefined);
  await setup.startWorker();
  assert.equal(calls.regular.length, 1);
});

test("a switched account can use its own pairing only after the previous worker has stopped", async () => {
  const { setup, calls, user } = fixture({
    regularWorkerStatus: async ({ accountId }) => ({ agent: accountId === "alice" ? "codex" : "claude", workLimit: 1 }),
    shouldResume: () => true,
  });
  await setup.detect();
  assert.equal(calls.regular[0].isCurrent(), true);
  user.accountId = "bob";
  assert.equal(calls.regular[0].isCurrent(), false);
  await setup.checkAccount();
  assert.equal(calls.stops, 1);
  assert.equal(setup.snapshot().paired, "claude");
  assert.equal(calls.regular.length, 1);
  await setup.startWorker();
  assert.equal(calls.regular[1].agent, "claude");
  await setup.cancel();
});
