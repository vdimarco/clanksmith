import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleGuild } from "./guild.mjs";
import { handleRequest } from "./site.mjs";

const TOKEN = "super-secret-review-token";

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
      const keys = [...store.keys()].filter((name) => !prefix || name.startsWith(prefix)).sort();
      return { keys: keys.map((name) => ({ name })), list_complete: true };
    },
  };
}

function env(extra = {}) {
  return { GUILD_SIGNUPS: memoryKv(), X_REVIEW_TOKEN: TOKEN, ...extra };
}

async function post(kv, body, headers = {}) {
  return handleGuild(new Request("https://clanksmith.com/guild?utm_source=url-source", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "cf-connecting-ip": "203.0.113.8", ...headers },
    body: JSON.stringify(body),
  }), { GUILD_SIGNUPS: kv, X_REVIEW_TOKEN: TOKEN });
}

async function exported(kv, headers = {}, format = "") {
  const query = format ? "?format=" + format : "";
  return handleGuild(new Request("https://clanksmith.com/guild/signups" + query, { headers }), {
    GUILD_SIGNUPS: kv,
    X_REVIEW_TOKEN: TOKEN,
  });
}

test("a signup stores the email, agent, handle, and campaign fields", async () => {
  const kv = memoryKv();
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const response = await post(kv, {
      email: " Ada@Example.com ",
      agent: "claude-code",
      handle: "@Ada_Codes",
      utm_source: "chatgpt",
      utm_medium: "paid",
      utm_campaign: "guild",
      utm_content: "headline",
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const review = await exported(kv, { authorization: "Bearer " + TOKEN });
    const { signups } = await review.json();
    assert.equal(signups.length, 1);
    assert.equal(signups[0].email, "ada@example.com");
    assert.equal(signups[0].agent, "claude-code");
    assert.equal(signups[0].handle, "Ada_Codes");
    assert.equal(signups[0].utm_source, "chatgpt");
    assert.equal(signups[0].utm_medium, "paid");
    assert.equal(signups[0].utm_campaign, "guild");
    assert.equal(signups[0].utm_content, "headline");
    assert.match(signups[0].createdAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(lines.some((line) => line.includes("ada@example.com") || line.includes(TOKEN)), false);
  } finally {
    console.log = original;
  }
});

test("campaign fields fall back to the page URL and the referrer", async () => {
  const kv = memoryKv();
  const fromReferer = await handleGuild(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      referer: "https://clanksmith.com/guild?utm_source=chatgpt&utm_medium=cpc&utm_campaign=may&utm_content=ad-1",
      "cf-connecting-ip": "203.0.113.9",
    },
    body: "email=bee@example.com&agent=other",
  }), { GUILD_SIGNUPS: kv });
  assert.equal(fromReferer.status, 303);
  assert.equal(fromReferer.headers.get("location"), "/guild/joined");
  const fromUrl = await handleGuild(new Request("https://clanksmith.com/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=fall&utm_content=card", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "cf-connecting-ip": "203.0.113.10" },
    body: JSON.stringify({ email: "cee@example.com", agent: "codex" }),
  }), { GUILD_SIGNUPS: kv });
  assert.equal(fromUrl.status, 200);
  const { signups } = await (await exported(kv, { authorization: "Bearer " + TOKEN })).json();
  const bee = signups.find((row) => row.email === "bee@example.com");
  const cee = signups.find((row) => row.email === "cee@example.com");
  assert.equal(bee.utm_source, "chatgpt");
  assert.equal(bee.utm_medium, "cpc");
  assert.equal(bee.utm_campaign, "may");
  assert.equal(bee.utm_content, "ad-1");
  assert.equal(bee.handle, "");
  assert.equal(cee.utm_campaign, "fall");
  assert.equal(cee.agent, "codex");
});

test("the same email updates the row instead of adding another", async () => {
  const kv = memoryKv();
  await post(kv, { email: "ada@example.com", agent: "codex", handle: "ada" });
  await post(kv, { email: "ada@example.com", agent: "claude-code", handle: "ada-gh" });
  const { signups } = await (await exported(kv, { authorization: "Bearer " + TOKEN })).json();
  assert.equal(signups.length, 1);
  assert.equal(signups[0].agent, "claude-code");
  assert.equal(signups[0].handle, "ada-gh");
});

test("validation, the honeypot, and the rate limit do not save a bad row", async () => {
  const kv = memoryKv();
  const badEmail = await post(kv, { email: "not-an-email", agent: "codex" });
  assert.equal(badEmail.status, 400);
  assert.equal((await badEmail.json()).message, "Enter a valid email.");
  const badAgent = await post(kv, { email: "ada@example.com", agent: "shared-pool" });
  assert.equal(badAgent.status, 400);
  const badHandle = await post(kv, { email: "ada@example.com", agent: "other", handle: "has spaces" });
  assert.equal(badHandle.status, 400);
  const bot = await post(kv, { email: "bot@example.com", agent: "codex", company: "acme" });
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { ok: true });
  for (let i = 0; i < 5; i++) {
    const ok = await post(kv, { email: "ada" + i + "@example.com", agent: "other" }, { "cf-connecting-ip": "198.51.100.20" });
    assert.equal(ok.status, 200);
  }
  const limited = await post(kv, { email: "limited@example.com", agent: "other" }, { "cf-connecting-ip": "198.51.100.20" });
  assert.equal(limited.status, 429);
  const { signups } = await (await exported(kv, { authorization: "Bearer " + TOKEN })).json();
  assert.equal(signups.some((row) => row.email === "bot@example.com" || row.email === "limited@example.com" || row.email === "not-an-email"), false);
  assert.equal(signups.length, 5);
});

test("export stays closed without the review token and can download a csv", async () => {
  const kv = memoryKv();
  await post(kv, { email: "ada@example.com", agent: "claude-code", utm_source: "@sheet" });
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  try {
    const closed = await handleGuild(new Request("https://clanksmith.com/guild/signups"), { GUILD_SIGNUPS: kv });
    assert.equal(closed.status, 404);
    assert.equal(JSON.stringify(await closed.json()).includes(TOKEN), false);
    const denied = await exported(kv, { authorization: "Bearer wrong-token" });
    assert.equal(denied.status, 401);
    const missing = await handleGuild(new Request("https://clanksmith.com/guild/signups", {
      headers: { authorization: "Bearer " + TOKEN },
    }), { X_REVIEW_TOKEN: TOKEN });
    assert.equal(missing.status, 503);
    const csv = await exported(kv, { authorization: "Bearer " + TOKEN }, "csv");
    const text = await csv.text();
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.match(text, /email,agent/);
    assert.match(text, /ada@example.com/);
    assert.match(text, /"'@sheet"/);
    assert.equal(text.includes(TOKEN), false);
    assert.equal(lines.some((line) => line.includes(TOKEN) || line.includes("ada@example.com")), false);
  } finally {
    console.log = original;
  }
});

test("the worker serves the page, posts the form, and keeps the token off the asset path", async () => {
  let assets = 0;
  const kv = memoryKv();
  const base = {
    GUILD_SIGNUPS: kv,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: {
      fetch() {
        assets += 1;
        return new Response("guild-page", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
      },
    },
  };
  const page = await handleRequest(new Request("https://clanksmith.com/guild"), base);
  assert.equal(page.status, 200);
  assert.equal(await page.text(), "guild-page");
  assert.match(page.headers.get("content-security-policy"), /form-action 'self' https:\/\/x\.com/);
  assert.equal(assets, 1);
  const saved = await handleRequest(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", origin: "https://clanksmith.com" },
    body: JSON.stringify({ email: "ada@example.com", agent: "codex", utm_source: "chatgpt" }),
  }), base);
  assert.equal(saved.status, 200);
  assert.equal(assets, 1);
  const foreign = await handleRequest(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ email: "ada@example.com", agent: "codex" }),
  }), base);
  assert.equal(foreign.status, 403);
  const review = await handleRequest(new Request("https://clanksmith.com/guild/signups", {
    headers: { authorization: "Bearer " + TOKEN },
  }), base);
  const body = await review.text();
  assert.equal(review.status, 200);
  assert.match(body, /ada@example.com/);
  assert.equal(body.includes(TOKEN), false);
  assert.equal(assets, 1);
  const jobs = await handleRequest(new Request("https://clanksmith.com/jobs"), base);
  assert.match(await jobs.text(), /href="\/guild"/);
});

test("the guild page says the offer plainly and does not promise income", () => {
  const html = readFileSync(new URL("../site/guild/index.html", import.meta.url), "utf8");
  const home = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  const joined = readFileSync(new URL("../site/guild/joined/index.html", import.meta.url), "utf8");
  for (const file of [html, joined]) assert.doesNotMatch(file, /\u2013|\u2014/);
  assert.match(html, /Put your unused Claude or Codex subscription/);
  assert.match(html, /to work/);
  assert.match(html, /Do I share my account\?/);
  assert.match(html, /How are payouts split\?/);
  assert.match(html, /When do I get paid\?/);
  assert.match(html, /Example only/);
  assert.match(html, /never shared or pooled/);
  assert.match(html, /href="\/jobs"/);
  assert.match(html, /https:\/\/x\.com\/clanksmith/);
  assert.match(html, /property="og:image"/);
  assert.match(html, /name="company"/);
  assert.doesNotMatch(html, /guaranteed income|you will earn|passive income/i);
  assert.match(home, /href="\/guild"/);
  assert.match(joined, /You're on the list/);
  const og = readFileSync(new URL("../site/guild/og.png", import.meta.url));
  assert.equal(og.readUInt32BE(16), 1200);
  assert.equal(og.readUInt32BE(20), 630);
});
