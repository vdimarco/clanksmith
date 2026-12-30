import assert from "node:assert/strict";
import test from "node:test";
import { desktopJobBoard } from "../../../packages/guild-doctor/src/checks.ts";
import { createJobStarter, jobDestination, readJobs } from "../src/jobs.js";

const origin = "https://clanksmith.com";
const accountId = "verified";
const session = {
  status: () => ({ accountId }),
  credential: () => ({ origin, token: "test" }),
};
const options = { session, report: { accountId }, parse: desktopJobBoard };

test("the compatibility list is read-only and only shows open listings and the member's own unexpired claims", async () => {
  const now = Date.now();
  const expiresAt = now + 60000;
  const data = {
    ok: true,
    jobs: [
      { id: "a", state: "open", title: "Layout", skills: ["code"], url: "private" },
      { id: "b", state: "yours", claimId: "mine", title: "Guide", expiresAt, handle: "private" },
      { id: "c", state: "yours", claimId: "past", expiresAt: now - 1 },
      ...["claimed", "closed", "accepted", "submitted", "in-review", "other"].map(state => ({ id: state, state })),
    ],
    dueSoon: [{ claimId: "mine", expiresAt }, { claimId: "extra", expiresAt, title: "Revise", nextStep: "private" }],
  };
  const board = await readJobs({ ...options, request: async (url, init) => {
    assert.equal(url, origin + "/guild/mcp");
    assert.equal(init.redirect, "error");
    assert.deepEqual(JSON.parse(init.body).params, { name: "list_guild_jobs", arguments: {} });
    return Response.json({ result: { structuredContent: data } });
  } });
  assert.deepEqual(board.active.map(row => row.id), ["mine", "extra"]);
  assert.deepEqual(board.open.map(row => row.id), ["a"]);
  assert.doesNotMatch(JSON.stringify(board), /private/);
  for (const data of [{ ok: false, jobs: [] }, { ok: true }, null]) {
    assert.equal(await readJobs({ ...options, request: async () => Response.json({ result: { structuredContent: data } }) }), undefined);
  }
});

test("foreground refresh uses only the verified account's Doctor status and drops stale replies", async () => {
  const jobBoard = { active: [], open: [] };
  const current = { ...options, report: { accountId, jobBoard } };
  const request = async (url, init) => {
    assert.equal(url, origin + "/guild/doctor?jobs=1");
    assert.equal(init.method || "GET", "GET");
    assert.equal(init.redirect, "error");
    return Response.json({ ok: true, accountId, jobBoard });
  };
  assert.deepEqual(await readJobs({ ...current, request }), jobBoard);
  let token = "first";
  const changed = { ...session, credential: () => ({ origin, token }) };
  assert.equal(await readJobs({ ...current, session: changed, request: (...args) => {
    token = "second";
    return request(...args);
  } }), undefined);
  assert.equal(await readJobs({ ...current, request: async () => Response.json({ ok: true, accountId: "other", jobBoard }) }), undefined);
  assert.equal(await readJobs({ ...current, request: async () => new Response("", { status: 503 }) }), undefined);
  for (const invalid of [
    { ...session, status: () => ({}) },
    { ...session, credential: () => ({ origin: "https://example.org", token: "other" }) },
  ]) assert.equal(await readJobs({ ...current, session: invalid, request: () => assert.fail("unexpected request") }), undefined);
});

test("job links resolve only to known Guild views", () => {
  assert.equal(jobDestination(origin, "history"), origin + "/guild/dashboard#work-history");
  assert.equal(jobDestination(origin, "desk"), origin + "/guild#jobs");
  assert.equal(jobDestination(origin, "open", "a-1"), origin + "/guild#task-a-1");
  assert.equal(jobDestination(origin, "active", "c_1"), origin + "/guild/dashboard#claim-c_1");
  for (const id of ["", false, null, "a?x=2", "#abc", "gld_private", "https://other.com", "../somewhere"]) {
    assert.equal(jobDestination(origin, "active", id), undefined);
    assert.equal(jobDestination(origin, "open", id), undefined);
  }
  assert.equal(jobDestination("https://example.org", "open", "a"), undefined);
  assert.equal(jobDestination(origin, "other", "a"), undefined);
});

const report = { accountId, jobBoard: { active: [], open: [
  { id: "ready", workerReady: true, manualAllowed: true },
  { id: "interactive", workerReady: false, manualAllowed: true },
  { id: "blocked", workerReady: false, manualAllowed: false },
  { id: "legacy" },
] } };
const started = { ok: true, mode: "worker", claimId: "claim-1", expiresAt: Date.now() + 3600000, replayed: false };

test("start posts only the selected job, mode and displayed account, and returns only confirmation fields", async () => {
  for (const [jobId, mode] of [["ready", "worker"], ["interactive", "manual"]]) {
    const calls = [];
    const receipt = { ...started, mode, replayed: mode === "manual" };
    const start = createJobStarter(session, async (url, init) => {
      calls.push([url, init.method, init.redirect, init.headers, JSON.parse(init.body)]);
      return Response.json({ ...receipt, workBrief: "private", workerId: "private", note: "private" });
    });
    assert.deepEqual(await start(report, jobId, mode, accountId), receipt);
    assert.deepEqual(calls, [[origin + "/guild/doctor/start", "POST", "error",
      { authorization: "Bearer test", accept: "application/json", "content-type": "application/json" },
      { jobId, mode, accountId }]]);
  }
});

test("the bridge refuses unknown or unavailable starts before any write", async () => {
  let writes = 0;
  const request = async () => { writes++; return Response.json(started); };
  const start = createJobStarter(session, request);
  for (const id of ["", null, ["ready"], "bad/id", "gld_private", "a".repeat(129)]) {
    assert.equal((await start(report, id, "manual", accountId)).code, "invalid_request");
  }
  for (const [id, mode, code] of [
    ["ready", "other", "invalid_request"], ["gone", "manual", "job_unavailable"],
    ["interactive", "worker", "worker_blocked"], ["blocked", "manual", "manual_blocked"],
    ["legacy", "worker", "unsupported"], ["legacy", "manual", "unsupported"],
  ]) assert.equal((await start(report, id, mode, accountId)).code, code);
  assert.equal((await start({ accountId }, "ready", "worker", accountId)).code, "unsupported");
  assert.equal((await start({ accountId, jobBoard: { open: null } }, "ready", "worker", accountId)).code, "catalog_unavailable");
  assert.equal((await start(report, "ready", "worker", "previous")).code, "account_changed");
  assert.equal((await start({ ...report, accountId: "previous" }, "ready", "worker", accountId)).code, "account_changed");
  for (const invalid of [
    { ...session, status: () => ({}) },
    { ...session, credential: () => ({ origin, token: "" }) },
    { ...session, credential: () => ({ origin: "https://example.org", token: "test" }) },
  ]) assert.equal((await createJobStarter(invalid, request)(report, "ready", "worker", accountId)).code, "not_signed_in");
  assert.equal(writes, 0);
});

test("a second click cannot start the same job in another mode and a credential switch discards the receipt", async () => {
  let token = "original";
  let writes = 0;
  const start = createJobStarter({ ...session, credential: () => ({ origin, token }) }, async () => {
    writes++;
    return Response.json(started);
  });
  const first = start(report, "ready", "worker", accountId);
  const duplicate = start(report, "ready", "manual", accountId);
  token = "replacement";
  assert.equal((await duplicate).code, "pending");
  assert.equal((await first).code, "account_changed");
  assert.equal(writes, 1);
});

test("lost confirmations and refusals never retry, switch jobs or expose arbitrary server text", async () => {
  for (const [request, code] of [
    [() => { throw new Error("private"); }, "uncertain"],
    [() => new Response("private"), "uncertain"],
    [() => Response.json({ ...started, claimId: "gwr_private" }), "uncertain"],
    [() => Response.json({ ...started, mode: "manual" }), "uncertain"],
    [() => Response.json({ ...started, expiresAt: -1 }), "uncertain"],
    [() => Response.json({ ...started, accountId: "other" }), "account_changed"],
    [() => new Response("", { status: 401 }), "not_signed_in"],
    [() => new Response("", { status: 404 }), "unsupported"],
    [() => new Response("", { status: 429 }), "rate_limited"],
    [() => Response.json({ ok: false, code: "worker_blocked", error: "private" }, { status: 409 }), "worker_blocked"],
    [() => Response.json({ ok: false, code: "__proto__", error: "private" }, { status: 500 }), "uncertain"],
  ]) {
    let writes = 0;
    const start = createJobStarter(session, async () => { writes++; return request(); });
    const result = await start(report, "ready", "worker", accountId);
    assert.equal(writes, 1);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.doesNotMatch(result.error, /private/);
    if (code === "uncertain") assert.match(result.error, /Check In progress/);
  }
});
