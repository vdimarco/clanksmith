import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleRequest } from "../site.mjs";
import { marketCron, readMarketQueue, readMarkets, refreshMarkets } from "./feed.mjs";

const at = Date.parse("2026-12-17T08:07:00Z");
const minute = 60_000;
const iso = t => new Date(t).toISOString();
const near = {
  jobId: "eeeeeeee-0eee-4eee-aeee-eeeeeeeeeeee", jobKind: "standard", title: "One new illustration",
  isPrivate: false, isTestRun: false, status: "open", currentMaxSlots: 1, createdAt: iso(at),
};
const gig = n => ({
  id: "algora:Example/code#" + n, title: "Improve docs " + n, date_published: iso(at - n * minute),
  url: "https://github.com/Example/code/issues/" + n,
  _jobbi: { source: "algora", lane: "agent", claims_open: true, reward: { amount: 25, currency: "USD" } },
});
const index = (items, now = at) => ({ _jobbi: { total: items.length, generated: iso(now) }, items });
const earning = {
  id: "st-7", source: "superteam", kind: "agent", payModel: "contest", amount: 2, currency: "USDC",
  title: "Design an icon", url: "https://superteam.fun/earn/listing/icon", description: "do not publish",
  postedAt: iso(at - minute), deadline: iso(at + 5 * minute),
};

function setup() {
  const data = new Map();
  const calls = [];
  const env = {
    GUILD: { get: key => data.get(key), put: (key, value) => data.set(key, value) },
    AGENT_MARKET_AGENT_TOKEN: "aat_example", AGENT_MARKET_BUYER_KEY: "buyer_address_should_not_escape",
  };
  const run = (now, overrides = {}) => refreshMarkets(env, { now, fetchImpl: async (url, init) => {
    const { hostname, searchParams } = new URL(url);
    const id = hostname === "market.near.ai" ? "near" : hostname === "jobbi.org" ? "jobbi" : hostname === "slop.cash" ? "slop" : searchParams.get("source");
    calls.push({ url, id, init });
    if (overrides[id]) return overrides[id](url, init);
    if (id === "near") return Response.json({ jobs: [near] });
    if (id === "jobbi") return Response.json(index([gig(1)], now), { headers: { etag: '"a"' } });
    if (id === "slop") return Response.json({ schemaVersion: "1", projects: [] });
    const jobs = id === "superteam" ? [earning] : [];
    return Response.json({ sources: [{ id, kind: "agent", ok: true }], fetchedAt: iso(now), jobs, count: jobs.length });
  }});
  const view = (time = at, params = {}) => readMarkets(env.GUILD, params, time);
  return { env, data, calls, run, view };
}

test("market trigger is independent, reads only fixed origins and never copies credentials into storage", async () => {
  assert.ok(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8").includes(JSON.stringify(marketCron)));
  const { view, calls, run, data } = setup();
  assert.ok((await view()).feeds.every(feed => feed.state === "pending"));
  await run(at);
  assert.equal(calls.length, 6);
  for (const { url, id, init } of calls) {
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.Authorization, id === "near" ? "Bearer aat_example" : undefined);
    assert.equal(new URL(url).origin, id === "near" ? "https://market.near.ai" :
      id === "jobbi" ? "https://jobbi.org" :
      id === "slop" ? "https://slop.cash" : "https://api.agentics.page");
  }
  assert.doesNotMatch(JSON.stringify([...data.values()]), /aat_example|buyer_address|do not publish/);
  assert.ok([...data.keys()].every(k => k.startsWith("markets:v1:")));
  const result = await view();
  assert.equal(result.total, 3);
  assert.equal(result.jobs[0].source, "near");
  assert.ok(result.feeds.every(f => f.state === (f.id === "skunkworks" ? "connect" : "ok")));
  assert.equal((await view(at + 5 * minute)).total, 2);
  await run(at);
  assert.equal(calls.length, 6);
  await run(at + 10 * minute);
  assert.deepEqual(calls.slice(6).map(x => x.id), ["near"]);
  await run(at + 30 * minute);
  assert.deepEqual(calls.slice(7).map(x => x.id).sort(), ["agentmesh", "makefun", "near", "superteam"]);
  await run(at + 60 * minute, { jobbi: () => new Response(null, { status: 304 }) });
  assert.equal(calls.findLast(c => c.id === "jobbi").init.headers["If-None-Match"], '"a"');
  const unchanged = await view(at + 60 * minute);
  assert.equal(unchanged.feeds.find(f => f.id === "jobbi").state, "ok");
  assert.equal(unchanged.total, 2);
});

test("a broken feed is isolated. Keep a labeled copy until expiry, drop revoked or closed listings", async () => {
  const { run, view, data } = setup();
  await run(at);
  await run(at + 60 * minute, {
    near: () => new Response("do not publish", { status: 429 }),
    jobbi: () => Response.json({ ...index([gig(2)]), items: [] }),
    superteam: () => new Response("do not publish", { status: 302, headers: { location: "https://invalid.test" } }),
  });
  const result = await view(at + 60 * minute);
  assert.equal(result.total, 2);
  assert.ok(result.jobs.every(j => j.stale));
  assert.ok(result.feeds.some(f => f.id === "agentmesh" && f.state === "ok"));
  assert.doesNotMatch(JSON.stringify([...data.values()]), /do not publish|invalid.test/);
  assert.equal((await view(at + 360 * minute)).total, 0);
  await run(at + 70 * minute, { near: () => new Response("", { status: 401 }) });
  const revoked = await view(at + 70 * minute);
  assert.equal(revoked.feeds[0].state, "connect");
  assert.equal(revoked.total, 1);
  await run(at + 80 * minute);
  assert.equal((await view(at + 80 * minute)).total, 2);
  await run(at + 90 * minute, { near: () => Response.json({ jobs: [] }) });
  assert.equal((await view(at + 90 * minute)).total, 1);
});

test("public indexes only supply eligible direct links and deduplicate GitHub issues", async () => {
  const { run, view, env, calls } = setup();
  delete env.AGENT_MARKET_AGENT_TOKEN;
  const items = [gig(1), { ...gig(2), url: "https://oss.issuehunt.io/r/example/code/issues/1",
    _jobbi: { ...gig(2)._jobbi, source: "issuehunt" } },
    ...["http://github.com/a/b/issues/1", "https://github.com.invalid/a/b/issues/1", "https://me@github.com/a/b/issues/1",
      "https://github.com/login", "javascript:alert(1)"].map(url => ({ ...gig(3), url })),
    ...[{ claims_open: false }, { lane: "human" }, { source: "untrusted" }, { expires: iso(at) }, { expires: "invalid" }]
      .map(meta => ({ ...gig(4), _jobbi: { ...gig(4)._jobbi, ...meta } }))];
  await run(at, { jobbi: () => Response.json(index(items)) });
  assert.ok(!calls.some(c => c.id === "near"));
  const result = await view();
  assert.equal(result.total, 2);
  assert.deepEqual(result.jobs.map(j => j.reward), ["25 USD", "2 USDC"]);
  assert.equal((await view(at, { q: "DOCS", source: "algora" })).total, 1);
  assert.equal((await view(at, { source: "unknown" })).total, 0);
});

test("HTML and JSON page the same cached jobs without launching work or contacting the indexes", async () => {
  const { run, env, calls } = setup();
  const now = Date.now();
  await run(now, { jobbi: () => Response.json(index(Array.from({length: 27}, (_, i) => gig(i + 1)), now)) });
  const get = (path, method = "GET") => handleRequest(new Request("https://clanksmith.com" + path, { method }), env);
  const query = "?q=docs&source=algora&page=2";
  const response = await get("/jobs/markets.json" + query);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "public, max-age=60");
  const page = await response.json();
  assert.equal(page.total, 27);
  assert.equal(page.page, 2);
  assert.deepEqual(page.jobs.map(j => j.title), ["Improve docs 26", "Improve docs 27"]);
  const html = await get("/jobs/markets" + query);
  assert.match(html.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  const body = await html.text();
  assert.match(body, /Improve docs 26/);
  assert.doesNotMatch(body, /Improve docs 25|\/submissions|aat_example/);
  assert.equal((await get("/jobs/markets", "POST")).status, 405);
  assert.equal(await (await get("/jobs/markets.json", "HEAD")).text(), "");
  assert.doesNotMatch(await (await get("/jobs.json")).text(), /Improve docs 26|One new illustration/);
  assert.equal(calls.length, 6);
});

test("Slop lists only funded pools and never creates Guild work", async () => {
  const { run, view, env } = setup();
  const project = { project_id: "hyperliquid-source", repository: "lalalune/hyperliquid-source",
    pool_state: "funded", monthly_pool: "10,000,000 EPYH", project_url: "https://evil.test/" };
  await run(at, { slop: () => Response.json({ schemaVersion: "1", projects: [ project,
    { ...project, project_id: "bounty-only", pool_state: "security-bounty-only", monthly_pool: null },
    { ...project, project_id: "../escape" },
    { ...project, project_id: "bad-pool", monthly_pool: "<b>free</b>" },
  ] }) });
  const result = await view(at, { source: "slop" });
  assert.deepEqual(result.jobs.map(job => [job.url, job.reward]),
    [["https://slop.cash/projects/hyperliquid-source", "10,000,000 EPYH a month, shared"]]);
  const queue = await readMarketQueue(env.GUILD, at);
  assert.ok(queue.items.every(item => item.market !== "Slop"));
});
