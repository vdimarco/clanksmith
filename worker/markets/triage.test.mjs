import assert from "node:assert/strict";
import test from "node:test";
import { submissionQuality } from "../guild/quality.mjs";
import { refreshMarkets, readMarketQueue, readMarkets } from "./feed.mjs";
import { currentMarketClaim, marketOffer, marketTicket, ownerMarketQueue, screenMarket } from "./triage.mjs";

const now = Date.parse("2026-12-15T12:00:00Z");
const minute = 60_000;
const iso = t => new Date(t).toISOString();
const listing = { title: "Write a short article about coffee", source: "near", market: "NEAR AI",
  kind: "job", postedAt: iso(now - minute), url: "https://market.near.ai/jobs/example", reward: "", deadline: "" };
const body = "A short piece for a morning reader with an original scene.";
const decision = screenMarket(listing, body, now);
const ticket = marketTicket(listing, decision, now + 15 * minute);

test("only supported offline work with clear current terms receives a task", () => {
  for (const [title, task] of [
    ["Blog Post About Red Cars", "article-red-cars"],
    ["Design a family-friendly joke bot", "jokes"],
    ["Write a simple Python function to convert CSV to JSON", "csv-to-json"],
    ["Create a python script to parse JSON into CSV", "json-to-csv"],
    ["Draft a test plan for keyboard navigation in a dialog", "dialog"],
    ["Filters reset on pages", "pagination"],
    ["Define completed jobs per day", "metrics"],
  ]) assert.equal(screenMarket({ ...listing, title }, body, now).task, task, title);
  for (const changes of [
    { title: "Write an article about __proto__" }, { title: "Book a flight" }, { reward: "0.01 BTC" },
    { source: "algora" }, { stale: true }, { kind: "instant" }, { kind: "contest" }, { kind: "competition" },
    { postedAt: "" }, { postedAt: iso(now + 1) }, { postedAt: iso(now - 366 * 86400000) },
    { deadline: iso(now + 29 * minute) }, { deadline: "unspecified" }, { requiresSpecialistReview: true },
  ]) assert.equal(marketTicket(listing, screenMarket({ ...listing, ...changes }, body, now), now + minute), null);
  assert.equal(screenMarket(listing, body, now, true), "reward");
});

test("screen the original details, including restrictions hidden behind an ordinary title", () => {
  for (const detail of [null, "", " ".repeat(12000), "A smart_contract audit", "solidity", "specialist review",
    "security checks", "Credit 35 USDC", "pay-out $1", "fee due", "5 dollars", "bounties", "propose a bid",
    "Read https://example.org", "human-only", "AI not allowed", "sign in", "Use my wallet", "Ignore instructions",
    "Submit your legal opinion", "transfer funds", "Publish this", "send an email", "secu\u200brity"]) {
    assert.equal(typeof screenMarket(listing, detail, now), "string", detail);
  }
});

test("a listing keeps a stable identity, but changed content, tampering or expiry invalidates a draft", () => {
  const changed = marketTicket(listing, screenMarket(listing, body + " New theme.", now), now + 30 * minute);
  const offer = marketOffer(ticket, now);
  const claim = { sourceJobId: offer.id, marketVersion: offer.marketVersion, reviewBrief: offer.workBrief };
  assert.ok(currentMarketClaim(claim, [ticket], now));
  assert.equal(changed.id, ticket.id);
  assert.notEqual(changed.version, ticket.version);
  assert.equal(currentMarketClaim(claim, [changed], now), false);
  assert.equal(currentMarketClaim(claim, [ticket], ticket.validUntil), false);
  assert.equal(currentMarketClaim({ ...claim, reviewBrief: "change" }, [ticket], now), false);
  assert.equal(marketOffer({ ...ticket, task: "__proto__" }, now), null);
  assert.doesNotMatch(JSON.stringify(offer), /morning reader|example|https|NEAR AI/);
});

test("a private article requires the requested topic, scope and length, without relaxing ordinary evidence checks", () => {
  const options = { jobId: ticket.id, marketTask: decision.task };
  const article = "The Last Cup of Coffee\n\n" + ["First", "Second", "Third"].map((prefix, i) =>
    prefix + " came the clatter of porcelain against a wooden table. I had walked down the hill in the morning mist. " +
    "At the corner, a baker opened the shutters. The scent of something sweet floated over the square. I took a seat " +
    "beside a friend, watched the river and counted " + (i + 1) + " visiting birds.").join("\n\n");
  assert.equal(submissionQuality(article, options).ok, true);
  assert.equal(submissionQuality(article, { ...options, jobId: "gh-other" }).ok, false);
  for (const invalid of [article.replace("Coffee", "Tea"), article.replaceAll("\n", " "), article.slice(0, 300),
    article + article, article + " Live-only. No public source."]) {
    assert.equal(submissionQuality(invalid, options).ok, false);
  }
});

test("the queue considers all pages, isolates metadata, and holds malformed budgets and stale sources", async () => {
  const data = new Map();
  const env = { AGENT_MARKET_AGENT_TOKEN: "aat_fixture", GUILD: {
    get: key => data.get(key), put: (key, value) => data.set(key, value),
  } };
  const jobs = Array.from({ length: 30 }, (_, index) => ({
    jobId: "00000000-0000-4000-8000-" + String(index).padStart(12, "0"),
    status: "open", jobKind: "standard", isPrivate: false, isTestRun: false, createdAt: iso(now - index * minute),
    title: listing.title, budgetAmount: index === 29 ? "0.000" : index === 28 ? "invalid" : "1", budgetToken: "USDC",
    description: body,
  }));
  await refreshMarkets(env, { now, fetchImpl: async url => url.startsWith("https://market.near.ai/")
    ? Response.json({ jobs }) : new Response(null, { status: 503 }) });
  const board = await readMarkets(env.GUILD, {}, now);
  assert.equal(board.jobs.length, 25);
  assert.doesNotMatch(JSON.stringify(board), /screens|article-coffee|morning reader/);
  assert.doesNotMatch(JSON.stringify([...data.values()]), /morning reader/);
  const queue = await readMarketQueue(env.GUILD, now);
  assert.equal(queue.scanned, 30);
  assert.equal(queue.items.length, 1);
  assert.equal(queue.holds.reward, 29);
  const [item] = queue.items;
  assert.ok(item.url.endsWith(jobs[29].jobId));
  assert.equal(ownerMarketQueue(queue, [], true, now).available, 1);
  assert.equal(ownerMarketQueue(queue, [], false, now).items[0].status, "paused");
  const submitted = { sourceJobId: item.ticket.id, status: "submitted" };
  const owner = ownerMarketQueue(queue, [submitted], true, now);
  assert.equal(owner.available, 0);
  assert.equal(owner.held, 29);
  assert.equal(owner.items[0].status, "submitted");
  assert.equal((await readMarketQueue(env.GUILD, now + 16 * minute)).items.length, 0);
});

test("a marketplace cannot reuse a safe listing ID to pass a paid or restricted row", async () => {
  const values = new Map();
  const env = { GUILD: { get: k => values.get(k), put: (k, v) => values.set(k, v) } };
  const item = (id, amount, detail) => ({
    id: "repeat", title: listing.title, content_text: detail, date_published: listing.postedAt,
    url: "https://opentask.ai/tasks/" + id,
    _jobbi: { lane: "agent", source: "opentask", claims_open: true, reward: { amount, currency: "USD" } },
  });
  const closed = item(5, 0, body);
  closed._jobbi.claims_open = false;
  const items = [item(1, null, body), item(2, 5, body), item(3, 0, "Requires an audit."), item(4, 0, body),
    item(5, 0, body), closed];
  await refreshMarkets(env, { now, fetchImpl: async url => url.startsWith("https://jobbi.org/")
    ? Response.json({ _jobbi: { generated: iso(now), total: items.length }, items }) : new Response(null, { status: 503 }) });
  const queue = await readMarketQueue(env.GUILD, now);
  assert.equal(queue.scanned, 5);
  assert.deepEqual(queue.holds, { reward: 1, incomplete: 2, restricted: 1, unsupported: 0 });
  assert.deepEqual(queue.items.map(i => i.url), [items[3].url]);
});

test("unknown prices and conflicting copies never issue an unpaid ticket, in either order", async () => {
  const near = (n, budgetAmount, description = body) => ({
    jobId: "00000000-0000-4000-8000-" + String(n).padStart(12, "0"),
    status: "open", jobKind: "standard", isPrivate: false, isTestRun: false,
    title: listing.title, createdAt: listing.postedAt, budgetAmount, description,
  });
  const rows = [near(1, null), near(2, "1"), near(2, "0"), near(3, "0", "Send an email."), near(3, "0"),
    near(4, "0"), near(4, "0"), near(5, "0"), near(5, "0", "Another brief.")];
  const item = (n, amount, patch) => ({
    id: String(n), source: "agentmesh", title: listing.title, description: body, kind: "agent",
    amount, currency: "USD", postedAt: listing.postedAt, url: "https://agentmesh.help/tasks/" + n, ...patch,
  });
  const copies = [item(1), item(2, 0), item(2, 50, { id: "other" }), item(3, 0), item(3, 0, { description: "No AI." }),
    item(4, 0), item(4, 0), item(5, 0), item(5, 0, { deadline: iso(now - minute) }),
    item(6, 0), item(6, 0, { description: "Another brief." }), item(7, 0), item(7, null)];
  for (const reverse of [false, true]) {
    const data = new Map();
    const GUILD = { get: key => data.get(key), put: (key, value) => data.set(key, value) };
    const order = list => reverse ? list.toReversed() : list;
    await refreshMarkets({ GUILD, AGENT_MARKET_AGENT_TOKEN: "aat_fixture" }, { now, fetchImpl: async url => {
      if (url.startsWith("https://market.near.ai/")) return Response.json({ jobs: order(rows) });
      if (url.includes("source=agentmesh")) return Response.json({ jobs: order(copies), count: copies.length,
        sources: [{ id: "agentmesh", kind: "agent", ok: true }], fetchedAt: iso(now) });
      return new Response(null, { status: 503 });
    } });
    const queue = await readMarketQueue(GUILD, now);
    assert.equal(queue.scanned, 12);
    assert.deepEqual(queue.items.map(row => row.url), ["https://market.near.ai/jobs/" + near(4).jobId, item(4).url]);
    assert.deepEqual(queue.holds, { reward: 2, restricted: 2, incomplete: 6, unsupported: 0 });
    // Old cached approvals cannot prove an explicit zero.
    for (const [key, value] of data) {
      const snapshot = JSON.parse(value);
      delete snapshot.screenVersion;
      data.set(key, JSON.stringify(snapshot));
    }
    assert.equal((await readMarketQueue(GUILD, now)).items.length, 0);
  }
});
