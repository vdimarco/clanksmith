import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";

const TOKEN = "review-secret";
const DAY = 24 * 60 * 60 * 1000;

const PAGES = [
  ["/guild/admin", "Overview"],
  ["/guild/admin/members", "Members"],
  ["/guild/admin/claims", "Claims"],
  ["/guild/admin/leads", "Leads"],
  ["/guild/admin/ledger", "Ledger"],
  ["/guild/admin/attribution", "Ads"],
  ["/guild/admin/outcomes", "Outcomes"],
  ["/guild/admin/settings", "Settings"],
];

const TOP_KEYS = [
  "adsReportingConfigured",
  "attribution",
  "claims",
  "closedJobs",
  "commissions",
  "ledger",
  "members",
  "outcomes",
  "overview",
  "settings",
];

const MEMBER_KEYS = [
  "agent",
  "createdAt",
  "email",
  "handle",
  "id",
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
  const now = Date.now();
  const newer = new Date(now - 60 * 60 * 1000).toISOString();
  const older = new Date(now - 3 * DAY).toISOString();
  book.state.members.push({
    id: "new",
    email: "new.member@example.com",
    handle: "newbie",
    skills: "code",
    agent: "codex",
    payout: "",
    payoutSource: "",
    status: "pending",
    createdAt: newer,
    updatedAt: newer,
    utmSource: "chatgpt",
    utmMedium: "paid",
    utmCampaign: "guild_d",
    utmContent: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
    funnel: {
      requested: now - 60 * 60 * 1000,
      utm: {
        source: "chatgpt",
        medium: "paid",
        campaign: "guild_d",
        content: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
      },
      ad: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
      paid: true,
      events: {},
    },
  }, {
    id: "old",
    email: "older.member@example.com",
    handle: "older",
    skills: "code",
    agent: "claude-code",
    payout: "older.near",
    payoutSource: "external",
    status: "active",
    createdAt: older,
    updatedAt: older,
    workerKey: "paired",
    funnel: {
      verified: now - 3 * DAY,
      agent_added: now - 2 * DAY,
      utm: { source: "newsletter", medium: "email", campaign: "spring", content: "" },
      events: {},
    },
  });
  book.state.claims.push({
    id: "c-open",
    status: "open",
    memberId: "old",
    handle: "older",
    title: "Open sample claim",
    jobId: "draft-sample",
    claimedAt: now - 60 * 60 * 1000,
    expiresAt: now + DAY,
  });
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  return { book, env };
}

test("GET /guild/admin JSON shape stays the same for format=json and Accept", async () => {
  const { env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  const byFormat = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env);
  const byAccept = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { ...headers, accept: "application/json" },
  }), env);
  assert.equal(byFormat.status, 200);
  assert.equal(byAccept.status, 200);
  assert.match(byFormat.headers.get("content-type"), /application\/json/);
  assert.match(byAccept.headers.get("content-type"), /application\/json/);
  const formatBody = await byFormat.json();
  const acceptBody = await byAccept.json();
  assert.deepEqual(Object.keys(formatBody).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(acceptBody).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(formatBody.settings).sort(), ["guildBps", "memberBps"]);
  assert.deepEqual(Object.keys(formatBody.outcomes).sort(), ["paid", "paidUsdTotal", "pending", "rejected"]);
  const member = formatBody.members.find((row) => row.id === "new");
  assert.deepEqual(Object.keys(member).sort(), MEMBER_KEYS);
  assert.equal(member.email, "new.member@example.com");
  assert.equal(member.source, undefined);
  assert.equal(member.ad, undefined);
  assert.equal(member.agentConnected, undefined);
  assert.equal(formatBody.signups, undefined);
  assert.equal(JSON.stringify(member).includes("Autopilot"), false);
  assert.equal(JSON.stringify(member).includes("guild_d"), false);
  assert.equal(JSON.stringify(formatBody).includes(TOKEN), false);
  assert.deepEqual(shape(formatBody), shape(acceptBody));

  const html = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers }), env);
  assert.match(html.headers.get("content-type"), /text\/html/);
  const again = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env);
  const after = await again.json();
  assert.deepEqual(Object.keys(after).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(after.members.find((row) => row.id === "new")).sort(), MEMBER_KEYS);
  assert.deepEqual(shape(after), shape(formatBody));
});

test("admin subpages keep the same refusal as /guild/admin", async () => {
  const closedEnv = { GUILD_BOOK: new GuildBook() };
  const open = world().env;
  for (const [path] of PAGES) {
    if (path === "/guild/admin") continue;
    for (const [env, init] of [
      [closedEnv, undefined],
      [open, { headers: { authorization: "Bearer wrong" } }],
      [open, undefined],
    ]) {
      const denied = await handleGuild(new Request("https://clanksmith.com" + path, init), env);
      const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin", init), env);
      assert.equal(denied.status, admin.status, path);
      assert.equal(denied.headers.get("content-type"), admin.headers.get("content-type"), path);
      assert.equal(await denied.text(), await admin.text(), path);
    }
    const query = await handleGuild(new Request("https://clanksmith.com" + path + "?access_token=" + TOKEN), open);
    const adminQuery = await handleGuild(new Request("https://clanksmith.com/guild/admin?access_token=" + TOKEN), open);
    assert.equal(query.status, 401);
    assert.equal(query.status, adminQuery.status);
    assert.equal(await query.text(), await adminQuery.text());
  }
});

test("each admin subpage is a deep link with the same nav", async () => {
  const { env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  for (const [path, label] of PAGES) {
    const page = await handleGuild(new Request("https://clanksmith.com" + path, { headers }), env);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const html = await page.text();
    assert.match(html, /aria-label="Guild admin"/);
    assert.match(html, new RegExp(`aria-current="page">${label}`));
    assert.match(html, /href="\/guild\/admin\/members"/);
    assert.match(html, /min-height:44px/);
    assert.match(html, /@media \(max-width:760px\)/);
    assert.equal(html.includes(TOKEN), false);
    assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
    const asJson = await handleGuild(new Request("https://clanksmith.com" + path + "?format=json", {
      headers: { ...headers, accept: "application/json" },
    }), env);
    if (path === "/guild/admin") {
      assert.match(asJson.headers.get("content-type"), /application\/json/);
    } else {
      assert.match(asJson.headers.get("content-type"), /text\/html/, path);
    }
  }
  const unknown = await handleGuild(new Request("https://clanksmith.com/guild/admin/not-a-page", { headers }), env);
  assert.equal(unknown, null);
});

test("members lists newest signups first with a new badge and attribution", async () => {
  const { env } = world();
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const html = await page.text();
  const newbie = html.indexOf("new.member@example.com");
  const older = html.indexOf("older.member@example.com");
  assert.ok(newbie >= 0 && older > newbie);
  const fresh = html.slice(html.lastIndexOf("<article", newbie), older);
  assert.match(fresh, /flag">New</);
  assert.match(fresh, /Not verified/);
  assert.match(fresh, /Source chatgpt/);
  assert.match(fresh, /Campaign guild_d/);
  assert.match(fresh, /Ad Autopilot/);
  assert.match(fresh, /Agent connected: no/);
  assert.match(fresh, /newbie/);
  const aged = html.slice(older, html.indexOf('id="working-members"'));
  assert.doesNotMatch(aged, /flag">New</);
  assert.match(aged, /Verified/);
  assert.match(aged, /Source newsletter/);
  assert.match(aged, /Campaign spring/);
  assert.match(aged, /Agent connected: yes/);
  const home = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const overview = await home.text();
  assert.match(overview, /<b>2<\/b>Members/);
  assert.match(overview, /<b>1<\/b>New in 24 hours/);
  assert.match(overview, /<b>2<\/b>New in 7 days/);
  assert.match(overview, /<b>1<\/b>Open claims/);
  assert.match(overview, /href="\/guild\/admin\/members"/);
  assert.match(overview, /Open new signups/);
});

test("settings GET is the cut form and POST still saves the split", async () => {
  const { book, env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/settings", { headers }), env);
  const html = await page.text();
  assert.match(html, /name="member_percent"/);
  assert.match(html, /action="\/guild\/admin\/settings"/);
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/settings", {
    method: "POST",
    headers: { ...headers, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ member_percent: 70 }),
  }), env);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).memberBps, 7000);
  assert.equal(book.state.settings.memberBps, 7000);
});

function shape(value) {
  if (Array.isArray(value)) return value.length ? ["array", shape(value[0])] : ["array"];
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])]));
  }
  return typeof value;
}
