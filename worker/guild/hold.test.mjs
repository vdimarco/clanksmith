import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";

const MINUTE = 60 * 1000;

async function member(book, fields = {}) {
  const joined = await book.upsertJoin({
    email: fields.email || "ada@example.com",
    handle: fields.handle || "ada",
    skills: "code",
    agent: "other",
    payout: "ada.near",
    now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "h-" + joined.member.id, expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "h-" + joined.member.id,
    sessionHash: "s-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "a-" + joined.member.id,
    agentToken: "gld_secret",
    now: 2,
  });
  return book.member(entered.member.id);
}

const JOB = {
  id: "lead-cosmos",
  title: "Cosmos bug bounty (Immunefi)",
  workBrief: "Review the Cosmos scope on a local checkout.",
  validUntil: 10_000_000_000,
};

test("a fresh holder stays busy and a stale holder is taken over", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  await desk.setWorkLimit({ memberId: person.id, limit: "continuous", now: 1_000_000 });
  const now = 2_000_000;
  const first = await desk.nextWork({ memberId: person.id, workerId: "old-session", now, jobs: [JOB] });
  assert.equal(first.state, "assigned");
  assert.match(desk.state.claims.find((row) => row.id === first.claimId).title, /Proposal draft: Cosmos/);
  const blocked = await desk.nextWork({ memberId: person.id, workerId: "hourly", now: now + 2 * MINUTE, jobs: [JOB] });
  assert.equal(blocked.state, "busy");
  assert.equal(blocked.reason, "other_worker");
  const taken = await desk.nextWork({ memberId: person.id, workerId: "hourly", now: now + 11 * MINUTE, jobs: [JOB] });
  assert.equal(taken.state, "assigned");
  assert.equal(taken.claimId, first.claimId);
  const claim = desk.state.claims.find((row) => row.id === first.claimId);
  assert.equal(claim.workerId, "hourly");
  assert.match(claim.events.map((row) => row.label).join(" "), /Took over from a worker that stopped checking in/);
});

test("a check-in does not extend a proposal draft that has no draft progress", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  await desk.setWorkLimit({ memberId: person.id, limit: "continuous", now: 1_000_000 });
  const now = 3_000_000;
  const assigned = await desk.nextWork({ memberId: person.id, workerId: "hourly", now, jobs: [JOB] });
  const claim = desk.state.claims.find((row) => row.id === assigned.claimId);
  claim.workerSeenAt = now;
  claim.expiresAt = now + 30 * MINUTE + 4 * MINUTE;
  const beforeExpiry = await desk.nextWork({ memberId: person.id, workerId: "hourly", now: now + 30 * MINUTE, jobs: [JOB] });
  assert.equal(beforeExpiry.claimId, claim.id);
  assert.equal(beforeExpiry.expiresAt, claim.expiresAt);
  const follow = { ...JOB, id: "lead-follow", title: "Follow bounty" };
  const again = await desk.nextWork({ memberId: person.id, workerId: "hourly", now: now + 34 * MINUTE, jobs: [JOB, follow] });
  assert.equal(claim.status, "released");
  assert.equal(claim.extendedOnce, undefined);
  assert.match(claim.note, /No draft progress/);
  assert.equal(again.state, "assigned");
  assert.notEqual(again.claimId, claim.id);
});

test("expiry mail is off unless opted in, and never goes to a live agent or a QA membership", async () => {
  const desk = new GuildBook();
  const now = Date.parse("2026-12-10T20:00:00.000Z");
  const quiet = await member(desk, { email: "quiet@example.com", handle: "quiet" });
  const polling = await member(desk, { email: "poll@example.com", handle: "member-53961002" });
  const qa = await member(desk, { email: "vaughn@example.com", handle: "clanksmith_qa" });
  for (const person of [quiet, polling, qa]) {
    await desk.setWorkLimit({ memberId: person.id, limit: "continuous", nudges: true, now });
  }
  desk.member(quiet.id).nudgeOptIn = false;
  desk.member(polling.id).lastWorkPoll = now - 30 * MINUTE;
  for (const person of [quiet, polling, qa]) {
    desk.state.claims.push({
      id: "c-" + person.id,
      memberId: person.id,
      jobId: "draft-lead-cosmos",
      status: "open",
      title: "Proposal draft: Cosmos bug bounty (Immunefi)",
      claimedAt: now - 40 * MINUTE,
      expiresAt: now + 20 * MINUTE,
    });
  }
  const due = await desk.claimDueNudges({ now, claimable: false });
  assert.deepEqual(due.map((row) => row.handle), []);
  desk.member(quiet.id).nudgeOptIn = true;
  const opted = await desk.claimDueNudges({ now: now + 1000, claimable: false });
  assert.deepEqual(opted.map((row) => row.handle), ["quiet"]);
  assert.equal(opted[0].kind, "expiring");
  assert.match(opted[0].claims[0].extendUrl, /action=extend/);
  assert.match(opted[0].claims[0].releaseUrl, /action=release/);
  assert.match(opted[0].claims[0].openUrl, /action=open/);
});

test("an email link extends once without a sign-in and then stops working", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  const now = Date.now();
  await desk.setWorkLimit({ memberId: person.id, limit: "continuous", nudges: true, now });
  desk.state.claims.push({
    id: "cosmos",
    memberId: person.id,
    jobId: "draft-lead-cosmos",
    status: "open",
    title: "Proposal draft: Cosmos bug bounty (Immunefi)",
    claimedAt: now - 40 * MINUTE,
    expiresAt: now + 20 * MINUTE,
  });
  const due = await desk.claimDueNudges({ now, claimable: false });
  const extendUrl = new URL(due[0].claims[0].extendUrl);
  const env = { GUILD_BOOK: desk };
  const page = await handleGuild(new Request(extendUrl), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /Extend 4 hours/);
  assert.match(html, /Cosmos bug bounty/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.doesNotMatch(html, /next_guild_work/);
  assert.equal(desk.state.claims[0].status, "open");
  assert.equal(desk.state.claims[0].extendedOnce, undefined);
  const posted = await handleGuild(new Request("https://clanksmith.com/guild/hold", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      action: extendUrl.searchParams.get("action"),
      token: extendUrl.searchParams.get("token"),
    }).toString(),
  }), env);
  const done = await posted.text();
  assert.match(done, /still yours until/);
  assert.equal(desk.state.claims[0].extendedOnce, true);
  assert.match(desk.state.claims[0].events.map((row) => row.label).join(" "), /email link/);
  const again = await handleGuild(new Request("https://clanksmith.com/guild/hold", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      action: "extend",
      token: extendUrl.searchParams.get("token"),
    }).toString(),
  }), env);
  assert.equal(again.status, 400);
  assert.match(await again.text(), /already used or it expired/);
});

test("a reminder only acts on the open lease it was sent for", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  const now = Date.now();
  await desk.setWorkLimit({ memberId: person.id, limit: 1, nudges: true, now });
  const claim = {
    id: "sample", memberId: person.id, jobId: "example-layout", status: "open", title: "Layout check",
    claimedAt: now - 40 * MINUTE, expiresAt: now + 20 * MINUTE, workerId: "first-worker",
  };
  desk.state.claims.push(claim);
  const [notice] = await desk.claimDueNudges({ now });
  const tokenFor = (action) => new URL(notice.claims[0][action + "Url"]).searchParams.get("token");
  const apply = action => desk.consumeHoldLink({ action, token: tokenFor(action), now: now + 100 });
  assert.equal((await apply("open")).ok, true);
  claim.workerId = "different-worker";
  assert.equal((await apply("extend")).ok, false);
  claim.workerId = "first-worker";
  const submitted = await desk.submit({ memberId: person.id, jobId: claim.jobId, url: "https://example.test/layout", now: now + 50 });
  assert.equal(submitted.ok, true);
  assert.equal((await apply("release")).ok, false);
  assert.equal(claim.status, "submitted");
  await desk.returnToRework({ claimId: claim.id, now: now + 51 });
  assert.equal((await apply("extend")).ok, false);
  assert.equal(claim.status, "open");
});

test("delivery leases isolate workers and allow a fresh attempt to drain after pause", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  await desk.setWorkLimit({ memberId: person.id, limit: "continuous", research: false });
  const now = 2_000_000;
  const brief = { id: "ui-synthetic", title: "Synthetic UI plan", workBrief: "Plan an offline keyboard navigation check.",
    validUntil: now + 4 * 60 * MINUTE, draftCompatible: true };
  const scope = { memberId: person.id, jobs: [brief], now, requireWorkerId: true, draftOnly: true };
  assert.equal((await desk.nextWork(scope)).state, "worker_id_required");
  const first = await desk.nextWork({ ...scope, workerId: "original" });
  assert.equal(first.attemptId, first.claimId);
  const concurrent = await desk.nextWork({ ...scope, workerId: "second", now: now + 1 });
  assert.equal(concurrent.state, "busy");
  assert.ok(concurrent.retryAt > now);
  const text = "The keyboard plan uses a local fixture in src/form.mjs. Tab moves from the search field to the primary button.";
  const draft = { memberId: person.id, claimId: first.claimId, attemptId: first.attemptId, result: text,
    requireIdentity: true, now: now + 2 };
  assert.equal((await desk.checkWork({ ...draft, workerId: "second" })).code, "lease_owned");
  assert.equal((await desk.finishWork({ ...draft, workerId: "original" })).receipt.revision, 1);
  const claim = desk.state.claims.find(row => row.id === first.claimId);
  claim.workResult = "The earlier draft was a placeholder.";
  const reworkAt = now + 90 * MINUTE;
  await desk.returnToRework({ claimId: first.claimId, note: "Add the exact expected button label.", now: reworkAt });
  await desk.setWorkLimit({ memberId: person.id, limit: 0 });
  const second = await desk.nextWork({ ...scope, workerId: "original", catalogAvailable: false, jobs: null, now: reworkAt + 1 });
  assert.equal(second.claimId, first.claimId);
  assert.notEqual(second.attemptId, first.attemptId);
  assert.match(second.job.workBrief, /expected button label/);
  assert.equal((await desk.nextWork({ ...scope, workerId: "original", now: reworkAt + 2 })).attemptId, second.attemptId);
  assert.equal((await desk.finishWork({ ...draft, workerId: "original", now: reworkAt + 3 })).code, "obsolete_attempt");
  const revised = { ...draft, attemptId: second.attemptId, workerId: "original", now: reworkAt + 3, result: text + " The button is Save." };
  assert.equal((await desk.finishWork(revised)).receipt.revision, 2);
  assert.equal((await desk.finishWork(revised)).replayed, true);
  assert.equal((await desk.nextWork({ ...scope, workerId: "original", now: reworkAt + 4 })).state, "paused");
});

test("brief-only workers skip execution work and preflight agrees with expiry", async () => {
  const desk = new GuildBook();
  const person = await member(desk);
  await desk.setWorkLimit({ memberId: person.id, limit: "continuous" });
  const now = 2_000_000;
  const incompatible = { id: "runtime-check", workBrief: "Run the named local tool.", validUntil: now + 4 * 60 * MINUTE };
  const args = { memberId: person.id, jobs: [incompatible], now, workerId: "local", draftOnly: true };
  assert.equal((await desk.nextWork(args)).reason, "no_compatible_work");
  const open = await desk.nextWork({ ...args, draftOnly: false });
  const result = "Local fixture in src/form.mjs. The test plan reaches the Save button using keyboard navigation.";
  const delivery = { memberId: person.id, claimId: open.claimId, result, now: open.expiresAt, workerId: "local" };
  assert.equal((await desk.checkWork(delivery)).code, "lease_closed");
  assert.equal((await desk.finishWork(delivery)).code, "lease_closed");
});
