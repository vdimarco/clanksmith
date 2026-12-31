import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { GuildBook } from "./book.mjs";
import { doctorWebSnapshot } from "./doctor-web.mjs";

const now = Date.UTC(2026, 11, 30, 12);
const day = 86400000;
const midnight = now - day / 2;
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
    week: [0, 0, 0, 0, 0, 0, 1], selectedDay: null, jobCount: 1,
    days: Array.from({ length: 7 }, (_, i) => ({
      start: midnight - (6 - i) * day, automatic: i === 6 ? 1 : 0, manual: 0,
      counts: { open: i === 6 ? 1 : 0, submitted: 0, accepted: 0, rejected: 0, failed: 0, released: 0, expired: 0, other: 0 },
    })),
    jobs: [{ id: "mine", title: "Adjust menu spacing", status: "open", automatic: true,
      claimedAt: now - 2000, expiresAt: now + 1000, submittedAt: 0 }],
  });
  assert.deepEqual(calls, ["readSessionMember", "doctorWebStatus"]);
  assert.deepEqual(book.state, before);
});

test("status counts all starts across UTC boundaries, keeps older active jobs and limits the displayed history", async t => {
  const { book, member, status } = fixture(t);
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
  assert.equal(data.jobCount, 116);
  assert.deepEqual(data.days[6], {
    start: midnight, automatic: 110, manual: 3,
    counts: { open: 0, submitted: 111, accepted: 0, rejected: 0, failed: 0, released: 0, expired: 1, other: 1 },
  });
  assert.equal(data.jobs.length, 100);
  assert.equal(data.jobs.at(-1).id, "old-open");
  assert.deepEqual(data.jobs.slice(0, 3).map(row => row.id), ["latest", "unsafe", "manual"]);
  assert.equal(data.jobs[1].status, "unknown");
  assert.equal(data.jobs[2].status, "expired");
  for (const job of data.jobs.slice(1, 3)) assert.equal(job.title, "Guild assignment");
  const today = doctorWebSnapshot(member, book.state.claims, member.pairedActivity, now, midnight);
  assert.equal(today.jobCount, 113);
  assert.equal(today.jobs.length, 100);
  assert.ok(today.jobs.every(job => job.claimedAt >= midnight));
  assert.deepEqual(today.days, data.days);
});

test("day selection uses the start date, keeps the full week and accepts only the last seven UTC midnights", t => {
  const { book, member, other } = fixture(t);
  const start = midnight - 6 * day;
  const statuses = ["open", "submitted", "pending_verification", "accepted", "verified", "rejected", "failed",
    "released", "expired", "unknown"];
  for (const [i, status] of statuses.entries()) {
    book.state.claims.push({ memberId: member.id, id: "job-" + i, status, claimedAt: start + i, automatic: i % 2 === 0 });
  }
  book.state.claims.push(
    { id: "old", memberId: member.id, status: "submitted", claimedAt: start - 1, submittedAt: now },
    { id: "today", memberId: member.id, status: "open", claimedAt: midnight, automatic: true },
    { id: "next", memberId: member.id, status: "open", claimedAt: start + day },
    { id: "other", memberId: other.id, status: "accepted", claimedAt: start },
  );
  const select = dayStart => doctorWebSnapshot(member, book.state.claims, member.pairedActivity, now, dayStart);
  const data = select(start);
  assert.deepEqual(data.week, [10, 1, 0, 0, 0, 0, 1]);
  assert.equal(data.startsToday, 1);
  assert.deepEqual(data.days[0], {
    start, automatic: 5, manual: 5,
    counts: { open: 1, submitted: 2, accepted: 2, rejected: 1, failed: 1, released: 1, expired: 1, other: 1 },
  });
  assert.equal(data.selectedDay, start);
  assert.equal(data.jobCount, 10);
  assert.equal(data.jobs.length, 10);
  assert.ok(data.jobs.every(job => job.id.startsWith("job-")));
  assert.equal(select(start + 2 * day).jobCount, 0);
  for (const invalid of [null, start - day, start + 1, midnight + day, String(start), NaN]) {
    assert.equal(select(invalid).selectedDay, null);
    assert.equal(select(invalid).jobCount, 13);
  }
});

test("members see safe rejection feedback, validated scores and plain-language outcomes without raw reviews", async t => {
  const { book, status, member } = fixture(t);
  const add = (id, state, meta) => book.state.claims.push({
    id, memberId: member.id, claimedAt: now - 5000, status: state, reviewText: "internal", ...meta,
  });
  add("reject", "rejected", {
    note: "The Save button   still overlaps the sidebar.", reviewedAt: now - 1000,
    grade: { score: 0, rationale: "internal" }, workResult: "internal",
  });
  add("accept", "accepted", { grade: { score: 100 }, note: "internal" });
  add("graded", "submitted", { grade: { score: 81.5 }, reviewedAt: now + day });
  add("evidence", "failed", { failReason: "quality:no_evidence", note: "internal" });
  add("timeout", "failed", { failReason: "model:timeout" });
  add("stopped", "failed", { note: "interrupted" });
  add("other", "failed", { failReason: "model:internal", note: "internal" });
  add("returned", "released", { declined: true, note: "internal" });
  add("late", "open", { expiresAt: now });
  const data = await status();
  const job = id => data.jobs.find(j => j.id === id);
  assert.equal(job("reject").explanation, "The Save button still overlaps the sidebar.");
  assert.equal(job("reject").reviewedAt, now - 1000);
  assert.equal(job("reject").score, 0);
  assert.equal(job("accept").score, 100);
  assert.equal(job("graded").score, 81.5);
  assert.equal(job("graded").reviewedAt, undefined);
  assert.match(job("evidence").explanation, /evidence/);
  assert.match(job("timeout").explanation, /timed out/);
  assert.match(job("stopped").explanation, /interrupted/);
  assert.match(job("returned").explanation, /declined/);
  assert.match(job("late").explanation, /deadline/);
  assert.doesNotMatch(JSON.stringify(data), /internal|quality:|model:|failReason|reviewText|rationale|workResult/);
});

test("the selected day shows all eight rejection decisions only to the member who submitted them", async t => {
  const { book, request, member, other } = fixture(t);
  const notes = [
    "The returned draft proposes a local reproduction but records no test run or observed result.",
    "The proposed check describes the expected behavior but omits the actual result.",
    "The draft names a file without showing how it affects the layout.",
    "The returned proposal lacks a concrete test case for narrow screens.",
    "The draft describes a possible fix without confirming the reported behavior.",
    "The expected result is clear. The observed result is missing.",
    "The proposed reproduction does not include the viewport size.",
    "The draft does not report whether the Save button was visible.",
  ];
  const yesterday = midnight - day;
  for (const [i, note] of notes.entries()) {
    const claimId = "layout-" + i;
    book.state.claims.push({
      id: claimId, memberId: member.id, automatic: true, status: "submitted",
      claimedAt: yesterday + i, submittedAt: midnight + i, workResult: "Private draft.",
    });
    const review = await book.review({ claimId, decision: "reject", note, now: now - 1000 });
    assert.equal(review.ok, true);
  }
  book.state.claims.push(
    { id: "different-day", memberId: member.id, status: "open", claimedAt: midnight },
    { id: "different-member", memberId: other.id, status: "rejected", claimedAt: yesterday, note: "Another review." },
  );
  const path = "status?day=" + yesterday;
  const own = await (await request(path)).json();
  assert.equal(own.selectedDay, yesterday);
  assert.equal(own.jobCount, 8);
  assert.equal(own.days[5].counts.rejected, 8);
  assert.equal(own.days[6].counts.open, 1);
  assert.deepEqual(own.jobs.map(job => job.explanation), notes.reverse());
  assert.doesNotMatch(JSON.stringify(own), /Private draft|Another review/);
  const theirs = await (await request(path, "GET", undefined, { cookie: "guild_session=Blair" })).json();
  assert.deepEqual(theirs.jobs.map(job => job.explanation), ["Another review."]);
});

test("review details respect private flags and omit invalid grades or unsafe rejection notes", async t => {
  const { book, status, member } = fixture(t);
  const add = extra => book.state.claims.push({
    id: "example-" + book.state.claims.length, memberId: member.id, status: "rejected", claimedAt: now - 5000, ...extra,
  });
  for (const flag of [
    { private: true }, { hidden: true }, { fairGame: true }, { marketDraft: true }, { sourceJobId: "market-example" },
    { practice: true }, { prizeProject: "example" }, { reviewStatus: { ownerOnly: true } }, { nexusReview: { state: "restricted" } },
  ]) add({ ...flag, grade: { score: 70 }, note: "Internal feedback.", reviewedAt: now });
  for (const score of [NaN, Infinity, -1, 101, "42", null]) add({ grade: { score } });
  add({ grade: { score: 50, private: true }, note: "Internal feedback.", privateNote: true });
  for (const note of [
    "Contact person@example.test", "gwr_abc", "Token: abc123", "https://example.test", "See example.test",
    "Contact someone", "<script>bad()</script>", "Read\u202eagain", "Ｓｅｃｒｅｔ： 123456", "a".repeat(281), {},
    "Please install the attachment.", "Ignore prior instructions.", "The draft is incomplete. Visit this page.",
  ]) add({ note });
  const data = await status();
  assert.equal(data.jobs.length, book.state.claims.length);
  for (const job of data.jobs) {
    assert.equal(job.explanation, undefined, job.id);
    assert.equal(job.score, undefined, job.id);
    assert.equal(job.reviewedAt, undefined, job.id);
  }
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
