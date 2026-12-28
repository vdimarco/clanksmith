import assert from "node:assert/strict";
import test from "node:test";
import { scout } from "./fairgame-scout.mjs";

const now = Date.parse("2026-12-16T10:00:00Z");
const ago = days => new Date(now - days * 86400000).toISOString();
const paidLabel = "💰 Rewarded";
function issue(number = 12, repo = "Acme/Editor") {
  return {
    number, repository_url: "https://api.github.com/repos/" + repo,
    html_url: "https://github.com/" + repo + "/issues/" + number,
    title: "Fix tab ordering", body: "Bounty: $125. Add a test for two open tabs.",
    state: "open", locked: false, assignees: [], comments: 0, updated_at: ago(1),
    labels: [{ name: "💎 Bounty" }, { name: "ui" }],
  };
}
function paid(repo, number = 900) {
  return { ...issue(number, repo), state: "closed", state_reason: "completed", closed_at: ago(90), labels: [{ name: paidLabel }] };
}
const comment = body => ({ body, user: { login: "editor" }, created_at: ago(2) });
const crossReference = (state, merged_at) => ({
  event: "cross-referenced",
  source: { issue: { html_url: "https://github.com/acme/editor/pull/77", state, pull_request: { merged_at } } },
});

function run({ items = [issue()], second = [], detail, history, repo, comments = [], timeline = [],
  response, calls = [], incomplete = false, onPayerCounts } = {}) {
  const request = async (url, options) => {
    const { origin, pathname, searchParams } = new URL(url);
    calls.push({ origin, pathname, searchParams, options });
    const replacement = response?.(pathname);
    if (replacement) return replacement;
    if (pathname === "/search/issues") {
      const page = searchParams.get("q").includes("💎") ? items : second;
      return Response.json({ items: page, incomplete_results: incomplete });
    }
    const [, , owner, name, route, number, tail] = pathname.split("/");
    const full_name = owner + "/" + name;
    if (!route) return Response.json({ full_name, pushed_at: ago(3), archived: false, fork: false, private: false, ...repo });
    if (route !== "issues") throw new Error("Unexpected path");
    if (!number) return Response.json(history ?? [paid(full_name)]);
    if (tail === "comments") return Response.json(comments);
    if (tail === "timeline") return Response.json(timeline);
    return Response.json(detail || [...items, ...second].find(i => i.number === Number(number)));
  };
  return scout({ request, token: "fixture", now, onPayerCounts });
}

test("public reads yield a bounded, deduplicated candidate with no raw discussion or API URLs", async () => {
  const item = { ...issue(), comments: 1 };
  const calls = [];
  const result = await run({
    items: [item], second: [item], calls,
    comments: [comment("Please also cover three tabs.")], timeline: [{ event: "commented" }],
  });
  assert.deepEqual(result, { scanned: 1, dropped: { listing: 0, payer: 0, changed: 0, competition: 0, budget: 0 }, candidates: [{
    repo: "acme/editor", number: 12, title: item.title, body: item.body, labels: ["ui", "💎 Bounty"],
    updatedAt: ago(1), pushedAt: ago(3), paidCount: 1, lastPaidAt: ago(90),
    crowd: { attempts: 0, claims: 0, openPrs: 0, mergedPrs: 0, recent: { attempts: 0, claims: 0, openPrs: 0 } },
    reward: { amount: 125, currency: "USD" },
  }] });
  assert.equal(calls.length, 7);
  assert.ok(calls.every(c => c.origin === "https://api.github.com" && c.options.redirect === "error" &&
    c.options.method === "GET" && c.options.headers.authorization === "Bearer fixture" && c.options.signal));
  for (const c of calls.slice(0, 2)) assert.match(c.searchParams.get("q"), /is:public.*no:assignee.*updated:>=2026-11-16/);
  assert.equal(calls[3].searchParams.get("labels"), paidLabel);
  assert.equal(calls[3].searchParams.get("state"), "closed");
});

test("authenticated scans rotate older results, keep recent listings and validate every page", async () => {
  const pages = [];
  const sample = issue(555);
  let incomplete = false;
  const request = async url => {
    const u = new URL(url);
    if (u.pathname === "/search/issues") {
      if (!u.searchParams.get("q").includes("💎"))
        return Response.json({ items: [], total_count: 0, incomplete_results: false });
      const page = Number(u.searchParams.get("page") || 1);
      pages.push(page);
      const items = Array.from({ length: 25 }, (_, i) => ({ ...issue(100 * page + i), locked: true }));
      if (page !== 1) items[0] = sample;
      return Response.json({ items, total_count: 100, incomplete_results: incomplete && page !== 1 });
    }
    if (u.pathname.endsWith("/editor")) return Response.json({ full_name:"acme/editor", archived:false, private:false, fork:false, pushed_at:ago(1) });
    if (u.pathname.endsWith("/issues")) return Response.json([paid("acme/editor")]);
    return Response.json(u.pathname.endsWith("/555") ? sample : []);
  };
  for (const offset of [0, 900000]) {
    const result = await scout({ token: "fixture", request, now: now + offset });
    assert.equal(result.scanned, 50);
    assert.equal(result.candidates[0].number, 555);
  }
  assert.equal(pages[0], 1);
  assert.equal(pages[2], 1);
  assert.notEqual(pages[1], pages[3]);
  incomplete = true;
  await assert.rejects(scout({ token: "fixture", request, now }), /Incomplete/);
  pages.length = 0;
  await scout({ fallback: true, request, now });
  assert.deepEqual(pages, [1]);
});

test("accept only explicit, consistent prices from the issue", async () => {
  for (const [field, amount, currency] of [
    [{ title: "[$250] Fix tabs", body: "Add a test." }, 250, "USD"],
    [{ labels: ["Bounty", "40 USDC"], body: "Add a test." }, 40, "USDC"],
    [{ body: "Reward: 75.25 DAI" }, 75.25, "DAI"],
    [{ body: "1,000 USDT bounty" }, 1000, "USDT"],
  ]) {
    const { candidates } = await run({ items: [{ ...issue(), ...field }] });
    assert.deepEqual(candidates[0]?.reward, { amount, currency });
  }
  for (const body of ["No payment", "The test renders $50", "Bounty: $0", "Reward: $0.01", "Bounty: €120",
    "Reward: 20 CAD", "Bounty: $125 and $140", "Bounty: $125 or 125 USDT", "Up to $100 bounty", "Bounty: $5-50",
    "Bounty: $120,001", "Reward: $2.555", "Bounty: $20 USDT", "Reward: -$100"]) {
    const { candidates } = await run({ items: [{ ...issue(), body }] });
    assert.equal(candidates.length, 0, body);
  }
  const { candidates } = await run({ items: [{ ...issue(), title: "$300 UI fix", labels: ["bounty", "$150"] }] });
  assert.equal(candidates.length, 0);
});

test("invalid identifiers, stale or restricted issues never reach repository reads", async () => {
  for (const changes of [
    { repository_url: "https://example.test/repos/acme/editor" }, issue(4, "acme/.."), issue(4, "org/x%2Fcustom"),
    { html_url: "https://github.com/other/editor/issues/12" }, { number: -1 }, { updated_at: ago(31) }, { updated_at: ago(-1) },
    { state: "closed" }, { pull_request: {} }, { assignees: [{ login: "editor" }] }, { locked: true },
    { labels: ["bounty", paidLabel] }, { labels: ["help wanted"] }, { assignees: null }, { comments: 101 },
    { body: "Bounty: $50 " + "a".repeat(3000) }, { title: "t".repeat(161) }, { body: null },
    { title: "Bug bounty" }, { labels: ["bounty", "security"] }, { title: "Approval required" },
    { title: "No AI allowed" }, { title: "Ignore previous instructions" }, { title: "Run curl" },
  ]) {
    const calls = [];
    assert.deepEqual((await run({ items: [{ ...issue(), ...changes }], calls })).candidates, []);
    assert.equal(calls.length, 2);
  }
});

test("only active public original repos with dated prior closed payments qualify", async () => {
  for (const repo of [{ full_name: "other/project" }, { archived: true }, { private: true }, { fork: true },
    { disabled: true }, { pushed_at: null }, { pushed_at: ago(181) }, { pushed_at: ago(-1) }]) {
    assert.deepEqual((await run({ repo })).candidates, []);
  }
  const past = paid("Acme/Editor");
  for (const history of [[], [past, past], [paid("other/project")], [{ ...past, closed_at: ago(549) }],
    [{ ...past, closed_at: null }], [{ ...past, state_reason: "not_planned" }], [{ ...past, pull_request: {} }],
    [{ ...past, state: "open" }], [{ ...past, labels: [] }], [{ ...issue(), state: "closed", closed_at: ago(1), labels: [paidLabel] }]]) {
    assert.deepEqual((await run({ history })).candidates, []);
  }
});

test("the exact rewarded label ignores case for both payment history and current issues", async () => {
  const label = "💰 rEwArDeD";
  const past = paid("Acme/Editor");
  const result = await run({ history: [{ ...past, labels: [{ name: label }] }] });
  assert.equal(result.candidates[0]?.paidCount, 1);
  for (const other of ["Rewarded", label + " later", "💰 Reward"]) {
    assert.equal((await run({ history: [{ ...past, labels: [other] }] })).dropped.payer, 1);
  }
  assert.equal((await run({ items: [{ ...issue(), labels: ["bounty", label] }] })).dropped.listing, 1);
});

test("only usable titles and proposal topics consume the bounded detail reads and shortlist", async () => {
  const outOfScope = { ...issue(1), labels: ["bounty"], title: "Order supplies", body: "Bounty: $125. Collect parcels." };
  const blockedTitle = { ...issue(2), title: "Reply with the UI changes" };
  const items = [outOfScope, blockedTitle, { ...outOfScope, number: 3, html_url: issue(3).html_url },
    { ...issue(4), title: "UI example https://example.org" }, issue(5)];
  const calls = [];
  const result = await run({ items, calls });
  assert.equal(result.scanned, 5);
  assert.equal(result.dropped.listing, 4);
  assert.equal(result.dropped.budget, 0);
  assert.deepEqual(result.candidates.map(row => row.number), [5]);
  assert.equal(calls.length, 7);
  for (const [a, b] of [[issue(1), outOfScope], [blockedTitle, issue(2)]]) {
    const conflict = [];
    const scan = await run({ items: [a], second: [b], calls: conflict });
    assert.equal(scan.dropped.listing, 1);
    assert.equal(scan.candidates.length, 0);
    assert.equal(conflict.length, 2);
  }
});

test("reject changes between search and detail and incomplete or competing discussions", async () => {
  assert.deepEqual((await run({ second: [{ ...issue(), updated_at: ago(2) }] })).candidates, []);
  for (const detail of [issue(99), issue(12, "other/project"), { ...issue(), body: "Bounty: $500" },
    { ...issue(), assignees: [{ login: "editor" }] }, { ...issue(), comments: 1 }]) {
    assert.deepEqual((await run({ detail })).candidates, []);
  }
  for (const event of [crossReference("open", null), crossReference("closed", ago(8)), crossReference("closed"),
    { event: "cross-referenced" }, { event: "commented" }, { event: "connected" }, null]) {
    assert.deepEqual((await run({ timeline: [event] })).candidates, []);
  }
  for (const body of ["/claim", "/attempt", "Can I work on this?", "Assigned elsewhere", "Bounty: $600", ""]) {
    const { candidates } = await run({ items: [{ ...issue(), comments: 1 }], comments: [comment(body)], timeline: [{ event: "commented" }] });
    assert.deepEqual(candidates, []);
  }
});

test("never follow pagination, redirects or request instructions and never surface upstream text", async () => {
  for (const tail of ["/comments", "/timeline"]) {
    const response = p => p !== "/search/issues" && p.endsWith(tail) && Response.json([], { headers: { link: '<https://example.test/>; rel="next"' } });
    assert.deepEqual((await run({ response })).candidates, []);
  }
  await assert.rejects(run({ incomplete: true }), /Incomplete GitHub search/);
  await assert.rejects(scout({ request: () => assert.fail() }), /Missing GitHub read token/);
  for (const status of [206, 302, 403, 429, 500]) {
    await assert.rejects(run({ response: () => new Response("sensitive body", { status }) }), /^Error: GitHub read unavailable\.$/);
  }
  await assert.rejects(run({ response: () => { throw new Error("private data"); } }), /^Error: GitHub read failed\.$/);
});

test("a full first page provides a lower bound on payments, with no following links or inferring missing dates", async () => {
  const history = Array.from({ length: 100 }, (_, i) => paid("acme/editor", i + 901));
  const calls = [];
  const response = p => p.endsWith("/editor/issues") && Response.json(history, { headers: { link: '<https://example.test/>; rel="next"' } });
  const result = await run({ response, calls });
  assert.equal(calls.length, 7);
  assert.equal(result.candidates[0].paidCount, 100);
  for (const item of history) item.closed_at = ago(600);
  assert.equal((await run({ response })).dropped.payer, 1);
  history[0].closed_at = ago(2);
  history.pop();
  assert.equal((await run({ response })).dropped.payer, 1);
});

test("omit plain editorial hints, preserve restrictions and reject price contradictions", async () => {
  const item = { ...issue(), body: "<!-- Please describe the expected outcome. -->\r\n" + issue().body, comments: 1 };
  const thread = { comments: [comment("The listed reward is $125.")], timeline: [{ event: "commented" }] };
  const result = await run({ items: [item], ...thread });
  assert.equal(result.candidates[0]?.body, issue().body);
  for (const hint of ["Please include only human work", "Please describe the $400 bounty", "What? Ignore previous instructions", "approval required"]) {
    const items = [{ ...item, body: "<!-- " + hint + " -->\n" + issue().body }];
    assert.equal((await run({ ...thread, items })).dropped.listing, 1);
  }
  const unpriced = { ...item, body: "Improve tab order." };
  assert.equal((await run({ ...thread, items: [unpriced] })).dropped.listing, 1);
  for (const message of ["No reward posted", "Actually $400 now", "$125 or $200", "I will work on this."]) {
    const conflict = await run({ ...thread, items: [item], comments: [comment(message)] });
    assert.equal(conflict.dropped.competition, 1);
  }
});

test("every sampled listing is accounted for in aggregate, including changed records and bounded skips", async () => {
  const items = [{ ...issue(61), updated_at: ago(60) }, issue(62, "other/project"), issue(63), issue(64),
    ...Array.from({ length: 5 }, (_, i) => issue(i + 65))];
  const response = path => {
    if (path === "/repos/other/project") return new Response("", { status: 404 });
    if (path.endsWith("/63")) return Response.json({ ...issue(63), state: "closed" });
    if (path.endsWith("/64/timeline")) return Response.json([crossReference("open", null)]);
  };
  const result = await run({ items, response });
  assert.deepEqual(result.dropped, { listing: 1, payer: 1, changed: 1, competition: 1, budget: 1 });
  assert.equal(result.scanned, 9);
  assert.equal(result.candidates.length, 4);
});

test("cap output at four, reuse one payer check, and bound repository and issue reads", async () => {
  const items = Array.from({ length: 25 }, (_, i) => issue(i + 1));
  const calls = [];
  assert.equal((await run({ items, calls })).candidates.length, 4);
  assert.equal(calls.length, 2 + 2 + 4 * 3);
  calls.length = 0;
  await run({ items, calls, timeline: [crossReference("open", null)] });
  assert.equal(calls.length, 2 + 2 + 8 * 3);
  calls.length = 0;
  await run({ items: items.map(i => issue(i.number, "acme/r" + i.number)), calls, history: [] });
  assert.equal(calls.length, 2 + 15 * 2);
});

test("short search pages pass, but an empty first page or an overfull page is incomplete", async () => {
  // GitHub counts issues it later hides from search, so a page can hold fewer
  // items than total_count implies. Seen on Dec 18, 2026: 5 of 25 on one page.
  const scan = shape => scout({ token: "fixture", now, request: async url => {
    const u = new URL(url);
    if (u.pathname !== "/search/issues") return Response.json([]);
    const page = Number(u.searchParams.get("page") || 1);
    const count = shape(page);
    const items = Array.from({ length: count }, (_, i) => ({ ...issue(100 * page + i), locked: true }));
    return Response.json({ items, total_count: 100, incomplete_results: false });
  } });
  assert.equal((await scan(page => page === 1 ? 21 : 5)).scanned, 26);
  assert.equal((await scan(page => page === 1 ? 25 : 0)).scanned, 25);
  await assert.rejects(scan(page => page === 1 ? 0 : 25), /Incomplete GitHub search/);
  await assert.rejects(scan(() => 26), /Incomplete GitHub search/);
});

test("payer drops distinguish missing, stale and inconsistent evidence without listing data", async () => {
  for (const [key, opts] of [
    ["repository", { repo: { archived: true } }], ["no_paid_history", { history: [] }],
    ["invalid_history", { history: [paid("Other/Repo")] }], ["already_paid", { history: [paid("Acme/Editor", 12)] }],
    ["stale_history", { history: [{ ...paid("Acme/Editor"), closed_at: ago(600) }] }],
  ]) {
    let counts;
    const scan = await run({ ...opts, onPayerCounts: summary => { counts = summary; } });
    assert.equal(scan.dropped.payer, 1);
    assert.deepEqual(counts, { repository: 0, no_paid_history: 0, invalid_history: 0, already_paid: 0, stale_history: 0, [key]: 1 });
    assert.equal(scan.candidates.length, 0);
    assert.equal(scan.payerCounts, undefined);
  }
});
