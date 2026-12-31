import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { GuildBook, PAID_DRAFT_PAUSE_MS } from "./book.mjs";

const now = Date.UTC(2026, 11, 30, 12);
const workerId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const bootId = "33333333-3333-4333-8333-333333333333";
const nextBoot = "44444444-4444-4444-8444-444444444444";
const sessionHash = "session-one";
const workerKey = "a".repeat(64);

function fixture(reason = "no_eligible_work") {
  const book = new GuildBook();
  const memberId = "one";
  const at = now - 1000;
  const poll = { at, state: "waiting", reason, sourceDrafts: "automatic", railway: false };
  const member = {
    id: memberId, workerKey, workLimit: 4, status: "active", lastPairedWorkerId: workerId,
    pairedActivity: poll, lastWait: { reason }, lastWorkPoll: at, lastPairedWorkPoll: at,
  };
  book.state.members.push(member, { id: "two", status: "active" });
  book.state.sessions.push(
    { memberId, tokenHash: sessionHash, expiresAt: now + 86400000 },
    { memberId: "two", tokenHash: "session-two", expiresAt: now + 86400000 },
  );
  if (reason === "draft_cooldown") {
    poll.cooldownUntil = now + 3600000;
    member.draftCooldown = { [workerId]: { until: poll.cooldownUntil }, [otherId]: { until: now + 10000 } };
  }
  if (reason === "paid_draft_pause") {
    for (let i = 0; i < 3; i++) {
      book.state.claims.push({
        id: "old-" + i, jobId: "draft-old-" + i, sourceJobId: "old-" + i,
        memberId, workerId, automatic: true, status: "failed", claimedAt: now - 5000,
        failedAt: now - 4000 + i, note: "quality_failed", failReason: "quality:no_evidence",
      });
    }
    poll.cooldownUntil = now - 3998 + PAID_DRAFT_PAUSE_MS;
  }
  const status = extra => book.doctorWebStatus({ memberId, now, ...extra });
  const idle = extra => book.doctorIdleCheck({ memberId, workerKey, workerId, bootId, now, ...extra });
  const control = (action, version, extra) => book.doctorControl({ memberId, sessionHash, action, version, now, ...extra });
  return { book, member, poll, status, idle, control };
}

test("the same idle process receives one restart, confirmed only after a new boot", async () => {
  const { book, member, poll, status, idle, control } = fixture();
  assert.equal((await status()).controls.canRestart, false);
  assert.equal((await idle()).restart, false);
  const { controls } = await status();
  assert.equal(controls.canRestart, true);
  assert.doesNotMatch(JSON.stringify(controls), new RegExp([workerId, workerKey, bootId].join("|")));
  assert.deepEqual(await Promise.all([control("restart", controls.version), control("restart", controls.version)]), [true, false]);
  assert.equal((await status()).controls.status, "queued");
  const response = await idle({ now: now + 1000 });
  assert.equal(response.restart, true);
  assert.equal(response.boot_id, bootId);
  assert.ok(response.expiresAt > now);
  assert.equal((await idle({ now: now + 2000 })).restart, false);
  assert.equal((await status({ now: now + 2000 })).controls.status, "restarting");
  assert.equal((await idle({ now: now + 3000, bootId: nextBoot })).restart, false);
  const done = await status({ now: now + 3000 });
  assert.equal(done.controls.status, "restarted");
  assert.equal(done.controls.canRestart, false);
  assert.equal(done.controls.confirmedAt, now + 3000);
  assert.equal(member.lastWorkPoll, poll.at);
  assert.equal(book.state.claims.length, 0);
});

test("restart rejects stale state, wrong credentials, expired sessions and a different worker", async () => {
  const { book, member, idle, control, status } = fixture();
  for (const extra of [{ memberId: "two" }, { workerId: otherId }, { workerKey: "wrong" }, { bootId: "invalid" }]) {
    assert.equal(await idle(extra), null);
  }
  assert.equal(member.doctorIdle, undefined);
  await idle();
  const { version } = (await status()).controls;
  assert.equal(await control("other", version), false);
  assert.equal(await control("restart", version, { sessionHash: "session-two" }), false);
  assert.equal(await control("restart", version, { now: now + 120000 }), false);
  member.workLimit = 2;
  assert.equal(await control("restart", version), false);
  member.workLimit = 4;
  book.state.sessions[0].expiresAt = now;
  assert.equal(await control("restart", version), false);
  assert.equal(member.doctorIdle.request, undefined);
});

test("an expired restart or new process cannot consume the old request", async () => {
  for (const extra of [{ now: now + 120000 }, { bootId: nextBoot, now: now + 1000 }]) {
    const { status, idle, control } = fixture();
    await idle();
    assert.equal(await control("restart", (await status()).controls.version), true);
    assert.equal((await idle(extra)).restart, false);
    assert.equal((await status({ now: extra.now })).controls.status, "expired");
    assert.equal((await idle({ now: extra.now + 1 })).restart, false);
  }
});

test("work arriving before confirmation or before delivery blocks the restart", async () => {
  const { book, member, poll, idle, status, control } = fixture();
  await idle();
  const { version } = (await status()).controls;
  const job = { id: "open", memberId: member.id, status: "open", automatic: true, expiresAt: now + 60000 };
  book.state.claims.push(job);
  assert.equal(await control("restart", version), false);
  book.state.claims.length = 0;
  poll.state = "assigned";
  assert.equal((await status()).controls.canRestart, false);
  poll.state = "waiting";
  assert.equal(await control("restart", version), true);
  book.state.claims.push(job);
  assert.equal((await idle()).restart, false);
  book.state.claims.length = 0;
  assert.equal((await idle()).restart, false);
});

test("paired worker changes, Railway and replacement pairing discard pending local requests", async () => {
  for (const change of [{ workerId: otherId }, { railwayWorker: true }, { replace: true }]) {
    const { book, member, status, idle, control } = fixture();
    await idle();
    const { version } = (await status()).controls;
    assert.equal(await control("restart", version), true);
    if (change.replace) {
      assert.equal((await book.setWorkLimit({
        memberId: member.id, limit: 0, connection: "gwc_" + "b".repeat(64), replace: true,
      })).ok, true);
    } else {
      await book.nextWork({ memberId: member.id, jobs: [], workerId, now: now + 1, pairedWorker: true, draftOnly: true, ...change });
    }
    assert.equal(member.doctorIdle, undefined);
    assert.equal(await idle({ now: now + 2 }), null);
    assert.equal(await control("restart", version, { now: now + 2 }), false);
    if (change.railwayWorker || change.replace) assert.equal((await status({ now: now + 2 })).controls, undefined);
  }
});

for (const reason of ["draft_cooldown", "paid_draft_pause"]) {
  test("clearing " + reason + " requires an admin and preserves history, other holds and poll times", async () => {
    const { book, member, poll, status, control } = fixture(reason);
    const admin = { admin: true };
    const { controls, cooldownUntil } = await status(admin);
    assert.equal(controls.canClear, true);
    assert.equal((await status()).controls.canClear, false);
    const before = structuredClone(book.state);
    assert.equal(await control("clear", controls.version), false);
    assert.equal(await control("clear", controls.version, { admin: "true" }), false);
    assert.equal(await control("clear", controls.version, { ...admin, sessionHash: "session-two" }), false);
    assert.equal(await control("clear", controls.version, { ...admin, now: cooldownUntil }), false);
    assert.equal(await control("clear", "wrong", admin), false);
    assert.deepEqual(book.state, before);
    assert.equal(await control("clear", controls.version, admin), true);
    assert.equal(await control("clear", controls.version, admin), false);
    const after = await status(admin);
    assert.equal(after.reason, "");
    assert.equal(after.cooldownUntil, 0);
    assert.equal(after.controls.canClear, false);
    assert.equal(after.sourceMode, "automatic");
    assert.equal(member.lastWait, undefined);
    assert.equal(member.lastPairedWorkPoll, now - 1000);
    assert.equal(member.lastWorkPoll, now - 1000);
    assert.equal(poll.at, now - 1000);
    assert.equal(poll.state, "waiting");
    assert.equal(member.workLimit, 4);
    if (reason === "draft_cooldown") {
      assert.deepEqual(member.draftCooldown, { [otherId]: { until: now + 10000 } });
      assert.deepEqual(book.state.paidDraftPauseClears, {});
    } else {
      assert.deepEqual(book.state.paidDraftPauseClears, { [workerId]: now });
    }
    assert.deepEqual(book.state.claims, before.claims);
    assert.deepEqual(book.state.serving, before.serving);
  });
}

test("a changed cooldown or conflicting failure history invalidates a clear even before the next poll", async () => {
  for (const scenario of ["draft", "changed", "shared", "cleared"]) {
    const { book, member, status, control } = fixture(scenario === "draft" ? "draft_cooldown" : "paid_draft_pause");
    const admin = { admin: true };
    const { controls } = await status(admin);
    if (scenario === "draft") member.draftCooldown[workerId].until++;
    if (scenario === "changed") book.state.claims.at(-1).failedAt++;
    if (scenario === "shared") book.state.claims[0].memberId = "two";
    if (scenario === "cleared") book.state.paidDraftPauseClears[workerId] = now - 1;
    const before = structuredClone(book.state);
    assert.equal(await control("clear", controls.version, admin), false, scenario);
    assert.deepEqual(book.state, before);
  }
});

test("clearing a paired cooldown preserves a subsequent interactive wait", async () => {
  const { member, status, control } = fixture("draft_cooldown");
  member.lastWorkPoll = now;
  member.lastWait = { reason: "draft_cooldown", message: "Other worker" };
  const { controls } = await status({ admin: true });
  assert.equal(await control("clear", controls.version, { admin: true }), true);
  assert.deepEqual(member.lastWait, { reason: "draft_cooldown", message: "Other worker" });
  assert.equal((await status()).reason, "");
});

function httpFixture(t, reason) {
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected network request"));
  const { book, member } = fixture(reason);
  const hash = text => createHash("sha256").update(text).digest("hex");
  const token = "gwr_" + "d".repeat(64);
  book.state.sessions[0].tokenHash = hash("synthetic-session");
  member.workerKey = hash(token);
  const origin = "https://example.test";
  const browser = { cookie: "guild_session=synthetic-session" };
  const worker = { authorization: "Bearer " + token };
  const env = { GUILD_BOOK: book, X_REVIEW_TOKEN: "synthetic-admin" };
  const request = (path, headers, input) => handleGuild(new Request(origin + "/guild/" + path, {
    method: input ? "POST" : "GET", headers: { origin, "content-type": "application/json", ...headers },
    body: JSON.stringify(input),
  }), env);
  return { member, browser, worker, request };
}

test("only a signed-in member can request a restart and only their paired worker can receive it", async t => {
  const { member, browser, worker, request } = httpFixture(t, "draft_cooldown");
  const idle = { worker_id: workerId, boot_id: bootId };
  const check = (body = idle) => request("work/doctor-idle", worker, body);
  assert.equal((await request("work/doctor-idle", browser, idle)).status, 401);
  assert.equal((await check({ ...idle, worker_id: otherId })).status, 409);
  assert.deepEqual(await (await check()).json(), { ok: true, restart: false });
  const { accountId, controls } = await (await request("app/status", browser)).json();
  const action = { accountId, action: "restart", version: controls.version };
  const command = (change, headers) => request("app/control", { ...browser, ...headers }, { ...action, ...change });
  assert.equal((await request("app/control", worker, action)).status, 401);
  assert.equal((await command({}, { origin: "https://elsewhere.test" })).status, 403);
  assert.equal((await command({ accountId: "other" })).status, 409);
  assert.equal((await command({ workerId: otherId })).status, 400);
  assert.equal((await command({ action: "clear" })).status, 403);
  assert.deepEqual(await (await command()).json(), { ok: true });
  assert.equal((await command()).status, 409);
  assert.equal((await (await check()).json()).restart, true);
  assert.equal((await (await check()).json()).restart, false);
  assert.equal(member.draftCooldown[workerId].until, now + 3600000);
});

test("the clear route requires both the member session and a verified admin cookie", async t => {
  const { browser, request } = httpFixture(t, "paid_draft_pause");
  const login = await request("admin/login", {}, { token: "synthetic-admin" });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const authorized = { cookie: browser.cookie + "; " + cookie };
  const status = async headers => (await request("app/status", headers)).json();
  assert.equal((await status(browser)).controls.canClear, false);
  const { accountId, controls } = await status(authorized);
  assert.equal(controls.canClear, true);
  const clear = headers => request("app/control", headers, { action: "clear", version: controls.version, accountId });
  assert.equal((await clear({ cookie })).status, 401);
  assert.equal((await clear(browser)).status, 403);
  assert.equal((await clear({ cookie: browser.cookie + "; guild_admin=invalid" })).status, 403);
  assert.equal((await clear({ ...browser, authorization: "Bearer synthetic-admin" })).status, 403);
  assert.equal((await clear({ ...authorized, origin: "https://elsewhere.test" })).status, 403);
  assert.deepEqual(await (await clear(authorized)).json(), { ok: true });
  assert.equal((await clear(authorized)).status, 409);
  const after = await status(authorized);
  assert.equal(after.controls.canClear, false);
  assert.equal(after.reason, "");
  assert.equal(after.cooldownUntil, 0);
});

function queuedRetry(reason) {
  const context = fixture(reason);
  const { book, poll, member } = context;
  poll.retryRejected = true;
  const rejected = { id: "previous", memberId: member.id, workerId, automatic: true, status: "rejected" };
  book.state.claims.push(rejected);
  const queued = { claimId: rejected.id, at: now, expiresAt: now + 3600000 };
  member.doctorRetries = { workerId, requests: [queued] };
  return { ...context, rejected, queued };
}

test("a live early retry signals the current idle boot once without reserving work", async () => {
  const { book, idle, member, poll, queued } = queuedRetry();
  const original = structuredClone(book.state.claims);
  assert.deepEqual(await idle(), { ok: true, restart: false });
  const signal = await idle({ now: now + 10 });
  assert.deepEqual(signal, { ok: true, wake: true, boot_id: bootId, expiresAt: now + 30010 });
  assert.deepEqual(await idle({ now: now + 1000 }), { ok: true, restart: false });
  assert.deepEqual(await idle({ now: now + 30000 }), { ok: true, restart: false });
  assert.deepEqual(member.doctorRetries.requests, [queued]);
  assert.equal(member.lastPairedWorkPoll, poll.at);
  assert.deepEqual(book.state.claims, original);
  assert.equal(member.doctorIdle.request, undefined);
});

test("a retry wake is unavailable on a hold, a different boot, a stale request, or any busy worker", async () => {
  for (const change of [
    ({ poll }) => { poll.state = "busy"; },
    ({ poll }) => { poll.state = "daily_limit"; },
    ({ poll }) => { poll.reason = "capacity_full"; },
    ({ poll }) => { poll.sourceDrafts = "selected"; },
    ({ poll }) => { poll.retryRejected = false; },
    ({ member }) => { member.workLimit = 0; },
    ({ member }) => { member.doctorRetries.workerId = otherId; },
    ({ member }) => { member.capacityOffer = { maxConcurrent: 0 }; },
    ({ member }) => { member.draftCooldown = { [workerId]: { until: now + 60000 } }; },
    ({ rejected }) => { rejected.workerId = otherId; },
    ({ rejected }) => { rejected.status = "accepted"; },
    ({ rejected }) => { rejected.memberId = "two"; },
    ({ queued }) => { queued.at = now - 10000; },
    ({ queued }) => { queued.at = now + 30000; },
    ({ queued }) => { queued.expiresAt = now; },
    ({ book, member }) => { book.state.claims.push({ id: "busy", memberId: member.id, automatic: true, status: "open" }); },
  ]) {
    const ctx = queuedRetry();
    await ctx.idle();
    change(ctx);
    assert.deepEqual(await ctx.idle({ now: now + 1 }), { ok: true, restart: false });
    assert.equal(ctx.member.doctorIdle.wokeThrough, undefined);
  }
  for (const reason of ["draft_cooldown", "paid_draft_pause"]) {
    const ctx = queuedRetry(reason);
    await ctx.idle();
    assert.deepEqual(await ctx.idle({ now: now + 10 }), { ok: true, restart: false });
  }
  const ctx = queuedRetry();
  await ctx.idle();
  assert.deepEqual(await ctx.idle({ bootId: nextBoot, now: now + 1 }), { ok: true, restart: false });
});

test("explicit restart keeps precedence over pending retries and delivery never outlives the retry", async () => {
  const { idle, status, control } = queuedRetry();
  await idle();
  assert.equal(await control("restart", (await status()).controls.version), true);
  assert.equal((await idle({ now: now + 1 })).restart, true);
  assert.deepEqual(await idle({ now: now + 2 }), { ok: true, restart: false });
  const ctx = queuedRetry();
  ctx.queued.expiresAt = now + 500;
  await ctx.idle();
  assert.equal((await ctx.idle({ now: now + 1 })).expiresAt, now + 500);
});
