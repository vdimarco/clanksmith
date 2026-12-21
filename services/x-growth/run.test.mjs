import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { budgetStatus, canPost } from "./budget.mjs";
import { engageDue, inEngageWindow, postProblems, torontoHour } from "./engage.mjs";
import { scorePost } from "./rubric.mjs";
import { runGrowth } from "./run.mjs";
import { appendJsonl, readJson, writeJsonAtomic } from "./state.mjs";
import {
  makeLead, payerForGithub, recordSeen, selectNewLeads, survivesSweepFilter,
} from "./sweep.mjs";

const TOKEN = "review-fixture-token";
const BEARER = "bearer-fixture-token";

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "x-growth-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("shared budget allows a post only under 5 per 24h, a 2h gap, and one per run", () => {
  const now = Date.parse("2026-12-21T18:00:00Z");
  const hours = h => ({ ts: new Date(now - h * 3600000).toISOString(), post_id: String(h) });
  assert.equal(canPost([], now), true);
  assert.equal(canPost([hours(1)], now), false);
  assert.equal(budgetStatus([hours(1)], now).reasons.includes("gap"), true);
  assert.equal(canPost([hours(3)], now), true);
  const five = [hours(20), hours(16), hours(12), hours(8), hours(4)];
  assert.equal(canPost(five, now), false);
  assert.equal(budgetStatus(five, now).reasons.includes("daily_limit"), true);
  assert.equal(canPost([hours(25), hours(3)], now), true);
  assert.equal(canPost([], now, { postedThisRun: true }), false);
});

test("engagement runs only between 8 AM and 10 PM Toronto and every 2 hours", () => {
  const morning = Date.parse("2026-12-21T14:00:00Z"); // 9 AM EST
  const night = Date.parse("2026-12-21T04:00:00Z"); // 11 PM EST previous evening? 04:00Z is 11 PM EST on Dec 20
  const late = Date.parse("2026-12-22T03:30:00Z"); // 10:30 PM EST
  assert.equal(torontoHour(morning) >= 8, true);
  assert.equal(inEngageWindow(morning), true);
  assert.equal(inEngageWindow(late), false);
  assert.equal(engageDue({}, morning).due, true);
  assert.equal(engageDue({ last_run_at: "2026-12-21T13:10:00Z" }, morning).due, false);
  assert.equal(engageDue({ last_run_at: "2026-12-21T11:50:00Z" }, morning).due, true);
  assert.equal(engageDue({}, night).due, false);
});

test("rubric keeps a real bounty and drops scam patterns", () => {
  const now = Date.parse("2026-12-21T18:00:00Z");
  const user = {
    followers_count: 12000, created_at: "2020-01-01T00:00:00Z", verified: true,
    name: "Example Labs", description: "protocol team",
  };
  const good = scorePost({
    text: "Open bounty is live: 500 USDC to fix the parser. Submit a PR by Friday. https://github.com/example/parser/issues/12",
    created_at: "2026-12-21T12:00:00Z", user,
  }, { now });
  assert.equal(good.scam, false);
  assert.equal(good.keep, true);
  assert.ok(good.score >= 40);
  const scam = scorePost({
    text: "Giveaway! Follow and repost, drop your wallet, claim now, guaranteed 100x presale",
    created_at: "2026-12-21T12:00:00Z", user,
  }, { now });
  assert.equal(scam.scam, true);
  assert.equal(scam.keep, false);
});

test("sweep filter drops mills, KYC, closed, and weak payers", () => {
  assert.equal(payerForGithub("misakanet/farm", [], "bounty", "")[0], 0);
  const mill = makeLead({
    url: "https://github.com/misakanet/farm/issues/1", title: "farm", reward: "$50",
    kind: "code_bounty", platform: "GitHub", payerScore: 0, payerNote: "mill",
  });
  const kyc = makeLead({
    url: "https://immunefi.com/bug-bounty/acme/information/", title: "Acme bug bounty",
    reward: "up to $10,000", kind: "bug_bounty", platform: "Immunefi", payerScore: 3,
    payerNote: "Immunefi program, KYC required",
  });
  const closed = makeLead({
    url: "https://cantina.xyz/competitions/old", title: "Old contest closed",
    reward: "1000 USDC", kind: "contest", platform: "Cantina", payerScore: 3, payerNote: "closed",
  });
  const weak = makeLead({
    url: "https://github.com/random/repo/issues/2", title: "please fix", reward: "$20",
    kind: "code_bounty", platform: "GitHub", payerScore: 1, payerNote: "unverified",
  });
  const good = makeLead({
    url: "https://github.com/expensify/app/issues/9", title: "Fix login", reward: "$250",
    kind: "code_bounty", platform: "GitHub", payerScore: 3, payerNote: "Expensify",
  });
  assert.equal(survivesSweepFilter(mill), false);
  assert.equal(survivesSweepFilter(kyc), false);
  assert.equal(survivesSweepFilter(closed), false);
  assert.equal(survivesSweepFilter(weak), false);
  assert.equal(survivesSweepFilter(good), true);
});

test("pulse state seeds, then dedupes later finds", () => {
  const rows = [
    makeLead({
      url: "https://github.com/expensify/app/issues/9", title: "Fix login", reward: "$250",
      kind: "code_bounty", platform: "GitHub", payerScore: 3, source: "github_company",
    }),
  ];
  const first = selectNewLeads(rows, null);
  assert.equal(first.seeding, true);
  assert.equal(first.fresh.length, 0);
  const seeded = recordSeen(null, rows, Date.parse("2026-12-21T12:00:00Z"), { seeding: true });
  const again = selectNewLeads(rows, seeded);
  assert.equal(again.seeding, false);
  assert.equal(again.fresh.length, 0);
  const next = selectNewLeads([
    ...rows,
    makeLead({
      url: "https://github.com/expensify/app/issues/10", title: "Fix logout", reward: "$250",
      kind: "code_bounty", platform: "GitHub", payerScore: 3, source: "github_company",
    }),
  ], seeded);
  assert.equal(next.fresh.length, 1);
  assert.equal(next.fresh[0].title, "Fix logout");
});

test("atomic writes persist JSON state", async t => {
  const dir = await tempDir(t);
  const path = join(dir, "pulse-state.json");
  await writeJsonAtomic(path, { seen: { a: 1 } });
  assert.deepEqual(await readJson(path, null), { seen: { a: 1 } });
  const raw = await readFile(path, "utf8");
  assert.match(raw, /"a": 1/);
});

test("verify mode reads review and never imports or posts", async t => {
  const dir = await tempDir(t);
  const calls = [];
  const request = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    if (String(url).includes("/x/review")) return json({ items: [{ id: "held-1", kind: "dm", reason: "refund" }] });
    if (String(url).includes("api.openai.com")) return json({ data: [{ id: "gpt-6.2-sol" }] });
    throw new Error("unexpected " + url);
  };
  const summary = await runGrowth({
    mode: "verify", reviewToken: TOKEN, key: "fixture-key", project: "proj_fixture",
    model: "gpt-6.2-sol", dir, request, now: Date.parse("2026-12-21T18:00:00Z"),
  });
  assert.equal(summary.mode, "verify");
  assert.equal(summary.held_new, 1);
  assert.equal(summary.sweep_imported, 0);
  assert.equal(summary.posted, 0);
  assert.equal(calls.some(call => call.method === "POST"), false);
  assert.equal(await readJson(join(dir, "pulse-state.json"), null), null);
});

function activeWorld({ leads, tweets, held = [], posts = [] } = {}) {
  const calls = [];
  const request = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, method: init.method || "GET", body: init.body, headers: init.headers });
    if (href.includes("/x/review")) return json({ items: held });
    if (href.includes("/guild/admin/import-leads")) {
      const body = JSON.parse(init.body);
      return json({ ok: true, created: body.leads.map((lead, i) => ({ id: "lead-" + i, url: lead.url })), skipped: [], rejected: [] });
    }
    if (href.includes("/x/post")) {
      const body = JSON.parse(init.body);
      posts.push(body);
      return json({ ok: true, id: "9001", url: "https://x.com/i/status/9001" });
    }
    if (href.includes("/mentions") || href.includes("/search/recent")) {
      return json({
        data: tweets || [],
        includes: { users: [{ id: "1", username: "buyer", followers_count: 8000, created_at: "2019-01-01T00:00:00Z", verified: true, name: "Buyer Labs" }] },
        meta: { newest_id: tweets?.[0]?.id || "1" },
      });
    }
    if (href.includes("/users/") && href.includes("/tweets")) return json({ data: [] });
    if (href.includes("api.github.com") || href.includes("opire.dev") || href.includes("bountyhub")
      || href.includes("immunefi") || href.includes("superteam") || href.includes("hackenproof")
      || href.includes("cantina") || href.includes("code4rena") || href.includes("algolia")
      || href.includes("reddit") || href.includes("dailybugbounties")) {
      return json({ items: [], data: [] });
    }
    if (href.includes("api.openai.com/v1/responses")) {
      return json({
        status: "completed",
        output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify({ keep: true, scam: false, reason: "Open paid bounty." }) }] }],
      });
    }
    throw new Error("unexpected " + href);
  };
  return { calls, request, posts, leads };
}

test("first active sweep seeds seen urls and imports nothing", async t => {
  const dir = await tempDir(t);
  const lead = makeLead({
    url: "https://immunefi.com/bug-bounty/acme/information/", title: "Acme bug bounty",
    reward: "up to $10000", currency: "USD", kind: "bug_bounty", platform: "Immunefi",
    payerScore: 3, payerNote: "Immunefi program", source: "fixture",
  });
  const { request, calls } = activeWorld();
  const summary = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request,
    sources: [["fixture", async () => [lead]]], now: Date.parse("2026-12-21T18:00:00Z"), engage: false,
  });
  assert.equal(summary.sweep_seeded, true);
  assert.equal(summary.sweep_imported, 0);
  assert.equal(calls.some(call => call.url.includes("import-leads")), false);
  const state = await readJson(join(dir, "pulse-state.json"), {});
  assert.ok(state.seeded_at);
  assert.ok(state.seen["immunefi.com/bug-bounty/acme/information"]);
});

test("active mode imports surviving sweep leads and records seen urls", async t => {
  const dir = await tempDir(t);
  await writeJsonAtomic(join(dir, "pulse-state.json"), {
    schema: "pulse-v1", seeded_at: "2026-12-20T00:00:00Z", last_run: "2026-12-20T00:00:00Z", seen: {},
  });
  const lead = makeLead({
    url: "https://github.com/expensify/app/issues/44", title: "Fix invoice filter", reward: "$250",
    currency: "USD", kind: "code_bounty", platform: "GitHub", payerScore: 3, payerNote: "Expensify",
    source: "fixture",
  });
  const sources = [["fixture", async () => [lead]]];
  const { request, calls } = activeWorld();
  const summary = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request, sources,
    now: Date.parse("2026-12-21T18:00:00Z"), engage: false,
  });
  assert.equal(summary.sweep_new, 1);
  assert.equal(summary.sweep_imported, 1);
  const imported = calls.find(call => call.url.includes("import-leads"));
  assert.equal(imported.headers.Authorization, "Bearer " + TOKEN);
  assert.match(imported.headers["User-Agent"], /Mozilla/);
  const state = await readJson(join(dir, "pulse-state.json"), {});
  assert.ok(state.seen["github.com/expensify/app/issues/44"]);

  const second = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request, sources,
    now: Date.parse("2026-12-21T19:00:00Z"), engage: false,
  });
  assert.equal(second.sweep_new, 0);
  assert.equal(second.sweep_imported, 0);
});

test("active scan posts at most one lead when the budget has a slot", async t => {
  const dir = await tempDir(t);
  await writeJsonAtomic(join(dir, "pulse-state.json"), {
    schema: "pulse-v1", seeded_at: "2026-12-20T00:00:00Z", last_run: "2026-12-20T00:00:00Z",
    seen: { "example.com/seed": { first_seen: "2026-12-20T00:00:00Z" } },
  });
  const tweets = [{
    id: "111", author_id: "1", created_at: "2026-12-21T16:00:00Z",
    text: "Open bounty is live: 500 USDC to fix the parser. Submit a PR. https://github.com/example/parser/issues/12",
  }];
  const world = activeWorld({ tweets });
  const summary = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request: world.request,
    sources: [["fixture", async () => []]], now: Date.parse("2026-12-21T18:00:00Z"), engage: false,
    key: "fixture-key", model: "gpt-6.2-sol",
  });
  assert.equal(summary.x_reads <= 12, true);
  assert.equal(summary.posted, 1);
  assert.equal(summary.posted_kind, "job_lead");
  assert.equal(world.posts.length, 1);
  assert.equal(world.posts[0].kind, "job_lead");
  assert.equal(postProblems(world.posts[0].text), "");
});

test("job scan skips posting when five posts already landed in 24h", async t => {
  const dir = await tempDir(t);
  await writeJsonAtomic(join(dir, "pulse-state.json"), {
    schema: "pulse-v1", seeded_at: "2026-12-20T00:00:00Z", last_run: "2026-12-20T00:00:00Z", seen: { seeded: {} },
  });
  const now = Date.parse("2026-12-21T18:00:00Z");
  for (const h of [20, 16, 12, 8, 4]) {
    await appendJsonl(join(dir, "post-log.jsonl"), { ts: new Date(now - h * 3600000).toISOString(), post_id: String(h) });
  }
  const tweets = [{
    id: "222", author_id: "1", created_at: "2026-12-21T16:00:00Z",
    text: "Open bounty is live: 500 USDC to fix the parser. Submit a PR. https://github.com/example/parser/issues/12",
  }];
  const world = activeWorld({ tweets });
  const summary = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request: world.request,
    sources: [["fixture", async () => []]], now, engage: false,
  });
  assert.equal(summary.posted, 0);
  assert.equal(world.posts.length, 0);
});

test("engagement does not post when job scan already used the run slot", async t => {
  const dir = await tempDir(t);
  await writeJsonAtomic(join(dir, "pulse-state.json"), {
    schema: "pulse-v1", seeded_at: "2026-12-20T00:00:00Z", last_run: "2026-12-20T00:00:00Z", seen: { seeded: {} },
  });
  const tweets = [{
    id: "333", author_id: "1", created_at: "2026-12-21T16:00:00Z",
    text: "Open bounty is live: 500 USDC to fix the parser. Submit a PR. https://github.com/example/parser/issues/12",
  }];
  const world = activeWorld({ tweets });
  const summary = await runGrowth({
    mode: "active", reviewToken: TOKEN, bearer: BEARER, dir, request: world.request,
    sources: [["fixture", async () => []]],
    now: Date.parse("2026-12-21T18:00:00Z"),
    engage: true,
  });
  assert.equal(summary.posted, 1);
  assert.equal(summary.posted_kind, "job_lead");
  assert.equal(world.posts.length, 1);
});
