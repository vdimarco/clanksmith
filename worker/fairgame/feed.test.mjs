import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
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
      return "Proposed steps to reproduce: choose the first tab, then move focus. Expected: one active tab. No tests were run.";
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
  assert.doesNotMatch(logs.join(" "), /More source data|Proposed steps/);
  assert.equal(network.mock.callCount(), 0);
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
  assert.equal(await scan(75), null);
  assert.equal(calls.length, 28);
  assert.equal((await scan(76)).qualified, 1);
});

test("private repositories, failed checks and incomplete scans never supply backup work or extend an expired scan", async () => {
  const { env, kv } = await world();
  const { request } = publicGithub();
  const clock = () => now + 30 * 60000;
  assert.equal((await refreshFairGame(env, { request: publicGithub(["example/private"]).request, clock: () => now })).qualified, 0);
  const before = [...kv.entries()];
  for (const bad of [new Response(null, { status: 302 }), new Response(null, { status: 429 }),
    Response.json({ incomplete_results: false, total_count: 1, items: [] }),
    Response.json({ incomplete_results: true, items: [] }), new Response("{")]) {
    await assert.rejects(refreshFairGame(env, { clock, request: async () => bad }), /GitHub/);
  }
  const offline = { ...env, AI: { run: async () => { throw new Error("offline"); } } };
  assert.deepEqual(await refreshFairGame(offline, { request, clock }), { error: "review_unavailable" });
  assert.deepEqual([...kv.entries()], before);
  assert.equal((await refreshFairGame(env, { request, clock })).qualified, 1);
  await assert.rejects(refreshFairGame(env, { clock: () => now + 60 * 60000,
    request: async () => new Response(null, { status: 503 }) }), /GitHub/);
  assert.equal((await feedStatus(env, now + 74 * 60000)).offers.length, 1);
  assert.equal((await feedStatus(env, now + 75 * 60000)).offers.length, 0);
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
