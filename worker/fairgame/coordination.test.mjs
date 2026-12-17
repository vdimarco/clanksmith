import test from "node:test";
import assert from "node:assert/strict";
import { GuildBook } from "../guild/book.mjs";
// Separate module instances keep each region's in-process lock independent.
import * as eastFeed from "./feed.mjs?region=east";
import * as westFeed from "./feed.mjs?region=west";

const at = minutes => Date.UTC(2026, 0, 10) + minutes * 60000;
const yesterday = new Date(at(-1440)).toISOString();
const member = "example-member", worker = "11111111-1111-4111-8111-111111111111";
const dropped = { listing: 0, payer: 0, changed: 0, competition: 0, budget: 0 };
const issue = {
  number: 2, title: "Fix tab order in the settings UI", labels: ["bounty", "UI"],
  body: "Bounty: $250. Check keyboard navigation in a local test.",
};

// Exercise the full anonymous budget. Two searches, three repository/history
// pairs, and two issue/comment/timeline triples for the eligible repositories.
function github(path) {
  const listing = (name, number = 2) => ({
    ...issue, number, title: "Fix the " + name + " button focus", state: "open", locked: false,
    assignees: [], comments: 0, updated_at: yesterday, repository_url: "https://api.github.com/repos/example/" + name,
    html_url: "https://github.com/example/" + name + "/issues/" + number,
  });
  if (path === "/search/issues") return Response.json({
    incomplete_results: false, items: ["archive", "save", "cancel"].map(name => listing(name)),
  });
  const [, , , name, route, number, tail] = path.split("/");
  if (!route) return Response.json({ full_name: "example/" + name, private: false, archived: false, fork: false, pushed_at: yesterday });
  if (!number) return Response.json(name === "archive" ? [] : [1, 3, 4].map(n => ({
    ...listing(name, n), state: "closed", closed_at: yesterday, state_reason: "completed", labels: ["💰 Rewarded"],
  })));
  return Response.json(tail ? [] : listing(name));
}

async function regions(t) {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network request"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const route = await eastFeed.digest("fairgame:v1:" + member + ":" + worker);
  const published = new Map(), reads = [];
  let now = at(0);
  const clock = () => now;
  let book = new GuildBook(undefined, { clock });
  book.state.members.push({ id: member, status: "active", workLimit: 1, handle: "Example" });
  function region(feed) {
    const local = new Map();
    const env = {
      FAIRGAME_ROUTE: route, FAIRGAME_SOURCE_HASH: "a".repeat(64),
      get GUILD_BOOK() { return book; },
      GUILD: {
        get: async key => local.get(key) ?? null,
        put: async (key, value) => {
          local.set(key, value);
          // Even after propagation, retry and failure markers stay local.
          if (Array.isArray(JSON.parse(value).offers)) published.set(key, value);
        },
      },
      AI: { run: async () => ({ response: JSON.stringify({
        payer_real: "yes", still_open: "yes", proposal_allowed: "yes", agent_can_do: "yes",
        category: "ui", reward: 250, currency: "USD", effort_hours: 2,
      }) }) },
    };
    const visible = () => feed.privateFeed(env, member, worker, now);
    const request = async (url, options) => {
      const { origin, pathname } = new URL(url);
      assert.equal(origin, "https://api.github.com");
      assert.equal(options.method, "GET");
      reads.push(pathname);
      return github(pathname);
    };
    return {
      visible, request,
      propagate: () => published.forEach((value, key) => local.set(key, value)),
      primary: candidates => feed.acceptSnapshot(env, { at: now, scanned: candidates.length, candidates, dropped }, now),
      cron: (send = request) => feed.refreshFairGame(env, { request: send, clock }),
      idle: async (send = request) => feed.retryExpiredFeed(env, await visible(), { request: send, clock }),
    };
  }
  const east = region(eastFeed), west = region(westFeed);
  const first = await east.primary([{
    ...issue, repo: "example/settings", updatedAt: yesterday, pushedAt: yesterday, lastPaidAt: yesterday, paidCount: 3,
    reward: { amount: 250, currency: "USD" },
    crowd: { attempts: 0, claims: 0, openPrs: 0, mergedPrs: 0, recent: { attempts: 0, claims: 0, openPrs: 0 } },
  }]);
  assert.equal(first.qualified, 1);
  west.propagate();
  return {
    east, west, reads,
    poll: feed => book.nextWork({
      memberId: member, workerId: worker, now, jobs: [], pairedWorker: true,
      draftOnly: true, railwayWorker: true, feedEnabled: true, fairGameJobs: feed.offers,
      feedScan: { route, at: feed.at, fallback: feed.fallback },
    }),
    advance(minutes, offset = 0) { now = at(minutes) + offset; },
    restart() { book = new GuildBook(structuredClone(book.state), { clock }); },
  };
}

test("independent idle and cron regions share one standby scan with delayed KV", async t => {
  const { east, west, reads, advance, poll } = await regions(t);
  advance(29);
  assert.deepEqual(await Promise.all([east.idle(), west.cron()]), [null, null]);
  assert.equal(reads.length, 0);

  advance(30);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const scan = east.idle(async (...args) => {
    started.resolve();
    await release.promise;
    return east.request(...args);
  });
  await Promise.race([started.promise, scan.then(() => assert.fail("Expected an idle scan"))]);
  try {
    // The cron caller must finish while the first read is still blocked.
    assert.equal(await west.cron(), null);
  } finally {
    release.resolve();
    assert.equal((await scan).qualified, 2);
  }
  assert.equal(reads.length, 14);
  assert.equal(reads.filter(path => path === "/search/issues").length, 2);
  west.propagate();
  for (const [minutes, offset] of [[30, 0], [45, -1]]) {
    advance(minutes, offset);
    const primary = await west.visible();
    assert.equal(primary.at, at(0));
    assert.equal(primary.fallback, false);
    assert.deepEqual(primary.offers.map(offer => offer.title), [issue.title]);
  }
  advance(45);
  const standby = await west.visible();
  assert.equal(standby.at, at(30));
  assert.equal(standby.fallback, true);
  assert.equal(standby.offers.length, 2);
  assert.equal(await west.idle(), null);
  assert.equal((await poll(standby)).fairGame, true);
  assert.equal(reads.length, 14);
});

test("a newer empty primary suppresses even an already prepared standby", async t => {
  const { east, west, reads, advance, poll } = await regions(t);
  advance(30);
  assert.equal((await west.cron()).qualified, 2);
  advance(31);
  assert.equal((await east.primary([])).qualified, 0);
  advance(45);
  // The west KV view still has the old primary. Even before propagation
  // the shared desk must not turn that region's standby into a new claim.
  const stale = await west.visible();
  assert.equal(stale.offers.length, 2);
  assert.equal((await poll(stale)).state, "waiting");
  east.propagate();
  west.propagate();
  for (const region of [east, west])
    assert.deepEqual(await region.visible(), { at: at(31), fallback: false, offers: [] });
  assert.equal(await east.idle(), null);
  assert.equal(reads.length, 14);
});

test("a rate limit survives a GuildBook restart without the other region seeing a KV failure", async t => {
  const { east, west, reads, advance, restart } = await regions(t);
  advance(30);
  let failures = 0;
  await assert.rejects(east.cron(async () => {
    failures++;
    return new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
  }), /GitHub/);
  assert.equal(failures, 1);
  restart();
  advance(45);
  assert.deepEqual(await west.visible(), { at: at(0), fallback: false, offers: [] });
  assert.equal(await west.idle(), null);
  advance(60);
  assert.equal(await west.cron(), null);
  advance(90, -1);
  assert.equal(await west.idle(), null);
  assert.equal(reads.length, 0);
  advance(90);
  assert.equal((await west.cron()).qualified, 2);
  assert.equal(reads.length, 14);
});
