import assert from "node:assert/strict";
import test from "node:test";
import { desktopJobBoard } from "../../../packages/guild-doctor/src/checks.ts";
import { jobDestination, readJobs } from "../src/jobs.js";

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
