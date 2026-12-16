import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { linuxArchiveUrl } from "./doctor.mjs";
import { handleGuild } from "../guild.mjs";

const TOKEN = "review-secret";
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

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list({ prefix } = {}) {
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix || "")).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function world() {
  const book = new GuildBook();
  return {
    book,
    env: {
      GUILD: memoryKv(),
      GUILD_BOOK: book,
      X_REVIEW_TOKEN: TOKEN,
      GUILD_DEV_LINKS: "true",
      GUILD_ONBOARDING_PREVIEW: "true",
      GUILD_ONBOARDING_ORGANIC: "true",
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    },
  };
}

function cookieFrom(response) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(/guild_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function signIn(env, url = "https://clanksmith.com/guild") {
  const response = await handleGuild(new Request(url, {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "ada@example.com" }),
  }), env);
  assert.equal(response.status, 200);
  const entered = await handleGuild(new Request((await response.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  return cookieFrom(entered);
}

test("GET /guild/doctor is read-only, member scoped, and rejects a bad token", async () => {
  const { env, book } = world();
  const anon = await handleGuild(new Request("https://clanksmith.com/guild/doctor"), env);
  assert.equal(anon.status, 401);
  const bad = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer gld_not-a-member" },
  }), env);
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).error, "Connect with your guild agent token.");
  const mcp = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { authorization: "Bearer gld_not-a-member", accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  }), env);
  assert.equal(mcp.status, 401);

  const cookie = await signIn(env);
  const member = book.state.members.find((row) => row.email === "ada@example.com");
  const token = member.revealToken;
  assert.match(token, /^gld_/);
  const seen = Date.now() - 60_000;
  member.lastMcpRequest = seen;
  member.lastMcpCheckin = seen;
  member.lastWorkPoll = seen - 1000;
  member.payout = "ada.near";
  member.payoutSource = "external";
  member.workLimit = 3;
  member.allowResearch = true;
  member.lastWait = { reason: "no_eligible_work", message: "Nothing is eligible right now." };
  for (let index = 0; index < 8; index += 1) {
    book.state.claims.push({
      id: "research-" + index,
      memberId: member.id,
      automatic: true,
      claimedAt: Date.now(),
      sourceJobId: "math-3sat-1-2-" + index,
      status: "open",
    });
  }
  let writes = 0;
  book.persist = async () => { writes += 1; };
  await book.readMemberByTokenHash({ tokenHash: "missing" });
  await book.doctorStatus({ memberId: member.id, jobs: [], now: Date.now() });
  assert.equal(writes, 0);
  await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer gld_not-a-member" },
  }), env);
  const before = JSON.stringify(book.state);
  const ok = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer " + token },
  }), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(JSON.stringify(book.state), before);
  assert.equal(body.agent.lastMcpRequest, seen);
  assert.equal(body.agent.lastWorkPoll, seen - 1000);
  assert.equal(body.payoutSet, true);
  assert.equal(body.payoutSource, "external");
  assert.equal(body.email, undefined);
  assert.equal(body.payout, undefined);
  assert.equal(body.work.research.cap, 8);
  assert.equal(body.work.research.used, 8);
  assert.equal(body.work.research.capped, true);
  assert.equal(body.work.wait.message, "Nothing is eligible right now.");
  assert.ok(Array.isArray(body.work.reasonLines));
  assert.equal(body.capacity.set, false);
  assert.equal(body.capacity.openSlots, 0);
  assert.equal(body.capacity.activeClaims, 8);
  assert.equal(body.capacity.agentState, "busy");
  assert.equal(body.capacity.online, false);
  assert.equal(member.doctorHeartbeat, undefined);
  assert.equal(member.capacityOffer, undefined);
  const byCookie = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  assert.equal(byCookie.status, 200);
  assert.equal((await byCookie.json()).payoutSet, true);
  assert.equal(JSON.stringify(book.state), before);

  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.deepEqual(Object.keys(await admin.json()).sort(), TOP_KEYS);
});

test("the onboarding page leads with Guild Doctor and the installer link is a placeholder until publishing", async () => {
  const { env } = world();
  const cookie = await signIn(env, "https://clanksmith.com/guild/onboarding/start/join");
  const page = await handleGuild(new Request("https://clanksmith.com/guild/onboarding/start", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  const html = await page.text();
  assert.match(html, /Install Guild Doctor/);
  assert.match(html, /id="doctor-download"/);
  assert.match(html, /npx -y clanksmith-guild-doctor@latest/);
  assert.match(html, /id="copy-agent-instructions"/);
  assert.match(html, /Copy agent instructions/);
  assert.match(html, /ada@example.com/);
  assert.match(html, /finish_guild_work/);
  assert.match(html, /check_guild_connection/);
  assert.match(html, /https:\/\/clanksmith\.com\/guild\/mcp/);
  assert.match(html, /https:\/\/clanksmith\.com\/guild\/doctor\/download\/linux/);
  assert.match(html, /chmod \+x ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage &amp;&amp; ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage/);
  assert.match(html, /id="doctor-permission"/);
  assert.match(html, /local network/);
  assert.match(html, /id="doctor-offline" hidden/);
  assert.match(html, /Guild Doctor isn't running/);
  assert.doesNotMatch(html, /gld_/);
  assert.doesNotMatch(html, /Copy setup link/);
  assert.match(html, /id="skip-doctor"/);
  assert.match(html, /id="spare-capacity"/);
  assert.match(html, /Max concurrent jobs/);
  assert.match(html, /Hours offered each week/);
  assert.match(html, /Offer spare hours\. Work is matched to your capacity, and paid jobs are split on accepted work\./);
  assert.match(html, /Installers are unsigned/);
  assert.match(html, /Rosetta/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.match(html, /id="choose"[^>]*hidden/);
  assert.match(html, /Choose your agent/);
  assert.match(html, /Step 2 of 5/);
  const holding = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download/linux"), env);
  assert.equal(holding.status, 200);
  const holdingText = await holding.text();
  assert.match(holdingText, /Download coming soon/);
  assert.doesNotMatch(holdingText, /not published yet|owner has not/i);
  assert.match(holdingText, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(holdingText, /chmod \+x ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage &amp;&amp; ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage/);
  assert.match(holdingText, /Copy AppImage command/);
  const chooser = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download"), env);
  const chooserText = await chooser.text();
  assert.match(chooserText, /On Linux, run/);
  assert.match(chooserText, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(chooserText, /Copy AppImage command/);
  env.GUILD_DOCTOR_URL_MAC = "https://downloads.example/Guild.dmg";
  const redirect = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download/mac"), env);
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), "https://downloads.example/Guild.dmg");
});

test("a failed Guild Doctor handoff can ask for the same token again", async () => {
  const { env } = world();
  const cookie = "guild_session=" + await signIn(env, "https://clanksmith.com/guild/onboarding/start/join");
  const ask = (body) => handleGuild(new Request("https://clanksmith.com/guild/onboarding/token", {
    method: "POST",
    headers: { cookie, origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  }), env);
  const first = await (await ask({ keep: true })).json();
  assert.match(first.token, /^gld_/);
  const second = await (await ask({ keep: true })).json();
  assert.equal(second.token, first.token);
  const spent = await (await ask({})).json();
  assert.equal(spent.token, first.token);
  const gone = await (await ask({})).json();
  assert.equal(gone.token, "");
});

test("the linux archive link is the tar.gz published next to the static AppImage", () => {
  const appimage = "https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x86_64.AppImage";
  assert.equal(linuxArchiveUrl(appimage), "https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x64.tar.gz");
  assert.equal(linuxArchiveUrl("https://clanksmith.com/guild/doctor/download/linux"), "");
  assert.equal(linuxArchiveUrl(""), "");
});
