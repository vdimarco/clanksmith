import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GuildBook } from "../guild/book.mjs";
import { handleGuild, guildJobs } from "../guild.mjs";
import { acceptSnapshot, digest, feedStatus, privateFeed, refreshFairGame, retryExpiredFeed } from "./feed.mjs";
import { refresh, verifyReviewer } from "../../scripts/fairgame-send.mjs";
import { standaloneTick } from "../../scripts/guild-transport.mjs";

const source = "fg_" + "a".repeat(64);
const worker = "gwr_" + "c".repeat(64);
const id = "11111111-1111-4111-8111-111111111111";
const now = Date.now();
const yesterday = new Date(now - 86400000).toISOString();
const dropped = { listing: 1, changed: 0, competition: 0, payer: 0, budget: 0 };
const snapshot = () => ({ at: now, scanned: 2, dropped, candidates: [{
  repo: "example/editor", number: 2, title: "Fix the tab selector in the settings UI",
  updatedAt: yesterday, pushedAt: yesterday, lastPaidAt: yesterday, paidCount: 3, labels: ["bounty", "UI"],
  body: "Bounty: $7500. Correct the missing tab focus style. More source data stays out of the brief.",
  reward: { amount: 7500, currency: "USD" },
  crowd: { openPrs: 0, claims: 0, attempts: 0, mergedPrs: 0, recent: { claims: 0, attempts: 0, openPrs: 0 } },
}] });

async function world() {
  const kv = new Map();
  const book = new GuildBook();
  const { member } = await book.upsertJoin({ email: "editor@example.com", handle: "test", now: 1 });
  const memberId = member.id;
  await book.saveLink({ memberId, tokenHash: "test", expiresAt: 500, now: 1 });
  await book.consumeLink({ tokenHash: "test", sessionHash: "local", sessionExpires: 5000,
    agentTokenHash: "demo", agentToken: "gld_test", now: 2 });
  book.member(memberId).workerKey = await digest(worker);
  await book.setWorkLimit({ memberId, limit: 1, now });
  const env = { GUILD_BOOK: book, GUILD: {
    async get(key) { return kv.get(key) ?? null; },
    async put(key, value) { kv.set(key, value); },
  }, X_REVIEW_TOKEN: "admin", FAIRGAME_SOURCE_HASH: await digest(source),
  FAIRGAME_ROUTE: await digest("fairgame:v1:" + memberId + ":" + id),
  FAIRGAME_FETCH: async () => { throw new Error("unexpected network call"); },
  AI: { run: async () => ({ response: JSON.stringify({ payer_real: "yes", still_open: "yes",
    proposal_allowed: "yes", agent_can_do: "yes", category: "ui", reward: 7500, currency: "USD", effort_hours: 2 }) }) } };
  const call = async (path, token, body, accept = "application/json") => {
    const waits = [];
    const res = await handleGuild(new Request("https://clanksmith.com/guild/" + path, {
      method: body ? "POST" : "GET", headers: { authorization: "Bearer " + token, accept,
        ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body),
    }), env, { waitUntil(job) { waits.push(job); } });
    await Promise.all(waits);
    return res;
  };
  return { env, book, memberId, kv, call };
}

test("collector can replace only the private scan, never read review data or start a claim", async () => {
  const { call, kv, book, env } = await world();
  for (const bad of [worker, "admin", "invalid"]) assert.equal((await call("fairgame/scan", bad, snapshot())).status, 401);
  assert.equal((await call("admin/fairgame", source)).status, 401);
  assert.equal((await call("admin/import-leads", source, { leads: [] })).status, 401);
  assert.equal((await call("fairgame/scan", source, { ...snapshot(), scanned: 8 })).status, 400);
  assert.equal((await call("fairgame/scan", source, { ...snapshot(), at: now - 3600000 })).status, 400);
  assert.equal((await call("fairgame/scan", source, snapshot())).status, 200);
  assert.equal((await call("fairgame/scan", source, snapshot())).status, 409);
  assert.equal(book.state.claims.length, 0);
  assert.equal(kv.has("guild:leads:v1"), false);
  assert.ok(!(await guildJobs(env)).some(job => job.title.includes("Fix the tab selector")));
  assert.ok(!JSON.stringify([...kv.values()]).includes("More source data"));
});

test("scheduled collector through Guild to paired draft worker and owner receipt, with normal member limit", async () => {
  const { env, call, book, memberId } = await world();
  const result = await refresh({ source, token: "read-only", collect: async () => snapshot(), request: (url, init) => {
    assert.equal(url, "https://clanksmith.com/guild/fairgame/scan");
    assert.equal(init.redirect, "error");
    assert.ok(!init.body.includes("read-only"));
    return call("fairgame/scan", init.headers.authorization.slice(7), JSON.parse(init.body));
  } });
  assert.equal(result.qualified, 1);
  assert.equal(await privateFeed(env, "another", id, Date.now()), null);
  assert.equal(await privateFeed(env, memberId, crypto.randomUUID(), Date.now()), null);
  const poll = async () => (await call("work/next", worker, { worker_id: id })).json();
  await book.setWorkLimit({ memberId, limit: 0, now });
  assert.equal((await poll()).state, "paused");
  assert.equal(book.state.claims.length, 0);
  await book.setWorkLimit({ memberId, limit: 1, now });
  const next = await poll();
  assert.equal(next.state, "assigned");
  assert.match(next.job.workBrief, /private text proposal/);
  assert.equal(next.fairGame, true);
  assert.equal(book.member(memberId).pairedActivity.railway, true);
  assert.equal(book.state.claims[0].railwayWorker, true);
  assert.equal(book.member(memberId).workLimit, 1);
  assert.equal(book.state.claims.length, 1);
  const status = await (await call("admin/fairgame", "admin")).json();
  assert.equal(status.poll.limit, 1);
  assert.equal(status.poll.scanAt, status.at);
  assert.ok(status.poll.lastAssignment);
  assert.equal(status.offers.length, 1);
  assert.equal(JSON.stringify(status).includes(id), false);
  const page = await (await call("admin/fairgame", "admin", undefined, "text/html")).text();
  assert.match(page, /Railway worker/);
  assert.match(page, /1 per day/);
  assert.match(page, /Checked this scan/);
  assert.equal(book.state.ledger.length, 0);
});

test("expired evidence cannot start work, successful empty scans replace old listings and unchanged evidence reuses a verdict", async () => {
  const { env, memberId } = await world();
  assert.equal((await acceptSnapshot(env, snapshot(), now)).reviewed, 1);
  assert.equal((await privateFeed(env, memberId, id, now + 45 * 60000)).offers.length, 0);
  const again = now + 30 * 60000;
  assert.equal((await acceptSnapshot(env, { ...snapshot(), at: again }, again)).cached, true);
  assert.equal((await feedStatus(env, again)).offers.length, 1);
  await acceptSnapshot(env, { candidates: [], scanned: 1, at: again + 1, dropped }, again + 1);
  assert.equal((await feedStatus(env, again + 2)).offers.length, 0);
  env.FAIRGAME_ROUTE = "";
  assert.equal(await privateFeed(env, memberId, id, now), null);
  assert.equal((await feedStatus(env, now)).enabled, false);
});

test("a private draft survives a disconnected upload and an empty next scan, with one start and one receipt", async t => {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected network call"); });
  const stateDir = await mkdtemp(join(tmpdir(), "fairgame-handoff-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const { env, call, book } = await world();
  assert.equal((await acceptSnapshot(env, snapshot(), now)).qualified, 1);
  env.AI.run = async () => ({ response: JSON.stringify({ score: 85, rationale: "The plan describes controls.", flags: [] }) });
  const uploads = [], logs = [];
  let drafts = 0;
  const start = () => standaloneTick({ token: worker, workerId: id, stateDir, agent: "codex", log: line => logs.push(line),
    draft: async brief => {
      assert.match(brief, /private text proposal/);
      assert.doesNotMatch(brief, /More source data/);
      drafts++;
      return "Fixture: a form with two tabs.\n1) Press Tab. Focus stays on the selected tab.\n2) Click Cancel. The dialog disappears.";
    },
    request: async (url, init) => {
      const path = new URL(url).pathname.slice("/guild/".length);
      const body = JSON.parse(init.body);
      if (path === "work/finish") {
        uploads.push(body);
        if (uploads.length === 1) throw new Error("disconnected");
      }
      return call(path, worker, body);
    },
  });
  await assert.rejects(start()(), /finish connection failed/);
  assert.equal(book.state.claims[0].fairGame, true);
  const at = now + 1;
  await acceptSnapshot(env, { at, scanned: 1, dropped, candidates: [] }, at);
  await start()();
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads[0], uploads[1]);
  const replay = await (await call("work/finish", worker, uploads[1])).json();
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.attemptId, uploads[1].attempt_id);
  assert.equal(replay.receipt.revision, 1);
  assert.equal((await (await call("work/next", worker, { worker_id: id })).json()).state, "daily_limit");
  assert.equal(drafts, 1);
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.ledger.length, 0);
  assert.doesNotMatch(logs.join(" "), /More source data|form with two tabs/);
  assert.equal(network.mock.callCount(), 0);
});

const requestPlan = { action: "request-backup-plan" };

test("only the owner can request a fixed internal plan, bound to the configured pair and a normal work slot", async () => {
  const { env, call, memberId, book, kv } = await world();
  const path = "admin/fairgame";
  // Isolate the no-work case from the changing public board.
  for (const job of await guildJobs(env)) book.state.closedJobs[job.id] = { at: now, reason: "closed" };
  const poll = async (workerId = id) => (await call("work/next", worker, { worker_id: workerId })).json();
  for (const token of [source, worker, "other"]) assert.equal((await call(path, token, requestPlan)).status, 401);
  assert.equal((await call(path, "admin", { ...requestPlan, workBrief: "alternate" })).status, 400);
  assert.equal((await call(path, "admin", {})).status, 400);
  assert.equal(book.state.settings.feedPlan, undefined);
  const status = await (await call(path, "admin")).json();
  assert.deepEqual(status.plan, { state: "available" });
  assert.match(await (await call(path, "admin", undefined, "text/html")).text(), /Request one private plan/);
  const queued = await call(path, "admin", requestPlan);
  assert.equal(queued.status, 202);
  const plan = await queued.json();
  assert.equal(plan.state, "queued");
  assert.deepEqual(await (await call(path, "admin", requestPlan)).json(), plan);
  assert.ok(!kv.has("guild:leads:v1"));
  assert.equal(book.state.claims.length, 0);
  const member = book.member(memberId);
  await book.setWorkLimit({ memberId, limit: 0, now });
  assert.equal((await poll()).state, "paused");
  await book.setWorkLimit({ memberId, limit: 1, now });
  member.draftCooldown = { [id]: { until: Date.now() + 60000 } };
  assert.notEqual((await poll()).state, "assigned");
  delete member.draftCooldown;
  const original = env.FAIRGAME_ROUTE;
  const other = crypto.randomUUID();
  env.FAIRGAME_ROUTE = await digest("fairgame:v1:" + memberId + ":" + other);
  assert.notEqual((await poll(other)).state, "assigned");
  env.FAIRGAME_ROUTE = original;
  const args = { memberId, jobs: [], workerId: id, pairedWorker: true, draftOnly: true,
    feedEnabled: true, railwayWorker: true, now: Date.now() };
  for (const patch of [{ pairedWorker: false }, { feedEnabled: false }, { railwayWorker: false },
    { catalogAvailable: false }, { draftOnly: false }]) {
    assert.notEqual((await book.nextWork({ ...args, ...patch })).state, "assigned");
  }
  assert.equal(book.state.claims.length, 0);
  const [a, b] = await Promise.all([poll(), poll()]);
  assert.equal(a.state, "assigned");
  assert.equal(b.claimId, a.claimId);
  assert.match(a.job.title, /internal.*unpaid/);
  assert.match(a.job.workBrief, /delayed KV/);
  assert.equal(a.fairGame, undefined);
  assert.notEqual((await poll(other)).claimId, a.claimId);
  const finish = { memberId, claimId: a.claimId, workerId: id, attemptId: a.attemptId, now: Date.now(),
    result: "Proposed tests with a fake clock and delayed KV. No tests were run.\n1. At 30 min, poll and cron race. One fetch, primary visible.\n2. At 45 min, poll again. Standby visible and no new calls." };
  assert.equal((await book.finishWork(finish)).ok, false);
  const submitted = await book.finishWork({ ...finish, pairedWorker: true, author: "openai-responses" });
  assert.equal(submitted.receipt.status, "submitted");
  assert.equal(submitted.gradeBrief, a.job.workBrief);
  assert.equal(book.reviewCandidates({ claimId: a.claimId }).length, 0);
  assert.equal((await book.review({ claimId: a.claimId, decision: "accept", gross: "500", currency: "USD", now })).ok, false);
  assert.equal((await book.returnToRework({ claimId: a.claimId, submissionRevision: 1, now, note: "Try this again." })).ok, false);
  assert.equal((await poll()).state, "daily_limit");
  const saved = await (await call(path, "admin", requestPlan)).json();
  assert.deepEqual(saved, { state: "submitted", claimId: a.claimId });
  assert.equal((await feedStatus(env, Date.now())).poll.lastAssignment, null);
  const page = await (await call(path, "admin", undefined, "text/html")).text();
  const detail = await (await call("admin/claim?id=" + a.claimId, "admin", undefined, "text/html")).text();
  assert.match(detail, /Internal plans are unpaid/);
  assert.match(detail, /Accept plan/);
  assert.doesNotMatch(detail, /Return for rework|Reopen board job|name="gross"/);
  assert.match(page, /View plan · submitted/);
  assert.doesNotMatch(page, /Request one private plan/);
  const dash = await book.dashboard({ memberId, jobs: [], now: Date.now() });
  assert.ok(!JSON.stringify(dash).includes(original));
  assert.equal(dash.claims[0].workResult, finish.result);
  assert.equal((await book.agentView({ memberId, jobs: [], now })).claims.length, 0);
  await book.setWorkLimit({ memberId, limit: "continuous", now });
  book.state.claims[0].grade = { score: 15 };
  assert.notEqual((await poll()).state, "assigned");
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.ledger.length, 0);
});

test("a paid quality pause still withholds a qualified bounty before and after the unpaid owner plan", async () => {
  const { book, env, call, memberId } = await world();
  await book.setWorkLimit({ memberId, limit: "continuous", research: false, now });
  for (let index = 0; index < 3; index++) {
    book.state.claims.push({ id: crypto.randomUUID(), memberId, workerId: id, automatic: true,
      jobId: "draft-lead-old" + index, sourceJobId: "lead-old" + index, status: "failed",
      claimedAt: now - 60000, failedAt: now - 30000, failReason: "quality:no_evidence" });
  }
  assert.equal((await acceptSnapshot(env, snapshot(), now)).qualified, 1);
  const { offers } = await privateFeed(env, memberId, id, now);
  const poll = () => book.nextWork({ memberId, workerId: id, pairedWorker: true, draftOnly: true,
    railwayWorker: true, feedEnabled: true, jobs: [], now: Date.now(), fairGameJobs: offers });
  assert.equal((await poll()).state, "waiting");
  const diagnostic = await (await call("admin/fairgame", "admin", undefined, "text/html")).text();
  assert.match(diagnostic, /Paid drafts are paused until/);
  assert.ok(!diagnostic.includes(id));
  assert.ok(!diagnostic.includes(memberId));
  assert.equal((await call("admin/fairgame", "admin", requestPlan)).status, 202);
  const plan = await poll();
  assert.equal(plan.state, "assigned");
  assert.match(plan.job.title, /internal.*unpaid/);
  assert.equal(plan.fairGame, undefined);
  const delivery = await book.finishWork({ memberId, workerId: id, claimId: plan.claimId, attemptId: plan.attemptId,
    now: Date.now(), pairedWorker: true, author: "openai-responses",
    result: "Proposed tests with a fake clock and delayed KV. No tests were run.\n1. At 30 min, poll and cron race. One fetch, primary visible.\n2. At 45 min, poll again. Standby visible and no new calls." });
  assert.equal(delivery.receipt.status, "submitted");
  assert.equal((await poll()).state, "waiting");
  assert.equal(book.state.claims.filter(row => row.status === "failed").length, 3);
  assert.equal(book.state.claims.some(row => row.fairGame), false);
  assert.equal(book.state.ledger.length, 0);
});

test("one owner-requested compact delivery retains the original claim, brief, deadline and paid hold", async () => {
  const { book, env, call, memberId } = await world();
  await book.setWorkLimit({ memberId, limit: "continuous", research: false, now });
  for (const job of await guildJobs(env)) book.state.closedJobs[job.id] = { at: now, reason: "closed" };
  const path = "admin/fairgame";
  const retry = { action: "shorten-backup-plan" };
  const owner = () => call(path, "admin", retry);
  const page = async () => (await call(path, "admin", undefined, "text/html")).text();
  const poll = async (workerId = id) => (await call("work/next", worker, { worker_id: workerId })).json();
  assert.equal((await owner()).status, 409);
  await call(path, "admin", requestPlan);
  const first = await poll();
  assert.equal(first.state, "assigned");
  assert.equal((await owner()).status, 409);
  const failed = { worker_id: id, claim_id: first.claimId, attempt_id: first.attemptId,
    reason: "model_failed", detail: "over_length" };
  assert.equal((await call("work/failed", worker, failed)).status, 200);
  const claim = book.state.claims[0];
  assert.equal(claim.failReason, "model:over_length");
  const stamp = claim.failedAt;
  assert.match(await page(), /Retry with a shorter draft/);
  assert.equal((await call(path, worker, retry)).status, 401);
  assert.equal((await call(path, source, retry)).status, 401);
  assert.equal((await book.feedPlan({ route: env.FAIRGAME_ROUTE, now: first.expiresAt, shorten: true })), null);
  assert.equal((await book.feedPlan({ route: "f".repeat(64), now: stamp + 1, shorten: true })), null);
  await call(path, "admin", requestPlan);
  assert.equal((await poll()).state, "waiting");
  assert.equal(claim.compactRequestedAt, undefined);
  for (let i = 0; i < 3; i++) book.state.claims.push({ id: crypto.randomUUID(), memberId, workerId: id,
    jobId: "draft-fixture-" + i, status: "failed", automatic: true, failedAt: stamp - 5000, failReason: "quality:no_evidence" });
  const hold = async () => (await (await call(path, "admin")).json()).plan.paidPauseUntil;
  const before = await hold();
  assert.ok(before > stamp);
  assert.equal((await (await owner()).json()).compact, "requested");
  assert.equal((await (await owner()).json()).compact, "requested");
  assert.match(await page(), /Shorter draft requested/);
  await book.setWorkLimit({ memberId, limit: 0, now });
  assert.equal((await poll()).state, "paused");
  await book.setWorkLimit({ memberId, limit: "continuous", now });
  assert.notEqual((await poll(crypto.randomUUID())).claimId, first.claimId);
  const [next, duplicate] = await Promise.all([poll(), poll()]);
  assert.equal(next.state, "assigned");
  assert.equal(next.claimId, first.claimId);
  assert.equal(next.job.workBrief, first.job.workBrief);
  assert.equal(next.expiresAt, first.expiresAt);
  assert.notEqual(next.attemptId, first.attemptId);
  assert.equal(next.attemptId, duplicate.attemptId);
  assert.equal((await (await call("work/failed", worker, failed)).json()).code, "obsolete_attempt");
  const body = { worker_id: id, claim_id: first.claimId, attempt_id: first.attemptId, author: "openai-responses",
    result: "Proposed tests with a fake clock and delayed KV. No tests were run.\n1. At 30 min, poll and cron race. One fetch, primary visible.\n2. At 45 min, poll again. Standby visible and no new calls." };
  assert.equal((await (await call("work/finish", worker, body)).json()).code, "obsolete_attempt");
  body.attempt_id = next.attemptId;
  env.AI.run = async () => ({ response: JSON.stringify({ score: 85, rationale: "The plan describes controls.", flags: [] }) });
  assert.equal((await (await call("work/finish", worker, body)).json()).receipt.status, "submitted");
  assert.equal((await (await call("work/finish", worker, body)).json()).replayed, true);
  assert.equal((await owner()).status, 409);
  assert.equal(await hold(), before);
  assert.equal(claim.failedAt, stamp);
  assert.equal(claim.status, "submitted");
  assert.equal(book.state.claims.length, 4);
  assert.equal(book.state.ledger.length, 0);
  assert.equal((await poll()).state, "waiting");
});

test("an owner can check the existing failed plan from the Railway volume with no new generation or extra claim", async t => {
  for (const accepted of [true, false]) {
    const stateDir = await mkdtemp(join(tmpdir(), "guild-saved-"));
    t.after(() => rm(stateDir, { recursive: true, force: true }));
    const { book, env, call, memberId } = await world();
    await book.setWorkLimit({ memberId, limit: "continuous", research: false, now });
    for (const job of await guildJobs(env)) book.state.closedJobs[job.id] = { at: now, reason: "closed" };
    const path = "admin/fairgame";
    const action = { action: "recheck-saved-plan" };
    const request = () => call(path, "admin", action);
    assert.equal((await request()).status, 409);
    await call(path, "admin", requestPlan);
    const poll = async (workerId = id, supports = true) =>
      (await call("work/next", worker, { worker_id: workerId, saved_plan: supports })).json();
    const a = await poll();
    const fail = async (assignment, reason, detail) => call("work/failed", worker, {
      worker_id: id, claim_id: assignment.claimId, attempt_id: assignment.attemptId, reason, detail });
    await fail(a, "model_failed", "over_length");
    await call(path, "admin", { action: "shorten-backup-plan" });
    const b = await poll();
    await fail(b, "quality_failed", "no_evidence");
    const plan = "Proposed tests with a fake clock and delayed KV. No tests were run.\n1. At 30 min, poll and cron race. One fetch, primary visible.\n2. At 45 min, poll again. Standby visible and no new calls.";
    const vague = "A generic plan with <untrusted> notes and absolutely no specific checks for the reader.";
    await writeFile(join(stateDir, b.attemptId + ".quality.txt"), vague);
    if (accepted) await writeFile(join(stateDir, b.attemptId + ".txt"), plan);
    const body = { worker_id: id, claim_id: b.claimId, attempt_id: b.attemptId, result: plan, saved_plan: true };
    assert.equal((await call("work/finish", worker, body)).status, 400);
    assert.equal((await call(path, worker, action)).status, 401);
    assert.equal((await request()).status, 200);
    assert.equal((await poll(id, false)).state, "waiting");
    assert.equal((await poll(crypto.randomUUID())).state, "waiting");
    assert.equal((await call("work/finish", worker, { ...body, attempt_id: a.attemptId })).status, 400);
    const logs = [];
    const calls = [];
    let generated = 0;
    env.AI.run = async () => ({ response: JSON.stringify({ score: 81, rationale: "Covers clock controls.", flags: [] }) });
    const run = standaloneTick({ token: worker, workerId: id, stateDir, agent: "openai-responses",
      draft: () => { generated++; throw new Error("Unexpected draft request."); },
      request: (url, init) => {
        const path = new URL(url).pathname.slice("/guild/".length);
        calls.push(path);
        return call(path, worker, JSON.parse(init.body));
      }, log: line => logs.push(line) });
    await run();
    assert.equal(generated, 0);
    assert.deepEqual(calls, ["work/next", "work/finish", accepted ? "work/finish" : "work/failed"]);
    assert.equal(book.state.claims.length, 1);
    assert.equal(book.state.ledger.length, 0);
    const claim = book.state.claims[0];
    assert.equal(claim.id, a.claimId);
    assert.equal(claim.attemptId, b.attemptId);
    assert.equal(claim.status, accepted ? "submitted" : "failed");
    assert.equal(claim.workResult, accepted ? plan : undefined);
    assert.equal(claim.failReason, "quality:no_evidence");
    assert.equal((await request()).status, 409);
    assert.equal((await poll()).state, "waiting");
    const page = await (await call(path, "admin", undefined, "text/html")).text();
    if (accepted) {
      assert.match(logs.join(" "), /Private draft submitted. Receipt [a-f0-9]{12}/);
      assert.match(page, /View plan · submitted/);
      assert.doesNotMatch(page, /untrusted/);
      assert.equal((await (await call("work/finish", worker, body)).json()).replayed, true);
    } else {
      assert.match(page, /&lt;untrusted&gt;/);
      assert.doesNotMatch(logs.join(" "), /draft submitted/);
    }
    assert.doesNotMatch(logs.join(" "), /untrusted|delayed KV/);
    const dash = await book.dashboard({ memberId, jobs: [], now: Date.now() });
    assert.ok(!JSON.stringify(dash).includes("untrusted"));
  }
});

test("requests survive restart, expire after 30 minutes and never displace an eligible offer", async () => {
  const { book, call, env, memberId } = await world();
  const plan = await (await call("admin/fairgame", "admin", requestPlan)).json();
  const restart = new GuildBook(structuredClone(book.state));
  const args = { memberId, jobs: [], workerId: id, pairedWorker: true, draftOnly: true,
    feedEnabled: true, railwayWorker: true, now: plan.expiresAt };
  assert.equal((await restart.feedPlan({ route: env.FAIRGAME_ROUTE, now: plan.expiresAt - 1 })).state, "queued");
  assert.notEqual((await restart.nextWork(args)).state, "assigned");
  assert.equal((await restart.feedPlan({ route: env.FAIRGAME_ROUTE, now: args.now })).state, "available");
  assert.equal((await acceptSnapshot(env, snapshot(), now)).qualified, 1);
  const assigned = await (await call("work/next", worker, { worker_id: id })).json();
  assert.equal(assigned.fairGame, true);
  assert.match(assigned.job.workBrief, /private text proposal/);
  assert.equal(book.state.claims.length, 1);
  env.FAIRGAME_ROUTE = "";
  assert.equal((await call("admin/fairgame", "admin", requestPlan)).status, 409);
});

test("manual model check never inserts its fixture or clears a real batch", async () => {
  const { env, call, kv, book } = await world();
  await acceptSnapshot(env, snapshot(), now);
  const before = [...kv.entries()];
  const log = [];
  env.FAIRGAME_FETCH = publicGithub().request;
  env.AI.run = async () => ({ response: JSON.stringify({ payer_real: "yes", still_open: "yes",
    proposal_allowed: "yes", agent_can_do: "yes", category: "ui", reward: 250, currency: "USD", effort_hours: 2 }) });
  const verify = (url, init) => call("fairgame/scan", source, JSON.parse(init.body));
  assert.equal(await verifyReviewer(source, verify, line => log.push(line)), true);
  assert.match(log[0], /Backup public read passed.*scanned=1/);
  assert.deepEqual([...kv.entries()], before);
  assert.equal(book.state.claims.length, 0);
});

test("a cached verdict cannot extend a listing or payer past its evidence window", async () => {
  for (const [field, days] of [["updatedAt", 30], ["pushedAt", 180], ["lastPaidAt", 548]]) {
    const { env, memberId } = await world();
    const input = snapshot();
    const boundary = now + 40 * 60000;
    input.candidates[0][field] = new Date(boundary - days * 86400000).toISOString();
    assert.equal((await acceptSnapshot(env, input, now)).qualified, 1);
    const at = now + 30 * 60000;
    assert.equal((await acceptSnapshot(env, { ...input, at }, at)).cached, true);
    assert.equal((await privateFeed(env, memberId, id, boundary)).offers.length, 1);
    assert.equal((await privateFeed(env, memberId, id, boundary + 1)).offers.length, 0);
    const later = boundary + 60000;
    const refreshed = await acceptSnapshot(env, { ...input, at: later }, later);
    assert.equal(refreshed.qualified, 0);
    assert.equal(refreshed.reviewed, 0);
    assert.equal((await feedStatus(env, later)).offers.length, 0);
  }
});

test("an older KV listing cannot start a claim after a newer empty primary reaches the desk", async () => {
  const { env, book, memberId } = await world();
  await acceptSnapshot(env, snapshot(), now);
  const old = await privateFeed(env, memberId, id, now);
  assert.equal(old.offers.length, 1);
  const args = { jobs: [], memberId, workerId: id, pairedWorker: true, draftOnly: true, now: now + 1,
    fairGameJobs: old.offers, feedScan: { at: old.at, route: env.FAIRGAME_ROUTE, fallback: old.fallback } };
  const before = new GuildBook(structuredClone(book.state));
  assert.equal((await before.nextWork(args)).fairGame, true);
  await acceptSnapshot(env, { at: now + 1, scanned: 1, dropped, candidates: [] }, now + 1);
  assert.equal((await book.nextWork(args)).state, "waiting");
  assert.equal(book.state.claims.length, 0);
});

test("a crashed backup cannot finish after a replacement grant and desk failure stops public requests", async () => {
  const { book, env } = await world();
  const { calls, request } = publicGithub();
  await assert.rejects(refreshFairGame({ ...env, GUILD_BOOK: undefined }, { request, clock: () => now }), /no desk/);
  assert.equal(calls.length, 0);
  const grantArgs = { route: env.FAIRGAME_ROUTE, action: "reserve", at: now, now };
  const grant = await book.coordinateFeed(grantArgs);
  assert.ok(grant);
  const restarted = new GuildBook(structuredClone(book.state));
  const at = now + 30 * 60000;
  assert.equal(await restarted.coordinateFeed({ ...grantArgs, at: at - 1, now: at - 1 }), false);
  const replacement = await restarted.coordinateFeed({ ...grantArgs, at, now: at });
  assert.ok(replacement && replacement !== grant);
  for (const action of ["complete", "fail"])
    assert.equal(await restarted.coordinateFeed({ ...grantArgs, action, grant, now: at, retryAt: at + 3600000 }), false);
  const finish = { ...grantArgs, action: "complete", at, now: at, grant: replacement };
  assert.equal(await restarted.coordinateFeed(finish), true);
  assert.equal(await restarted.coordinateFeed(finish), false);
});

test("the authenticated worker route identifies the paired poll even with no offers and ignores client labels", async () => {
  const { env, call, book, memberId } = await world();
  await book.setWorkLimit({ memberId, limit: 0, now });
  const poll = async worker_id => {
    const res = await call("work/next", worker, { worker_id, railwayWorker: true, railway: true });
    assert.equal(res.status, 200);
    return book.member(memberId).pairedActivity;
  };
  assert.equal((await poll(crypto.randomUUID())).railway, false);
  assert.equal((await poll(id)).railway, true);
  delete env.FAIRGAME_SOURCE_HASH;
  assert.equal((await poll(id)).railway, true);
  delete env.FAIRGAME_ROUTE;
  assert.equal((await poll(id)).railway, false);
});

function publicGithub(repos = ["example/editor"]) {
  const calls = [];
  const { title, labels, body } = snapshot().candidates[0];
  const issue = (repo, number = 2) => ({
    title, labels, body, number, state: "open", locked: false, updated_at: yesterday, assignees: [], comments: 0,
    repository_url: "https://api.github.com/repos/" + repo, html_url: "https://github.com/" + repo + "/issues/" + number,
  });
  const request = async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url);
    calls.push({ origin, options, searchParams });
    if (pathname === "/search/issues") return Response.json({
      incomplete_results: false, total_count: repos.length, items: repos.map(repo => issue(repo)),
    });
    const [, , owner, name, route, number, tail] = pathname.split("/");
    const repo = owner + "/" + name;
    if (!route) return Response.json({ full_name: repo, private: name === "private", archived: false, fork: false, pushed_at: yesterday });
    if (!number) return Response.json(name === "unpaid" ? [] : [1, 3, 4].map(n => ({
      ...issue(repo, n), state: "closed", state_reason: "completed", closed_at: yesterday, labels: ["💰 Rewarded"],
    })));
    return Response.json(tail ? [] : issue(repo));
  };
  return { calls, request };
}

test("the scheduled backup is anonymous, bounded, and routes only fresh qualified work to the designated worker", async () => {
  const { env, book, kv, memberId } = await world();
  const { calls, request } = publicGithub(["example/unpaid", "example/editor", "example/docs", "example/extra"]);
  env.GITHUB_TOKEN = "unused";
  const scan = (minutes, bindings = env) => refreshFairGame(bindings, { request, clock: () => now + minutes * 60000 });
  for (const key of ["GUILD", "FAIRGAME_ROUTE", "FAIRGAME_SOURCE_HASH", "AI"])
    assert.equal(await scan(0, { ...env, [key]: undefined }), null);
  assert.equal(calls.length, 0);
  const first = await scan(0);
  assert.equal(first.fallback, true);
  assert.equal(first.candidates, 2);
  assert.equal(first.rejected.duplicate, 1); // Same title in two repositories.
  assert.equal(first.qualified, 1);
  assert.equal(first.dropped.payer, 1);
  assert.equal(first.dropped.budget, 1);
  assert.equal(calls.length, 14);
  assert.ok(calls.every(({ origin, options }) => origin === "https://api.github.com" && options.method === "GET" &&
    options.redirect === "manual" && options.signal && !new Headers(options.headers).has("authorization")));
  assert.ok(calls.slice(0, 2).every(({ searchParams }) => searchParams.get("q").includes("is:public")));
  assert.equal(await privateFeed(env, memberId, crypto.randomUUID(), now), null);
  assert.equal(await privateFeed(env, "other", id, now), null);
  assert.equal((await privateFeed(env, memberId, id, now)).offers.length, 1);
  assert.equal(book.state.claims.length, 0);
  assert.equal(kv.has("guild:leads:v1"), false);
  assert.equal((await feedStatus(env, now)).stats.fallback, true);
  assert.equal(await scan(29), null);
  assert.equal(calls.length, 14);
  assert.equal((await scan(30)).cached, true);
  assert.equal(calls.length, 28);
  const at = now + 31 * 60000;
  assert.ok((await acceptSnapshot(env, { at, scanned: 1, dropped, candidates: [] }, at)).ok);
  assert.equal((await feedStatus(env, at)).offers.length, 0);
  assert.equal(await scan(60), null);
  assert.equal(calls.length, 28);
  assert.equal((await scan(61)).qualified, 1);
  const edge = at + 45 * 60000;
  assert.equal((await feedStatus(env, edge - 1)).at, at);
  assert.equal((await privateFeed(env, memberId, id, edge - 1)).offers.length, 0);
  assert.equal((await privateFeed(env, memberId, id, edge)).offers.length, 1);
  assert.equal((await feedStatus(env, edge)).at, now + 61 * 60000);
  assert.equal(await scan(76), null);
  assert.equal(calls.length, 42);
  assert.equal((await feedStatus(env, now + 106 * 60000)).offers.length, 0);
});

test("private repositories, failed checks and incomplete scans never supply backup work or extend an expired scan", async () => {
  const { request } = publicGithub();
  const clock = () => now + 30 * 60000;
  for (const [bad, reason] of [
    [new Response("private detail", { status: 302 }), "unavailable"],
    [new Response("private detail", { status: 429 }), "limited"],
    [Response.json({ incomplete_results: false, total_count: 1, items: [] }), "incomplete"],
    [Response.json({ incomplete_results: true, items: [] }), "incomplete"],
    [new Response("{"), "unavailable"],
  ]) {
    const { env, kv } = await world();
    assert.equal((await refreshFairGame(env, { request: publicGithub(["example/private"]).request, clock: () => now })).qualified, 0);
    await assert.rejects(refreshFairGame(env, { clock, request: async () => bad }), /GitHub/);
    const status = await feedStatus(env, clock());
    assert.equal(status.at, now);
    assert.equal(status.expiresAt, now + 45 * 60000);
    assert.equal(status.backupFailure.reason, reason);
    assert.equal(status.backupFailure.retryAt, clock() + (bad.status === 302 ? 60 : 30) * 60000);
    assert.doesNotMatch(JSON.stringify([...kv.values()]), /private detail/);
    assert.equal(await refreshFairGame(env, { request, clock }), null);
  }
  const { env } = await world();
  const offline = { ...env, AI: { run: async () => { throw new Error("offline"); } } };
  assert.deepEqual(await refreshFairGame(offline, { request, clock: () => now }), { error: "review_unavailable" });
  assert.equal((await feedStatus(env, now)).at, null);
  assert.equal((await feedStatus(env, now)).backupFailure.reason, "review_unavailable");
  assert.equal((await refreshFairGame(env, { request, clock })).qualified, 1);
  assert.equal((await feedStatus(env, clock())).backupFailure, null);
  await assert.rejects(refreshFairGame(env, { clock: () => now + 60 * 60000,
    request: async () => new Response(null, { status: 503 }) }), /GitHub/);
  assert.equal((await feedStatus(env, now + 74 * 60000)).offers.length, 1);
  assert.equal((await feedStatus(env, now + 75 * 60000)).offers.length, 0);
});

test("rate-limited cron and paired polls back off together without blocking new authenticated evidence", async () => {
  const { env, memberId } = await world();
  await acceptSnapshot(env, { at: now, scanned: 1, dropped, candidates: [] }, now);
  const prefetched = now + 30 * 60000;
  const reset = prefetched + 54 * 60000;
  const { calls, request } = publicGithub();
  await assert.rejects(refreshFairGame(env, {
    request: async () => new Response("not for display", { status: 403, headers: {
      "x-ratelimit-reset": String(Math.floor(reset / 1000)), "retry-after": "120",
    } }), clock: () => prefetched,
  }), /GitHub/);
  const at = now + 60 * 60000;
  const stale = await privateFeed(env, memberId, id, at);
  assert.equal(stale.offers.length, 0);
  assert.deepEqual((await feedStatus(env, at)).backupFailure,
    { at: prefetched, reason: "limited", retryAt: Math.floor(reset / 1000) * 1000 });
  assert.equal(await refreshFairGame(env, { request, clock: () => at }), null);
  assert.equal(await retryExpiredFeed(env, stale, { request, clock: () => at + 1 }), null);
  assert.equal(calls.length, 0);
  assert.equal((await acceptSnapshot(env, { ...snapshot(), at }, at + 7 * 60000)).qualified, 1);
  const recovered = await privateFeed(env, memberId, id, at + 8 * 60000);
  assert.equal(recovered.offers[0].validUntil, at + 45 * 60000);
  assert.equal((await feedStatus(env, at + 8 * 60000)).backupFailure, null);
  const later = at + 30 * 60000;
  assert.equal((await acceptSnapshot(env, { ...snapshot(), at: later }, later + 5 * 60000)).cached, true);
  assert.equal((await privateFeed(env, memberId, id, later + 5 * 60000)).offers[0].validUntil, later + 45 * 60000);
  assert.equal((await privateFeed(env, memberId, id, later + 45 * 60000)).offers.length, 0);
});

test("a primary scan arriving during scheduled review supersedes the backup, including a successful empty result", async () => {
  const { env } = await world();
  const run = env.AI.run;
  env.AI.run = async (...args) => {
    await acceptSnapshot(env, { at: now + 1, scanned: 1, dropped, candidates: [] }, now + 1);
    return run(...args);
  };
  assert.deepEqual(await refreshFairGame(env, { request: publicGithub().request, clock: () => now }), { error: "superseded" });
  const status = await feedStatus(env, now + 1);
  assert.equal(status.at, now + 1);
  assert.equal(status.offers.length, 0);
  assert.equal(status.stats.fallback, undefined);
});

test("expired poll retries back off before network I/O, survive failures and recover after a full half hour", async () => {
  const { env, memberId, kv } = await world();
  await acceptSnapshot(env, snapshot(), now);
  const expiredAt = now + 45 * 60000;
  const feed = await privateFeed(env, memberId, id, expiredAt);
  assert.equal(feed.offers.length, 0);
  const { request, calls } = publicGithub();
  const retry = (offset, send = request) => retryExpiredFeed(env, feed, {
    request: send, clock: () => expiredAt + offset,
  });
  let failed = 0;
  let marked = false;
  const unavailable = async () => {
    failed++;
    marked = kv.size === 2; // Both the old primary and a separate retry marker.
    return new Response(null, { status: 429 });
  };
  const first = retry(0, unavailable);
  assert.equal(await retry(0, unavailable), null);
  await assert.rejects(first, /GitHub/);
  assert.equal(failed, 1);
  assert.ok(marked);
  for (const offset of [0, 1, 30 * 60000 - 1]) assert.equal(await retry(offset), null);
  assert.equal(calls.length, 0);
  const stale = await feedStatus(env, expiredAt + 60000);
  assert.equal(stale.expiresAt, expiredAt);
  assert.equal(stale.offers.length, 0);
  assert.equal((await retry(30 * 60000)).qualified, 1);
  assert.equal(calls.length, 7);
  const fresh = await privateFeed(env, memberId, id, expiredAt + 30 * 60000);
  assert.equal(fresh.offers.length, 1);
  const before = [...kv.entries()];
  // Even an older poll racing this backup cannot trigger its cron-only early refresh.
  assert.equal(await retry(75 * 60000 - 1), null);
  assert.equal(await retryExpiredFeed(env, fresh, { request, clock: () => fresh.at + 44 * 60000 }), null);
  assert.deepEqual([...kv.entries()], before);
  assert.equal(calls.length, 7);
});

test("a missing scan respects a future retry marker and rechecks for an arriving primary before going online", async () => {
  const { env, memberId, kv } = await world();
  const { calls, request } = publicGithub();
  const feed = await privateFeed(env, memberId, id, now);
  const retry = (at, send = request) => retryExpiredFeed(env, feed, { request: send, clock: () => at });
  assert.equal(await retryExpiredFeed(env, null, { request }), null);
  assert.equal(kv.size, 0);
  await assert.rejects(retry(now, async () => new Response(null, { status: 503 })), /GitHub/);
  assert.equal(await retry(now - 60000), null);
  const at = now + 30 * 60000;
  const put = env.GUILD.put;
  env.GUILD.put = async (...args) => {
    env.GUILD.put = put;
    await put(...args);
    await acceptSnapshot(env, { at, scanned: 1, dropped, candidates: [] }, at);
  };
  assert.equal(await retry(at), null);
  assert.equal(calls.length, 0);
  assert.equal((await feedStatus(env, at)).at, at);
  assert.equal((await feedStatus(env, at)).stats.fallback, undefined);
});

test("a matched idle poll prepares one standby at 30 minutes and shares its budget with cron", async () => {
  const { env, memberId } = await world();
  await acceptSnapshot(env, { at: now, scanned: 1, dropped, candidates: [] }, now);
  const { calls, request } = publicGithub();
  const primary = await privateFeed(env, memberId, id, now);
  const at = now + 30 * 60000;
  const idle = (time, feed = primary) => retryExpiredFeed(env, feed, { request, clock: () => time });
  const cron = time => refreshFairGame(env, { request, clock: () => time });
  assert.equal(await idle(at - 1), null);
  assert.equal(calls.length, 0);
  const [prepared, skipped] = await Promise.all([idle(at), cron(at)]);
  assert.equal(prepared.qualified, 1);
  assert.equal(skipped, null);
  assert.equal(await cron(at + 1), null);
  assert.equal(await idle(at + 60000), null);
  assert.equal((await privateFeed(env, memberId, id, now + 45 * 60000 - 1)).offers.length, 0);
  const active = await privateFeed(env, memberId, id, now + 45 * 60000);
  assert.equal(active.at, at);
  assert.equal(active.offers.length, 1);
  assert.equal(await idle(at + 30 * 60000, active), null);
  assert.equal(await idle(at + 45 * 60000 - 1), null);
  assert.equal(calls.length, 7);
  assert.equal((await idle(at + 45 * 60000, active)).qualified, 1);
  assert.equal(calls.length, 14);
});

test("an authenticated primary arriving during either retry marker write stops the scheduled reads", async () => {
  for (const idle of [true, false]) {
    const { env, memberId } = await world();
    await acceptSnapshot(env, { at: now, scanned: 1, dropped, candidates: [] }, now);
    const feed = await privateFeed(env, memberId, id, now);
    const at = now + 30 * 60000;
    const { calls, request } = publicGithub();
    const put = env.GUILD.put;
    env.GUILD.put = async (...args) => {
      env.GUILD.put = put;
      await put(...args);
      await acceptSnapshot(env, { ...snapshot(), at }, at);
    };
    const options = { request, clock: () => at };
    assert.equal(await (idle ? retryExpiredFeed(env, feed, options) : refreshFairGame(env, options)), null);
    assert.equal(calls.length, 0);
    assert.equal((await feedStatus(env, at)).at, at);
    assert.equal((await feedStatus(env, at)).offers.length, 1);
  }
});

test("only an idle matched poll refreshes missing evidence and the next poll can take the private draft", async () => {
  const { env, memberId, call, book } = await world();
  const { request, calls } = publicGithub();
  env.FAIRGAME_FETCH = request;
  // Keep the public catalog exhausted while running real eligibility and routing.
  const next = book.nextWork.bind(book);
  book.nextWork = args => next({ ...args, jobs: [{ id: "expired", workBrief: "Archived project.", validUntil: 1 }] });
  const poll = async worker_id => (await call("work/next", worker, { worker_id })).json();
  assert.equal((await poll(crypto.randomUUID())).reason, "no_eligible_work");
  await book.setWorkLimit({ memberId, limit: 0, now });
  assert.equal((await poll(id)).state, "paused");
  assert.equal(calls.length, 0);
  await book.setWorkLimit({ memberId, limit: 1, now });
  const waiting = await poll(id);
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.reason, "no_eligible_work");
  assert.equal(calls.length, 7);
  assert.equal(book.state.claims.length, 0);
  const assigned = await poll(id);
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.fairGame, true);
  assert.equal(book.state.claims.length, 1);
  assert.equal(calls.length, 7);
});

test("an incompatible-only catalog can prepare a standby while preserving primary precedence and worker pauses", async () => {
  const { env, memberId, call, book } = await world();
  const { request, calls } = publicGithub();
  env.FAIRGAME_FETCH = request;
  const at = now - 30 * 60000;
  assert.equal((await acceptSnapshot(env, { at, scanned: 1, dropped, candidates: [] }, at)).ok, true);
  const next = book.nextWork.bind(book);
  book.nextWork = args => next({ ...args, jobs: [{ id: "local-only", workBrief: "Requires local tools.",
    testMode: "local", draftCompatible: false, validUntil: now + 3600000 }] });
  const poll = async () => (await call("work/next", worker, { worker_id: id })).json();
  const member = book.member(memberId);
  member.draftCooldown = { [id]: { until: now + 60000 } };
  assert.equal((await poll()).reason, "no_compatible_work");
  assert.equal(calls.length, 0);
  delete book.member(memberId).draftCooldown;
  await book.setWorkLimit({ memberId, limit: "continuous", now });
  for (let i = 0; i < 3; i++) {
    book.state.claims.push({ id: crypto.randomUUID(), memberId, workerId: id, automatic: true,
      jobId: "draft-lead-old" + i, sourceJobId: "lead-old" + i, status: "failed",
      claimedAt: now - 60000, failedAt: now - 30000, failReason: "quality:no_evidence" });
  }
  assert.equal((await poll()).reason, "no_compatible_work");
  assert.equal(calls.length, 0);
  book.state.claims.length = 0;
  assert.equal((await poll()).reason, "no_compatible_work");
  assert.equal(calls.length, 7);
  assert.equal((await poll()).reason, "no_compatible_work");
  assert.equal(calls.length, 7);
  assert.equal((await privateFeed(env, memberId, id, at + 45 * 60000 - 1)).offers.length, 0);
  assert.equal((await privateFeed(env, memberId, id, at + 45 * 60000)).offers.length, 1);
  assert.equal(book.state.claims.length, 0);
});
