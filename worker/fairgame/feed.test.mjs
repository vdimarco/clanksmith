import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "../guild/book.mjs";
import { handleGuild, guildJobs } from "../guild.mjs";
import { acceptSnapshot, digest, feedStatus, privateFeed } from "./feed.mjs";
import { refresh, verifyReviewer } from "../../scripts/fairgame-send.mjs";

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

test("manual model check never inserts its fixture or clears a real batch", async () => {
  const { env, call, kv, book } = await world();
  await acceptSnapshot(env, snapshot(), now);
  const before = [...kv.entries()];
  env.AI.run = async () => ({ response: JSON.stringify({ payer_real: "yes", still_open: "yes",
    proposal_allowed: "yes", agent_can_do: "yes", category: "ui", reward: 250, currency: "USD", effort_hours: 2 }) });
  assert.equal(await verifyReviewer(source, (url, init) => call("fairgame/scan", source, JSON.parse(init.body))), true);
  assert.deepEqual([...kv.entries()], before);
  assert.equal(book.state.claims.length, 0);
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
