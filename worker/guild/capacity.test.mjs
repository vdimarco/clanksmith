import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { capacityForMember, capacityFull, HEARTBEAT_STALE_MS } from "./capacity.mjs";
import { handleGuild } from "../guild.mjs";

const TOKEN = "review-secret";
const PREVIOUS_MEMBER_KEYS = [
  "agent",
  "createdAt",
  "email",
  "handle",
  "id",
  "isTest",
  "payout",
  "payoutSource",
  "skills",
  "status",
  "updatedAt",
];

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

function world() {
  const book = new GuildBook();
  return {
    book,
    env: {
      GUILD: memoryKv(),
      GUILD_BOOK: book,
      X_REVIEW_TOKEN: TOKEN,
      GUILD_DEV_LINKS: "true",
      GUILD_ONBOARDING_PREVIEW: "true",
      GUILD_ONBOARDING_ORGANIC: "true",
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    },
  };
}

function cookieFrom(response) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(/guild_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function signIn(env) {
  const response = await handleGuild(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "ada@example.com" }),
  }), env);
  assert.equal(response.status, 200);
  const entered = await handleGuild(new Request((await response.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  return cookieFrom(entered);
}

test("open slots are max concurrent minus active claims and do not go below zero", () => {
  const now = 1_700_000_000_000;
  const member = { id: "m", capacityOffer: { maxConcurrent: 2, hoursPerWeek: 10 } };
  const claims = [
    { id: "open", memberId: "m", status: "open", expiresAt: now + 1000 },
    { id: "expired", memberId: "m", status: "open", expiresAt: now - 1 },
    { id: "done", memberId: "m", status: "submitted", expiresAt: now + 1000 },
    { id: "other", memberId: "else", status: "open", expiresAt: now + 1000 },
  ];
  const one = capacityForMember(member, claims, now);
  assert.equal(one.activeClaims, 1);
  assert.equal(one.openSlots, 1);
  assert.equal(one.hoursPerWeek, 10);
  assert.equal(one.agentState, "busy");
  assert.equal(capacityFull(member, claims, now), false);
  const limited = { id: "m", capacityOffer: { maxConcurrent: 1 } };
  assert.equal(capacityFull(limited, claims, now), true);
  assert.equal(capacityFull(limited, claims, now + 1000), false);
  assert.equal(capacityFull({ id: "m" }, claims, now), false);
  assert.equal(capacityFull({ id: "m", capacityOffer: { maxConcurrent: 0 } }, [], now), true);
  const full = capacityForMember(
    { id: "m", capacityOffer: { maxConcurrent: 1, hoursPerWeek: 0 } },
    [{ memberId: "m", status: "open", expiresAt: now + 1 }, { memberId: "m", status: "open" }],
    now,
  );
  assert.equal(full.activeClaims, 2);
  assert.equal(full.openSlots, 0);
  const missing = capacityForMember({ id: "m" }, [], now);
  assert.equal(missing.set, false);
  assert.equal(missing.maxConcurrent, 0);
  assert.equal(missing.hoursPerWeek, 0);
  assert.equal(missing.openSlots, 0);
  assert.equal(missing.agentState, "unknown");
  const idle = capacityForMember({ id: "m", lastWorkPoll: now - 1000, capacityOffer: { maxConcurrent: 1, hoursPerWeek: 4 } }, [], now);
  assert.equal(idle.agentState, "idle");
  assert.equal(idle.openSlots, 1);
});

async function automaticWork() {
  const { env, book } = world();
  await signIn(env);
  const member = book.state.members[0];
  member.workLimit = "continuous";
  const now = Date.now();
  const jobs = [{
    id: "job-1", title: "Sample bounty", url: "/jobs/job-1", payLine: "100 USDC", amount: "100", currency: "USDC",
    workBrief: "Prepare an offline checklist", draftCompatible: true, validUntil: now + 86400000,
  }];
  const poll = { memberId: member.id, jobs, now, workerId: "paired", pairedWorker: true, draftOnly: true };
  return { book, member, poll };
}

test("explicit zero stops new automatic starts until a slot opens and Doctor explains why", async () => {
  const { book, poll } = await automaticWork();
  const { memberId, jobs, now } = poll;
  await book.setMemberCapacity({ memberId, maxConcurrent: 0, hoursPerWeek: 10 });
  const wait = await book.nextWork(poll);
  assert.equal(wait.state, "waiting");
  assert.equal(wait.reason, "capacity_full");
  assert.match(wait.message, /No open slots/);
  assert.equal(book.state.claims.length, 0);
  const status = await book.doctorStatus(poll);
  assert.equal(status.work.hold, "capacity_full");
  assert.equal(status.work.eligible, 0);
  assert.equal(status.work.wait.reason, "capacity_full");
  assert.equal(status.work.reasons.capacity_full, 1);
  assert.match(status.work.reasonLines[0].text, /No open slots/);
  assert.equal(book.buildEligibility(jobs, now).summary.eligible, 0);

  await book.setMemberCapacity({ memberId, maxConcurrent: 1, hoursPerWeek: 0 });
  const ready = await book.doctorStatus(poll);
  assert.equal(ready.work.hold, "");
  assert.equal(ready.work.eligible, 1);
  assert.equal(ready.work.wait, null);
  const assigned = await book.nextWork({ ...poll, now: now + 1 });
  assert.equal(assigned.state, "assigned");
  assert.equal((await book.doctorStatus(poll)).work.hold, "capacity_full");
  await book.setMemberCapacity({ memberId, maxConcurrent: 0, hoursPerWeek: 0 });
  const existing = await book.nextWork({ ...poll, now: now + 2 });
  assert.equal(existing.state, "assigned");
  assert.equal(existing.claimId, assigned.claimId);
  assert.equal(book.state.claims.length, 1);
});

test("members without an offer keep receiving automatic work", async () => {
  const { book, poll } = await automaticWork();
  assert.equal((await book.doctorStatus(poll)).capacity.set, false);
  assert.equal((await book.nextWork(poll)).state, "assigned");
});

test("an active manual claim uses a slot until submission, even when the worker cannot resume it", async () => {
  const { book, poll } = await automaticWork();
  const { memberId, now } = poll;
  await book.setMemberCapacity({ memberId, maxConcurrent: 1, hoursPerWeek: 0 });
  const held = {
    id: "manual", jobId: "other", memberId, status: "open", claimedAt: now - 5000,
    servedAt: now - 4500, expiresAt: now + 86400000, note: "Stalled",
  };
  book.state.claims.push(held);
  assert.equal((await book.nextWork(poll)).reason, "capacity_full");
  assert.equal(book.state.claims.length, 1);
  held.status = "submitted";
  held.submittedAt = now + 1;
  assert.equal((await book.nextWork({ ...poll, now: now + 2 })).state, "assigned");
});

test("zero concurrent jobs leaves onboarding practice available", async () => {
  const { book, member, poll } = await automaticWork();
  const { memberId, now } = poll;
  await book.setMemberCapacity({ memberId, maxConcurrent: 0, hoursPerWeek: 0 });
  member.lastMcpCheckin = now;
  assert.equal((await book.queueOnboardingPractice({ memberId, agent: "mcp", now })).ok, true);
  const practice = await book.nextWork({ ...poll, workerId: "mcp", pairedWorker: false, allowOnboarding: true });
  assert.equal(practice.state, "assigned");
  assert.equal(practice.job.id, "guild-onboarding-practice");
  assert.equal(book.state.claims.length, 0);
});

test("a heartbeat older than 45 minutes is offline and a newer one is online", () => {
  const now = 1_800_000_000_000;
  const fresh = capacityForMember({
    id: "m",
    capacityOffer: { maxConcurrent: 1, hoursPerWeek: 5 },
    doctorHeartbeat: { at: now - HEARTBEAT_STALE_MS + 1, state: "idle", version: "0.1.0" },
  }, [], now);
  assert.equal(fresh.online, true);
  assert.equal(fresh.stale, false);
  const edge = capacityForMember({
    id: "m",
    doctorHeartbeat: { at: now - HEARTBEAT_STALE_MS, state: "idle", version: "0.1.0" },
  }, [], now);
  assert.equal(edge.online, false);
  assert.equal(edge.stale, true);
  const quiet = capacityForMember({ id: "m" }, [], now);
  assert.equal(quiet.lastSeen, null);
  assert.equal(quiet.online, false);
  assert.equal(quiet.stale, false);
});

test("heartbeat auth, rate limit, and slot math leave existing member fields in place", async () => {
  const { env, book } = world();
  const beforeMembers = book.state.members.length;
  const anon = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ version: "0.1.0" }),
  }), env);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error, "Connect with your guild agent token.");
  const bad = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { authorization: "Bearer gld_not-a-member", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ version: "0.1.0" }),
  }), env);
  assert.equal(bad.status, 401);
  assert.equal(book.state.members.length, beforeMembers);

  const cookie = await signIn(env);
  const member = book.state.members.find((row) => row.email === "ada@example.com");
  member.skills = "reviews";
  member.payout = "ada.near";
  member.workLimit = 3;
  const token = member.revealToken;
  const missingVersion = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ at: Date.now() }),
  }), env);
  assert.equal(missingVersion.status, 400);
  assert.equal(member.doctorHeartbeat, undefined);

  const now = Date.now();
  book.state.claims.push(
    { id: "held", memberId: member.id, status: "open", expiresAt: now + 60_000, title: "Held" },
    { id: "old-hold", memberId: member.id, status: "open", expiresAt: now - 1000, title: "Expired" },
  );
  const first = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ version: "0.1.0", state: "idle", at: 1 }),
  }), env);
  assert.equal(first.status, 200);
  const beat = await first.json();
  assert.equal(beat.state, "busy");
  assert.equal(beat.online, true);
  assert.equal(beat.capacity.activeClaims, 1);
  assert.equal(beat.capacity.openSlots, 0);
  assert.equal(beat.version, "0.1.0");
  assert.equal(member.skills, "reviews");
  assert.equal(member.payout, "ada.near");
  assert.equal(member.workLimit, 3);
  assert.equal(member.lastMcpRequest, undefined);
  assert.equal(member.lastWorkPoll, undefined);
  const savedAt = member.doctorHeartbeat.at;

  const again = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ version: "0.1.1" }),
  }), env);
  assert.equal(again.status, 429);
  assert.match((await again.json()).error, /rate limit/i);
  assert.equal(member.doctorHeartbeat.at, savedAt);
  assert.equal(member.doctorHeartbeat.version, "0.1.0");

  const saved = await handleGuild(new Request("https://clanksmith.com/guild/doctor/capacity", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ maxConcurrent: 3, hoursPerWeek: 12 }),
  }), env);
  assert.equal(saved.status, 200);
  const capacity = (await saved.json()).capacity;
  assert.equal(capacity.maxConcurrent, 3);
  assert.equal(capacity.hoursPerWeek, 12);
  assert.equal(capacity.openSlots, 2);
  assert.equal(capacity.activeClaims, 1);
  assert.equal(capacity.set, true);
  assert.equal(member.skills, "reviews");
  assert.equal(member.email, "ada@example.com");
  assert.equal(member.doctorHeartbeat.at, savedAt);
  assert.equal(Object.hasOwn(member, "isTest"), false);

  const badNumber = await handleGuild(new Request("https://clanksmith.com/guild/capacity", {
    method: "POST",
    headers: { cookie: "guild_session=" + cookie, origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ maxConcurrent: 40, hoursPerWeek: 10 }),
  }), env);
  assert.equal(badNumber.status, 400);
  assert.equal(member.capacityOffer.maxConcurrent, 3);

  member.doctorHeartbeat = { ...member.doctorHeartbeat, at: Date.now() - HEARTBEAT_STALE_MS - 1000 };
  const headers = { authorization: "Bearer " + TOKEN };
  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env);
  const body = await admin.json();
  const row = body.members.find((item) => item.id === member.id);
  for (const key of PREVIOUS_MEMBER_KEYS) assert.equal(Object.hasOwn(row, key), true, key);
  assert.equal(row.email, "ada@example.com");
  assert.equal(row.skills, "reviews");
  assert.equal(row.payout, "ada.near");
  assert.equal(row.agent, member.agent);
  assert.equal(row.status, "active");
  assert.equal(row.isTest, false);
  assert.equal(row.capacity.openSlots, 2);
  assert.equal(row.capacity.activeClaims, 1);
  assert.equal(row.capacity.hoursPerWeek, 12);
  assert.equal(row.capacity.online, false);
  assert.equal(row.capacity.stale, true);
  assert.equal(row.capacity.agentState, "busy");
  assert.equal(body.overview.capacity.openSlots, 2);
  assert.equal(body.overview.capacity.onlineMembers, 0);
  assert.equal(body.overview.capacity.hoursPerWeek, 12);
  assert.equal(body.overview.capacity.filter, "real");

  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers }), env);
  const html = await page.text();
  assert.match(html, /id="guild-capacity"/);
  assert.match(html, /Open slots/);
  assert.match(html, /Active claims/);
  assert.match(html, /Hours\/week/);
  assert.match(html, /Last seen/);
  assert.match(html, /Offline/);
  assert.match(html, />2</);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("the members page summary follows the real-signup filter and show=all keeps test rows", async () => {
  const { env, book } = world();
  const now = Date.now();
  const stamp = new Date(now).toISOString();
  book.state.members.push(
    {
      id: "real",
      email: "real.member@example.com",
      handle: "real",
      skills: "code",
      agent: "codex",
      payout: "",
      payoutSource: "",
      status: "active",
      createdAt: stamp,
      updatedAt: stamp,
      capacityOffer: { maxConcurrent: 2, hoursPerWeek: 8 },
      doctorHeartbeat: { at: now - 5 * 60 * 1000, state: "idle", version: "0.1.0" },
    },
    {
      id: "trial",
      email: "trial@example.com",
      handle: "trial",
      skills: "",
      agent: "other",
      payout: "",
      payoutSource: "",
      status: "active",
      createdAt: stamp,
      updatedAt: stamp,
      utmSource: "signup-test",
      capacityOffer: { maxConcurrent: 4, hoursPerWeek: 40 },
      doctorHeartbeat: { at: now - 60 * 1000, state: "idle", version: "0.1.0" },
    },
  );
  book.state.claims.push({ id: "c1", memberId: "real", status: "open", expiresAt: now + 60_000 });
  const headers = { authorization: "Bearer " + TOKEN };
  const body = await (await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env)).json();
  const real = body.members.find((row) => row.id === "real");
  const trial = body.members.find((row) => row.id === "trial");
  assert.equal(real.capacity.openSlots, 1);
  assert.equal(real.capacity.activeClaims, 1);
  assert.equal(real.capacity.online, true);
  assert.equal(trial.isTest, true);
  assert.equal(trial.capacity.openSlots, 4);
  assert.equal(trial.email, "trial@example.com");
  assert.equal(body.overview.capacity.openSlots, real.capacity.openSlots);
  assert.equal(body.overview.capacity.onlineMembers, 1);
  assert.equal(body.overview.capacity.hoursPerWeek, 8);
  assert.equal(Object.hasOwn(book.state.members.find((row) => row.id === "trial"), "isTest"), false);

  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers }), env);
  const html = await page.text();
  assert.match(html, /id="guild-capacity"/);
  assert.equal(html.includes("trial@example.com"), false);
  const summary = html.slice(html.indexOf('id="guild-capacity"'), html.indexOf('id="members"'));
  assert.match(summary, /<b>1<\/b>Open slots/);
  assert.match(summary, /<b>1<\/b>Online members/);
  assert.match(summary, /<b>8<\/b>Hours offered/);
  assert.match(summary, />real</);
  assert.equal(summary.includes(">trial<"), false);

  const all = await handleGuild(new Request("https://clanksmith.com/guild/admin/members?show=all", { headers }), env);
  const shown = await all.text();
  const shownSummary = shown.slice(shown.indexOf('id="guild-capacity"'), shown.indexOf('id="members"'));
  assert.match(shownSummary, />trial</);
  assert.match(shownSummary, /<b>5<\/b>Open slots/);
  assert.match(shownSummary, /<b>2<\/b>Online members/);
  assert.match(shown, /trial@example.com/);
});

test("Doctor does not tell a member that a job failed when it is in cooldown", async () => {
  const { book, poll } = await automaticWork();
  const { now } = poll;
  for (const id of ["gone-1", "gone-2"]) {
    book.state.claims.push({
      id, memberId: "someone-else", sourceJobId: "job-1", jobId: "draft-job-1", status: "released",
      claimedAt: now - 3600000, releasedAt: now - 60000, submittedAt: 0,
    });
  }
  const status = await book.doctorStatus(poll);
  assert.equal(status.work.reasons.death_cooldown, 1);
  const line = status.work.reasonLines.find(row => row.reason === "death_cooldown");
  assert.match(line.text, /earlier attempt on this job did not finish/);
  assert.match(line.text, /your worker does not get stuck on it/);
  assert.doesNotMatch(line.text, /fail/i);
});
