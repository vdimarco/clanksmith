import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { GuildBook } from "./book.mjs";

const now = Date.UTC(2026, 11, 30, 12);
const day = 86400000;
const origin = "https://example.test";
const hash = text => createHash("sha256").update(text).digest("hex");

function fixture(t) {
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected network request"));
  const book = new GuildBook();
  const at = now - 3600000;
  const member = {
    id: "member-one", handle: "Alex", status: "active", workerKey: "worker-private", email: "alex@example.test",
    agentTokenHash: hash("gld_example"), revealToken: "gld_example", payout: "private", pendingSampleOptIn: true,
    workLimit: 3, lastWorkPoll: now, lastWait: { reason: "mcp-only" }, lastPairedWorkPoll: at,
    pairedActivity: { at, state: "waiting", reason: "paid_draft_pause", cooldownUntil: now + 60000, sourceDrafts: "automatic" },
  };
  const other = { id: "member-two", handle: "Blair", status: "active", workLimit: 3 };
  book.state.members.push(member, other);
  for (const row of [member, other]) {
    book.state.sessions.push({ memberId: row.id, tokenHash: hash(row.handle), expiresAt: now + day });
  }
  const calls = [];
  const desk = { run(method, args) { calls.push(method); return book[method](args); } };
  const env = { GUILD_DESK: { getByName: () => desk }, X_REVIEW_TOKEN: "fake-admin" };
  const request = (path, method = "GET", body, headers) => handleGuild(new Request(origin + "/guild/app/" + path, {
    method, headers: { cookie: "guild_session=Alex", origin, "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  const status = async () => (await request("status")).json();
  const post = (input, headers) => request("pace", "POST", input, headers);
  return { book, member, other, request, status, post, calls };
}

test("web status reads only the signed-in member, without consuming notices, polling or returning private text", async t => {
  const { book, member, other, request, calls } = fixture(t);
  book.state.claims.push({
    id: "mine", memberId: member.id, title: "Adjust menu spacing", status: "open", automatic: true,
    claimedAt: now - 2000, expiresAt: now + 1000, workerId: "private", workResult: "private", reviewBrief: "private",
    note: "private", grade: { rationale: "private" },
  }, { id: "theirs", memberId: other.id, title: "Private", status: "open", claimedAt: now - 1000, automatic: true });
  const before = structuredClone(book.state);
  book.persist = () => assert.fail("A web status request must not write");
  const response = await request("status?memberId=member-two", "GET", undefined, { authorization: "Bearer fake-admin" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    ok: true, accountId: hash("guild-doctor:member-one"), handle: "Alex", now, paired: true, railway: false,
    state: "waiting", reason: "paid_draft_pause", cooldownUntil: now + 60000,
    sourceMode: "automatic", lastPoll: now - 3600000, limit: 3, resumeLimit: null, startsToday: 1,
    week: [0, 0, 0, 0, 0, 0, 1],
    jobs: [{ id: "mine", title: "Adjust menu spacing", status: "open", automatic: true,
      claimedAt: now - 2000, expiresAt: now + 1000, submittedAt: 0 }],
  });
  assert.deepEqual(calls, ["readSessionMember", "doctorWebStatus"]);
  assert.deepEqual(book.state, before);
});

test("status counts all starts across UTC boundaries, keeps older active jobs and limits the displayed history", async t => {
  const { book, member, status } = fixture(t);
  const midnight = now - day / 2;
  const add = (id, claimedAt, details = {}) => book.state.claims.push({
    id, memberId: member.id, title: "Fix spacing", status: "submitted", claimedAt, ...details,
  });
  add("old-open", midnight - 7 * day, { status: "open", expiresAt: now + day });
  add("first", midnight - 6 * day);
  add("yesterday", midnight - 1);
  for (let i = 0; i < 110; i++) add("recent-" + i, midnight + i, { automatic: true });
  add("manual", now - 10, { title: "private@example.test", status: "open", expiresAt: now });
  add("unsafe", now - 5, { title: "gld_abcdefgh", status: "private status" });
  add("latest", midnight, { submittedAt: now });
  const data = await status();
  assert.equal(data.startsToday, 110);
  assert.deepEqual(data.week, [1, 0, 0, 0, 0, 1, 113]);
  assert.equal(data.jobs.length, 100);
  assert.equal(data.jobs.at(-1).id, "old-open");
  assert.deepEqual(data.jobs.slice(0, 3).map(row => row.id), ["latest", "unsafe", "manual"]);
  assert.equal(data.jobs[1].status, "unknown");
  assert.equal(data.jobs[2].status, "expired");
  for (const job of data.jobs.slice(1, 3)) assert.equal(job.title, "Guild assignment");
});

test("status only displays validated paired activity and live deadlines", async t => {
  const { member, status } = fixture(t);
  member.pairedActivity.cooldownUntil = now;
  member.pairedActivity.sourceDrafts = "selected";
  assert.equal((await status()).cooldownUntil, 0);
  assert.equal((await status()).sourceMode, "selected");
  member.pairedActivity.at--;
  const stale = await status();
  assert.equal(stale.state, "");
  assert.equal(stale.reason, "");
  assert.equal(stale.sourceMode, "");
  delete member.workerKey;
  assert.equal((await status()).lastPoll, 0);
});

test("the app requires a current member cookie and only supports the declared methods", async t => {
  const { book, request, member } = fixture(t);
  for (const [path, method] of [["status", "GET"], ["pace", "POST"]]) {
    for (const authorization of ["Bearer fake-admin", "Bearer gld_example", ""]) {
      const response = await request(path, method, undefined, { cookie: "", authorization });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("cache-control"), "no-store");
    }
  }
  assert.equal((await request("status", "POST")).status, 405);
  assert.equal((await request("pace")).status, 405);
  member.status = "removed";
  assert.equal((await request("status")).status, 401);
  member.status = "active";
  book.state.sessions[0].expiresAt = now;
  assert.equal((await request("status")).status, 401);
});

test("pause and resume reuse the existing daily or continuous limit and leave claims, holds and settings intact", async t => {
  const { book, member, other, post, status } = fixture(t);
  book.state.claims.push({ id: "one", memberId: member.id, status: "open", expiresAt: now + day });
  member.allowResearch = true;
  member.draftCooldown = { local: { until: now + 60000 } };
  member.capacityOffer = { maxConcurrent: 2 };
  const before = structuredClone(book.state);
  for (const limit of [3, "continuous"]) {
    member.workLimit = limit;
    const { accountId } = await status();
    const pause = { accountId, action: "pause", limit, resumeLimit: null };
    const responses = await Promise.all([post(pause), post(pause)]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
    assert.equal(member.workLimit, 0);
    assert.equal((await status()).resumeLimit, limit);
    const resume = { accountId, action: "resume", limit: 0, resumeLimit: limit };
    assert.equal((await post({ ...resume, resumeLimit: 24 })).status, 409);
    const result = await post(resume);
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(await result.json(), { ok: true });
    assert.equal(member.workLimit, limit);
    assert.equal((await status()).resumeLimit, null);
    assert.equal((await post(resume)).status, 409);
  }
  for (const key of ["draftCooldown", "capacityOffer", "allowResearch", "pairedActivity", "workerKey"])
    assert.deepEqual(member[key], before.members[0][key]);
  assert.deepEqual(book.state.claims, before.claims);
  assert.deepEqual(book.state.paidDraftPauseClears, before.paidDraftPauseClears);
  assert.deepEqual(other, before.members[1]);
});

test("pace rejects cross-origin, other accounts, extra settings, stale state and missing or unavailable allowances", async t => {
  const { book, member, post, status } = fixture(t);
  const { accountId } = await status();
  const input = { accountId, action: "pause", limit: 3, resumeLimit: null };
  const before = structuredClone(book.state);
  for (const origin of ["", "null", "https://elsewhere.test"])
    assert.equal((await post(input, { origin })).status, 403);
  assert.equal((await post(input, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post(input, { cookie: "guild_session=Blair" })).status, 409);
  for (const change of [{ action: "start" }, { limit: undefined }, { resumeLimit: undefined }, { connection: "new" }])
    assert.equal((await post({ ...input, ...change })).status, 400);
  assert.equal((await post({ ...input, limit: 2 })).status, 409);
  assert.deepEqual(book.state, before);
  member.workLimit = 0;
  const resume = { accountId, action: "resume", limit: 0, resumeLimit: null };
  for (const resumeLimit of [null, 3, "continuous"])
    assert.equal((await post({ ...resume, resumeLimit })).status, 409);
  member.workLimitBeforePause = 3;
  member.onboardingPractice = { status: "open", expiresAt: now + 1000 };
  assert.equal((await post({ ...resume, resumeLimit: 3 })).status, 409);
  assert.equal(member.workLimit, 0);
});
