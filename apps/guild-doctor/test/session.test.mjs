import assert from "node:assert/strict";
import test from "node:test";
import { createSession } from "../src/session.js";

function report(accountId, failedId) {
  return {
    accountId,
    checks: ["sign-in", "mcp", "local-config"].map(id => ({
      id, status: id === failedId ? "fail" : "ok", detail: id + " needs attention", fixable: id === "local-config",
    })),
  };
}

function fixture() {
  const reports = [], messages = [], changes = [];
  const origin = "https://guild.example.test";
  let saved = { token: "first", origin };
  const doctor = {
    DEFAULT_ORIGIN: origin,
    loadCredential: () => saved,
    saveCredential: (_home, value) => { saved = value; },
    tokenOk: token => Boolean(token),
    runChecks: async ({ token }) => report(token, "local-config"),
    applyLocalFixes: options => { changes.push(options); return [{ action: "created", path: "mcp.json" }]; },
    refreshLocalCheck: result => report(result.accountId),
    saveCapacity: async options => { changes.push(options); return { ok: true }; },
  };
  const session = createSession({ home: "fixture", doctor, publish: value => reports.push(value), message: text => messages.push(text), wait: async () => {} });
  return { session, reports, messages, changes, doctor };
}

test("overlapping refreshes share the same check and status keeps the real check time", async () => {
  const { session, reports } = fixture();
  const a = session.check();
  const b = session.check();
  assert.equal(a, b);
  await Promise.all([a, b]);
  assert.equal(reports.length, 1);
  assert.equal(session.signedIn(), true);
  const status = session.status();
  assert.equal(status.accountId, "first");
  assert.ok(status.checkedAt > 0);
  assert.deepEqual(session.status(), status);
});

test("a late old check cannot replace a report from a verified browser handoff", async () => {
  const { session, reports, doctor } = fixture();
  const late = Promise.withResolvers();
  doctor.runChecks = ({ token }) => token === "first" ? late.promise : Promise.resolve(report(token));
  const before = session.check();
  const next = { token: "second", origin: doctor.DEFAULT_ORIGIN };
  assert.equal(await session.verify(next, "second"), true);
  doctor.saveCredential("fixture", next);
  session.onSaved(next);
  late.resolve(report("first"));
  assert.equal((await before).accountId, "second");
  assert.equal(session.status().accountId, "second");
  assert.equal(reports.length, 1);
});

test("manual, deep-link and browser sign-in require verification before replacing a working login", async () => {
  const { session, doctor } = fixture();
  await session.check();
  for (const id of ["sign-in", "mcp"]) {
    doctor.runChecks = async () => report("second", id);
    assert.equal(await session.connect("second"), false);
    assert.equal(session.credential().token, "first");
    assert.equal(session.status().accountId, "first");
  }
  doctor.runChecks = async () => report("second");
  assert.equal(await session.verify({ token: "second" }, "other"), false);
  assert.equal(session.credential().token, "first");
  assert.equal(await session.connect("second"), true);
  assert.equal(session.status().accountId, "second");
});

test("repair revalidates a previously working login and never writes rejected settings", async () => {
  const { session, changes, doctor } = fixture();
  await session.check();
  doctor.runChecks = async () => report("first", "mcp");
  assert.equal((await session.connectAgents(["cursor"])).ok, false);
  assert.equal(session.signedIn(), false);
  assert.equal((await session.saveCapacity({ maxConcurrent: 1, hoursPerWeek: 10 })).ok, false);
  assert.equal(changes.length, 0);
});

test("repair updates displayed file status without a second heartbeat and reports skipped files", async () => {
  const { session, doctor } = fixture();
  await session.check();
  let checks = 0;
  doctor.runChecks = async () => { checks++; return report("first", "local-config"); };
  doctor.applyLocalFixes = () => [{ action: "skipped", error: "Check this file manually." }];
  const result = await session.connectAgents(["cursor"]);
  assert.equal(result.ok, false);
  assert.equal(result.fixes[0].error, "Check this file manually.");
  assert.equal(checks, 1);
});

test("a successful capacity edit invalidates a pending older snapshot", async () => {
  const { session, doctor, reports, changes } = fixture();
  await session.check();
  const old = Promise.withResolvers();
  doctor.runChecks = () => old.promise;
  const pending = session.check();
  doctor.runChecks = async () => ({ ...report("first"), capacity: { maxConcurrent: 2 } });
  assert.equal((await session.saveCapacity({ maxConcurrent: 2, hoursPerWeek: 10 })).ok, true);
  old.resolve({ ...report("first"), capacity: { maxConcurrent: 1 } });
  await pending;
  assert.equal(reports.at(-1).capacity.maxConcurrent, 2);
  assert.equal(changes.length, 1);
  assert.equal((await session.saveCapacity({ maxConcurrent: 25, hoursPerWeek: 10 })).ok, false);
  assert.equal(changes.length, 1);
});

test("only a running worker can retain its verified identity across a temporary connection failure", async () => {
  const { session, doctor, changes } = fixture();
  const online = doctor.runChecks;
  const offline = async options => {
    assert.equal(options.desktop, true);
    return { ...report(undefined, "sign-in"), connectionInterrupted: true };
  };
  doctor.runChecks = offline;
  await session.check();
  assert.equal(session.workerAccountId(), undefined);
  doctor.runChecks = online;
  await session.check();
  assert.equal(session.workerAccountId(), "first");
  doctor.runChecks = offline;
  await session.check();
  await session.check();
  assert.equal(session.workerAccountId(), "first");
  assert.equal(session.status().accountId, undefined);
  assert.equal(session.signedIn(), false);
  assert.equal((await session.connectAgents(["cursor"])).ok, false);
  assert.equal((await session.saveCapacity({ hoursPerWeek: 1, maxConcurrent: 1 })).ok, false);
  assert.equal(changes.length, 0);
  doctor.saveCredential("fixture", { token: "second", origin: doctor.DEFAULT_ORIGIN });
  assert.equal(session.workerAccountId(), undefined);
  await session.check();
  assert.equal(session.workerAccountId(), undefined);
});

test("rejected credentials or mismatched partial reports discard the remembered worker identity", async () => {
  for (const failure of [report("first", "sign-in"), report("first", "mcp"),
    { ...report("second", "mcp"), connectionInterrupted: true }]) {
    const { session, doctor } = fixture();
    await session.check();
    doctor.runChecks = async () => failure;
    await session.check();
    assert.equal(session.workerAccountId(), undefined);
    doctor.runChecks = async () => ({ ...report(undefined, "sign-in"), connectionInterrupted: true });
    await session.check();
    assert.equal(session.workerAccountId(), undefined);
  }
});

test("only the agents the member selected are changed", async () => {
  const { session, doctor } = fixture();
  await session.check();
  const writes = [];
  doctor.applyLocalFixes = options => { writes.push(options.selected); return []; };
  for (const value of [undefined, [], [1], "cursor"]) assert.equal((await session.connectAgents(value)).ok, false);
  assert.equal(writes.length, 0);
  assert.equal((await session.connectAgents(["cursor"])).ok, true);
  assert.deepEqual(writes, [["cursor"]]);
});

test("an agent can be disconnected while signed out, and the files are checked again", async () => {
  const { session, doctor, reports } = fixture();
  doctor.runChecks = async () => report("first", "sign-in");
  await session.check();
  assert.equal(session.signedIn(), false);
  const stale = Promise.withResolvers();
  doctor.runChecks = () => stale.promise;
  const pending = session.check();
  const removed = [];
  doctor.removeLocalEntry = options => { removed.push(options); return { action: "updated", path: "mcp.json" }; };
  doctor.runChecks = async () => ({ ...report("first"), fresh: true });
  assert.deepEqual(session.disconnectAgent("cursor"), { ok: true });
  stale.resolve(report("first"));
  await pending;
  assert.deepEqual(removed, [{ home: "fixture", id: "cursor" }]);
  assert.equal(reports.at(-1).fresh, true);
  doctor.removeLocalEntry = () => ({ action: "failed", path: "mcp.json", error: "Delete it manually." });
  assert.deepEqual(session.disconnectAgent("cursor"), { ok: false, error: "Delete it manually." });
});

test("connecting an agent survives a short outage and explains a longer one", async () => {
  const { session, doctor, changes } = fixture();
  await session.check();
  const outage = { ...report(undefined, "sign-in"), connectionInterrupted: true };
  let failures = 2;
  doctor.runChecks = async () => failures-- > 0 ? outage : report("first");
  assert.equal((await session.connectAgents(["cursor"])).ok, true);
  assert.equal(changes.length, 1);
  failures = 3;
  const offline = await session.connectAgents(["cursor"]);
  assert.match(offline.error, /could not reach the Guild/);
  assert.equal(changes.length, 1);
  // The next attempt does not need a separate check first.
  assert.equal((await session.connectAgents(["cursor"])).ok, true);
  let checks = 0;
  doctor.runChecks = async () => { checks++; return report("first", "sign-in"); };
  assert.match((await session.connectAgents(["cursor"])).error, /sign-in needs attention Sign in again/);
  assert.equal(checks, 1);
  assert.equal(changes.length, 2);
});
