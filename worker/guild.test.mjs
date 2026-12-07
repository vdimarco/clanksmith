import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GUILD_RATE_LIMIT, handleGuild, listSignups } from "./guild.mjs";
import { handleRequest } from "./site.mjs";

const TOKEN = "review-secret";

function memoryKv() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async list({ prefix } = {}) {
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix || "")).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function post(kv, fields, extra = {}) {
  return handleGuild(new Request(extra.url || "https://clanksmith.com/guild", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      ...extra.headers,
    },
    body: new URLSearchParams(fields).toString(),
  }), { GUILD: kv, ...extra.env });
}

test("the guild page states the offer without promising income", () => {
  const html = readFileSync(new URL("../site/guild/index.html", import.meta.url), "utf8");
  assert.match(html, /Make your Claude or Codex subscription <span class="hot">pay for itself<\/span>/);
  assert.match(html, /Join the Clanksmith guild\. Your agent works on real paid jobs, and you get a share of the payout\./);
  assert.match(html, /Accounts are never shared or pooled/);
  assert.match(html, /Clanksmith finds and wins paid jobs and bounties/);
  assert.match(html, /splits them into pieces/);
  assert.match(html, /When a job pays, members split the payout based on accepted work/);
  assert.match(html, /Do I share my account\?/);
  assert.match(html, /Your agent runs on your own subscription/);
  assert.match(html, /How are payouts split\?/);
  assert.match(html, /By accepted work/);
  assert.match(html, /When do I get paid\?/);
  assert.match(html, /When the job pays/);
  assert.match(html, /class="st">Example</);
  assert.match(html, /does not promise work, earnings, or income/);
  assert.match(html, /href="\/jobs"/);
  assert.match(html, /https:\/\/x\.com\/clanksmith/);
  assert.match(html, /property="og:url" content="https:\/\/clanksmith\.com\/guild"/);
  assert.match(html, /property="og:title" content="Make your Claude or Codex subscription pay for itself"/);
  assert.match(html, /property="og:image" content="https:\/\/clanksmith\.com\/og\.jpg"/);
  assert.match(html, /name="email"/);
  assert.match(html, /value="claude-code"/);
  assert.match(html, /value="codex"/);
  assert.match(html, /value="other"/);
  assert.match(html, /name="handle"/);
  assert.match(html, /name="guild_hp"/);
  assert.match(html, /name="utm_source"/);
  assert.match(html, /id="guild-success"/);
  assert.match(html, /src="\/guild\.js"/);
  assert.doesNotMatch(html, /guaranteed/i);
  assert.equal(html.includes("\u2014"), false);
  assert.equal(html.includes("\u2013"), false);
  const home = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  assert.match(home, /<a class="nav-guild" href="\/guild">Guild <span class="new">New<\/span><\/a>/);
  assert.match(home, /Make your Claude or Codex subscription <span>pay for itself<\/span>/);
  assert.match(home, /Join the guild\. Your agent works paid jobs on your own plan, and you split the payout\./);
  assert.match(home, /<a class="btn" href="\/guild">Join the guild<\/a>/);
  assert.doesNotMatch(home, /guild_cta_click|onclick=/);
  assert.equal(home.includes("\u2014"), false);
  assert.equal(home.includes("\u2013"), false);
  const script = readFileSync(new URL("../site/guild.js", import.meta.url), "utf8");
  assert.match(script, /utm_source/);
  assert.match(script, /accept: "application\/json"/);
  assert.equal(script.includes("\u2014"), false);
});

test("a signup stores the agent, handle, and campaign fields", async () => {
  const kv = memoryKv();
  const lines = [];
  const write = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const response = await post(kv, {
      email: "Builder@Example.com",
      agent: "claude code",
      handle: "@builder_1",
      utm_source: "chatgpt",
      utm_medium: "cpc",
      utm_campaign: "guild-launch",
      utm_content: "ad-1",
    }, { url: "https://clanksmith.com/guild?utm_source=ignored" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  } finally {
    console.log = write;
  }
  const signups = await listSignups(kv);
  assert.equal(signups.length, 1);
  assert.equal(signups[0].email, "builder@example.com");
  assert.equal(signups[0].agent, "claude-code");
  assert.equal(signups[0].handle, "builder_1");
  assert.equal(signups[0].utmSource, "chatgpt");
  assert.equal(signups[0].utmMedium, "cpc");
  assert.equal(signups[0].utmCampaign, "guild-launch");
  assert.equal(signups[0].utmContent, "ad-1");
  assert.equal(lines.some((line) => line.includes("builder@example.com") || line.includes(TOKEN)), false);
  assert.match(lines.join("\n"), /"result":"stored"/);

  const again = await post(kv, { email: "builder@example.com", agent: "codex" });
  assert.equal(again.status, 200);
  const updated = await listSignups(kv);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, signups[0].id);
  assert.equal(updated[0].agent, "codex");
  assert.equal(updated[0].handle, "builder_1");
  assert.equal(updated[0].utmSource, "chatgpt");
  assert.equal(updated[0].createdAt, signups[0].createdAt);
});

test("campaign fields come from the url or the referer when the body omits them", async () => {
  const fromUrl = memoryKv();
  await post(fromUrl, { email: "url@example.com", agent: "other" }, {
    url: "https://clanksmith.com/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=spring&utm_content=card",
  });
  const urlRow = (await listSignups(fromUrl))[0];
  assert.equal(urlRow.utmSource, "chatgpt");
  assert.equal(urlRow.utmMedium, "paid");
  assert.equal(urlRow.utmCampaign, "spring");
  assert.equal(urlRow.utmContent, "card");

  const fromReferer = memoryKv();
  await post(fromReferer, { email: "ref@example.com", agent: "codex" }, {
    headers: { referer: "https://clanksmith.com/guild?utm_source=chatgpt&utm_medium=cpc&utm_campaign=board&utm_content=bio" },
  });
  const refererRow = (await listSignups(fromReferer))[0];
  assert.equal(refererRow.utmSource, "chatgpt");
  assert.equal(refererRow.utmCampaign, "board");
  assert.equal(refererRow.utmContent, "bio");
});

test("bad input, a filled honeypot, and a foreign origin do not store a signup", async () => {
  const kv = memoryKv();
  const bad = await post(kv, { email: "not-an-email", agent: "codex" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "Enter a valid email.");
  const agent = await post(kv, { email: "a@example.com", agent: "gemini" });
  assert.equal(agent.status, 400);
  const handle = await post(kv, { email: "a@example.com", agent: "codex", handle: "has spaces" });
  assert.equal(handle.status, 400);
  const bot = await post(kv, { email: "bot@example.com", agent: "codex", guild_hp: "filled" });
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { ok: true });
  const foreign = await post(kv, { email: "a@example.com", agent: "codex" }, {
    headers: { origin: "https://evil.example" },
  });
  assert.equal(foreign.status, 403);
  assert.equal((await listSignups(kv)).length, 0);

  const page = await post(kv, { email: "html@example.com", agent: "codex" }, {
    headers: { accept: "text/html" },
  });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(await page.text(), /You're on the list\./);
  assert.equal(page.headers.get("cache-control"), "no-store");
});

test("the same network can only submit a limited number of times an hour", async () => {
  const kv = memoryKv();
  for (let i = 0; i < GUILD_RATE_LIMIT; i++) {
    const response = await post(kv, { email: `person${i}@example.com`, agent: "other" });
    assert.equal(response.status, 200);
  }
  const blocked = await post(kv, { email: "late@example.com", agent: "other" });
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /Wait an hour/);
  assert.equal((await listSignups(kv)).length, GUILD_RATE_LIMIT);
});

test("the owner export reuses the review token and stays closed without it", async () => {
  const kv = memoryKv();
  await post(kv, { email: "owner@example.com", agent: "claude-code", handle: "owner" });
  const closed = await handleGuild(new Request("https://clanksmith.com/guild/signups"), { GUILD: kv });
  assert.equal(closed.status, 404);
  const missing = await handleGuild(new Request("https://clanksmith.com/guild/signups", {
    headers: { authorization: "Bearer " + TOKEN },
  }), { GUILD: kv });
  assert.equal(missing.status, 404);
  const wrong = await handleGuild(new Request("https://clanksmith.com/guild/signups", {
    headers: { authorization: "Bearer wrong" },
  }), { GUILD: kv, X_REVIEW_TOKEN: TOKEN });
  assert.equal(wrong.status, 401);
  const query = await handleGuild(new Request("https://clanksmith.com/guild/signups?access_token=" + TOKEN), {
    GUILD: kv,
    X_REVIEW_TOKEN: TOKEN,
  });
  assert.equal(query.status, 401);
  const open = await handleGuild(new Request("https://clanksmith.com/guild/signups/", {
    headers: { authorization: "Bearer " + TOKEN },
  }), { GUILD: kv, X_REVIEW_TOKEN: TOKEN });
  assert.equal(open.status, 200);
  const body = await open.json();
  assert.equal(body.signups.length, 1);
  assert.equal(body.signups[0].email, "owner@example.com");
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
  assert.equal(JSON.stringify(body).includes("rate:"), false);
  const unready = await post(memoryKv(), { email: "a@example.com", agent: "codex" }, { env: { GUILD: undefined } });
  assert.equal(unready.status, 503);
});

test("the worker serves /guild and posts signups without falling through to a static post", async () => {
  const kv = memoryKv();
  let fetched = "";
  let fetches = 0;
  const env = {
    GUILD: kv,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: {
      fetch(request) {
        fetches += 1;
        fetched = new URL(request.url).pathname;
        return new Response("guild page", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      },
    },
  };
  const page = await handleRequest(new Request("https://clanksmith.com/guild?utm_source=chatgpt"), env);
  assert.equal(page.status, 200);
  assert.equal(fetched, "/guild/index.html");
  assert.equal(await page.text(), "guild page");
  assert.match(page.headers.get("content-security-policy"), /form-action 'self' https:\/\/x\.com/);
  assert.equal(page.headers.get("cache-control"), "public, max-age=300");

  fetches = 0;
  const saved = await handleRequest(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ email: "json@example.com", agent: "codex", utm_medium: "cpc" }),
  }), env);
  assert.equal(saved.status, 200);
  assert.equal(fetches, 0);
  assert.equal((await listSignups(kv))[0].utmMedium, "cpc");

  const home = await handleRequest(new Request("https://clanksmith.com/"), env);
  assert.match(home.headers.get("content-security-policy"), /form-action 'self' https:\/\/x\.com/);
  const jobs = await handleRequest(new Request("https://clanksmith.com/jobs"), env);
  assert.match(await jobs.text(), /href="\/guild"/);
  const www = await handleRequest(new Request("https://www.clanksmith.com/guild?utm_source=chatgpt"), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("location"), "https://clanksmith.com/guild?utm_source=chatgpt");
});
