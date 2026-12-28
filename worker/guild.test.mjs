import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { satTrial } from "../lib/sat-trial.mjs";
import { exampleProofReceipt } from "./guild/proof.mjs";
import { renderAdmin, renderDashboard, renderMemberDashboard } from "./guild/pages.mjs";
import { GuildBook, eligibilityReason, DRAFT_IDLE_MS, DRAFT_COOLDOWN_MS, CLAIM_EXTEND_MS, PROOF_IDLE_MS } from "./guild/book.mjs";
import { buildGuildOverview } from "./guild/overview.mjs";
import { proofJobs, PROOF_WINDOW_MS } from "./guild/proof.mjs";
import { GUILD_RATE_LIMIT, guildJobs, handleGuild, listSignups, retryPayoutNotes } from "./guild.mjs";
import { handleRequest } from "./site.mjs";

const TOKEN = "review-secret";
const JOB = "x2121989097954697556";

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

function world(extra = {}) {
  const book = extra.book || new GuildBook();
  return {
    book,
    env: {
      GUILD: extra.kv === undefined ? memoryKv() : extra.kv,
      GUILD_BOOK: extra.desk === false ? undefined : book,
      X_REVIEW_TOKEN: extra.token === undefined ? TOKEN : extra.token,
      RESEND_API_KEY: extra.resend === undefined ? "" : extra.resend,
      JOB_FORWARD_FROM: extra.from === undefined ? "" : extra.from,
      GUILD_DEV_LINKS: extra.dev ? "true" : "",
      TURNSTILE_SECRET_KEY: extra.turnstile || "",
      TURNSTILE_SITE_KEY: extra.siteKey || "",
      ASSETS: extra.assets || {
        fetch(request) {
          return new Response("guild page " + new URL(request.url).pathname, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
      },
    },
  };
}

function post(env, fields, extra = {}) {
  return handleGuild(new Request(extra.url || "https://clanksmith.com/guild", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
      ...extra.headers,
    },
    body: new URLSearchParams(fields).toString(),
  }), env);
}

const PERSON = {
  email: "builder@example.com",
  handle: "builder_1",
  skills: "solidity, reviews",
  agent: "claude-code",
  payout: "builder.near",
};

function cookieFrom(response, name) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(new RegExp(name + "=([^;]+)"));
  return match ? decodeURIComponent(match[1]) : "";
}

async function signIn(env, fields = {}) {
  const response = await post(env, { ...PERSON, ...fields });
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const body = await response.json();
  assert.ok(body.devLink);
  const entered = await handleGuild(new Request(body.devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  assert.match(entered.headers.get("location"), /\/guild\?joined=1$/);
  const cookie = cookieFrom(entered, "guild_session");
  assert.ok(cookie);
  return { cookie, devLink: body.devLink };
}

test("the join page offers the guild and does not ask for a waitlist", () => {
  const html = readFileSync(new URL("../site/guild/index.html", import.meta.url), "utf8");
  assert.match(html, /agent capacity/);
  assert.match(html, /Set up my Guild worker/);
  assert.match(html, /unpaid P versus NP research/i);
  assert.match(html, /simulated CAD 100/);
  assert.match(html, /Email my sign-in link/);
  assert.match(html, /name="email"/);
  assert.doesNotMatch(html, /name="(?:handle|skills|payout|agent)"/);
  assert.match(html, /name="guild_hp"/);
  assert.match(html, /id="guild-success"/);
  assert.match(html, /id="guild-check"/);
  assert.match(html, /id="guild-turnstile"/);
  assert.match(html, /src="\/guild\.js"/);
  assert.match(html, />Join the guild</);
  assert.doesNotMatch(html, /waitlist/i);
  assert.doesNotMatch(html, /guaranteed/i);
  assert.equal(html.includes("\u2014"), false);
  assert.equal(html.includes("\u2013"), false);
  const home = readFileSync(new URL("../site/index.html", import.meta.url), "utf8");
  assert.match(home, /<a class="nav-guild" href="\/guild">Guild <span class="new">New<\/span><\/a>/);
  assert.match(home, /<a class="btn" href="\/guild">Join the guild<\/a>/);
  assert.doesNotMatch(home, /waitlist|guild_cta_click|onclick=/i);
  assert.equal(home.includes("\u2014"), false);
  const script = readFileSync(new URL("../site/guild.js", import.meta.url), "utf8");
  assert.match(script, /utm_source/);
  assert.match(script, /accept: "application\/json"/);
  assert.match(script, /guild-check/);
  assert.doesNotMatch(script, /guild-success/);
  assert.equal(script.includes("\u2014"), false);
});

test("a magic link signs a member in and the desk shows the token once", async () => {
  const { env } = world({ dev: true });
  const session = await signIn(env);
  const first = await handleRequest(new Request("https://clanksmith.com/guild?joined=1", {
    headers: { cookie: "guild_session=" + session.cookie },
  }), env);
  const html = await first.text();
  assert.match(html, /Your guild desk/);
  assert.match(html, /id="guild-success"/);
  assert.equal(html.includes('id="guild-success" hidden'), false);
  assert.doesNotMatch(html, /src="\/oaiq\.js"/);
  assert.match(html, /list_guild_jobs, claim_job, submit_work, my_status/);
  assert.match(html, /Your agent picks up eligible jobs/);
  assert.equal(html.includes("\u2014"), false);
  const token = html.match(/id="agent-token">([^<]+)</)[1];
  assert.match(token, /^gld_[A-Za-z0-9_-]+$/);
  const second = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + session.cookie },
  }), env);
  const again = await second.text();
  assert.equal(again.includes(token), false);
  assert.match(again, /id="guild-success" hidden/);
  assert.match(again, /The token is hidden/);
});

test("disabling the paid rollout keeps paid arrivals and returning ad visitors on the original flow", async () => {
  const { env, book } = world({
    dev: true,
    assets: { fetch: () => new Response('<!doctype html><head></head><body><form id="guild-form"></form></body>', {
      headers: { "content-type": "text/html" },
    }) },
  });
  const origin = "https://clanksmith.com";
  const start = "/guild/onboarding/start";
  const get = (path, cookie) => handleRequest(new Request(origin + path, { headers: cookie ? { cookie } : {} }), env);
  env.GUILD_ONBOARDING_PREVIEW = "true";
  assert.match(await (await get("/guild")).text(), /guild-form/);
  env.GUILD_ONBOARDING_ORGANIC = "true";

  const visit = await get("/guild?utm_source=newsletter&utm_medium=email");
  assert.equal(visit.headers.get("location"), origin + start + "?utm_source=newsletter&utm_medium=email");
  const landing = await (await get(start + "?utm_source=newsletter&utm_medium=email")).text();
  assert.match(landing, /Make your Claude or Codex subscription <mark>pay for itself<\/mark>/);
  assert.match(landing, /Bring your own Claude Code or Codex/);
  assert.match(landing, /id="doctor-offer"/);
  assert.match(landing, /action="\/guild\/onboarding\/start\/join"/);
  assert.match(landing, /name="utm_source" value="newsletter"/);
  assert.doesNotMatch(landing, /Onboarding preview|oaiq|posthog/i);

  for (const query of ["?oppref=fixture", "?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d", "?utm_campaign=guild_d"]) {
    const paid = await get("/guild" + query);
    assert.equal(paid.status, 200);
    assert.equal(cookieFrom(paid, "guild_onboarding_paid"), "1");
    const markup = await paid.text();
    assert.match(markup, /guild-form/);
    assert.match(markup, /src="\/oaiq\.js"/);
    assert.doesNotMatch(markup, /guild-onboarding/);
  }
  const paidFallback = await get(start + "?oppref=fixture");
  assert.equal(paidFallback.headers.get("location"), origin + "/guild?oppref=fixture");
  assert.match(await (await get("/guild", "guild_onboarding_paid=1")).text(), /guild-form/);
  assert.match(await (await get("/guild?task=" + JOB)).text(), /guild-form/);
  const standardSession = await signIn(env, { email: "headline@example.com", utm_campaign: "guild_d" });
  assert.match(await (await get("/guild", "guild_session=" + standardSession.cookie)).text(), /data-signup-attribution/);

  const signup = await post(env, { email: "organic@example.com", utm_source: "newsletter", utm_medium: "email" }, { url: origin + start + "/join" });
  const entered = await handleGuild(new Request((await signup.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.headers.get("location"), origin + start);
  const cookie = "guild_session=" + cookieFrom(entered, "guild_session");
  const signedIn = await (await get(start, cookie)).text();
  assert.match(signedIn, /Choose your agent/);
  assert.match(signedIn, /id="one-tap"/);
  assert.match(signedIn, /Add to Cursor/);
  assert.match(signedIn, />Connect Grok Bot</);
  assert.match(signedIn, /grokbot:\/\/app\/v1\/prompt\?text=/);
  const revealed = await post(env, {}, { url: origin + "/guild/onboarding/token", headers: { cookie, "content-type": "application/json" } });
  const tokenBody = await revealed.json();
  assert.match(tokenBody.token, /^gld_/);
  assert.match(tokenBody.cursor, /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install/);
  const config = JSON.parse(Buffer.from(decodeURIComponent(new URL(tokenBody.cursor).searchParams.get("config")), "base64").toString());
  assert.equal(config.headers.Authorization, "Bearer " + tokenBody.token);
  const onboardingJs = readFileSync(new URL("../site/guild-onboarding.js", import.meta.url), "utf8");
  assert.match(onboardingJs, /tap\.href = data\.cursor/);
  assert.match(onboardingJs, /maybeAdvanceFromDoctor/);
  const organic = book.state.members.find(member => member.email === "organic@example.com");
  assert.equal(organic.acquisition.source, "newsletter");
  assert.ok(organic.signupAlerts.requested);
  assert.ok(organic.signupAlerts.verified);
  assert.equal(organic.signupAttribution, undefined);

  const connection = "gwc_" + "a".repeat(64);
  assert.equal((await get("/guild?pair=" + connection, cookie)).headers.get("location"), origin + start + "?pair=" + connection);
  assert.equal((await post(env, { connection }, { url: origin + "/guild/onboarding/pair", headers: { cookie } })).status, 200);
  assert.equal((await (await get("/guild/connections", cookie)).json()).agentAddedEventId, "");
  const desk = await (await get("/guild", cookie)).text();
  assert.match(desk, /Your guild desk/);
  assert.doesNotMatch(desk, /data-signup-attribution|data-agent-added-event-id/);
});

test("paid onboarding preserves campaign attribution and the first signup and agent-added conversions", async () => {
  const { env, book } = world({ dev: true });
  env.GUILD_ONBOARDING_PREVIEW = "true";
  env.GUILD_ONBOARDING_ORGANIC = "true";
  env.GUILD_ONBOARDING_PAID = "true";
  env.POSTHOG_PROJECT_TOKEN = "phc_Test";
  env.POSTHOG_REGION = "us";
  const origin = "https://clanksmith.com";
  const root = "/guild/onboarding";
  const paid = root + "/paid";
  const landingPath = "/guild?oppref=fixture&utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d";
  const get = (path, cookie, method = "GET") =>
    handleRequest(new Request(origin + path, { method, headers: cookie ? { cookie } : {} }), env);
  const landing = await get(landingPath);
  assert.equal(landing.status, 200);
  assert.equal(landing.headers.get("location"), null);
  assert.equal(cookieFrom(landing, "guild_onboarding_paid"), "1");
  const markup = await landing.text();
  assert.match(markup, /Make your Claude or Codex subscription <mark>pay for itself<\/mark>/);
  assert.match(markup, /Bring your own Claude Code or Codex\. Your agent does pieces of paid jobs, Clanksmith checks the work, and the payout is split by accepted work when the job pays\./);
  assert.match(markup, /id="doctor-offer"/);
  assert.match(markup, /Install Guild Doctor, then choose Set up Codex or Set up Claude Code in the app\./);
  assert.match(markup, /Step 1 of 5/);
  assert.match(markup, /data-os="mac"/);
  assert.match(markup, /data-os="windows"/);
  assert.match(markup, /data-os="linux"/);
  assert.match(markup, /npx -y clanksmith-guild-doctor@latest/);
  assert.match(markup, /Installers are unsigned/);
  assert.match(markup, /Paid work depends on availability and sponsor approval/);
  assert.doesNotMatch(markup, /Grok Bot/);
  assert.equal(markup.includes("\u2014") || markup.includes("\u2013"), false);
  assert.match(markup, /action="\/guild\/onboarding\/paid\/join"/);
  assert.match(markup, /name="utm_campaign" value="guild_d"/);
  assert.match(markup, /src="\/oaiq\.js"/);
  assert.doesNotMatch(markup, /data-signup-attribution|data-agent-added-event-id/);
  assert.match(await (await get("/guild", "guild_onboarding_paid=1")).text(), /action="\/guild\/onboarding\/paid\/join"/);
  assert.equal((await get("/guild")).headers.get("location"), origin + root + "/start");

  const signup = await post(env, { email: "paid-new-flow@example.com", utm_source: "chatgpt", utm_medium: "paid", utm_campaign: "guild_d" }, { url: origin + paid + "/join" });
  assert.equal(signup.status, 200);
  const magic = new URL((await signup.json()).devLink);
  const entered = await handleGuild(new Request(magic, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  assert.equal(entered.headers.get("location"), origin + paid);
  const cookie = "guild_session=" + cookieFrom(entered, "guild_session");
  const member = book.state.members.find(member => member.email === "paid-new-flow@example.com");
  assert.equal(member.acquisition.campaign, "guild_d");
  assert.ok(member.signupAlerts.verified);
  assert.equal((await get(paid, cookie, "HEAD")).status, 200);
  assert.doesNotMatch(await (await get(root, cookie)).text(), /data-signup-attribution|oaiq/);
  const verified = await (await get(paid, cookie)).text();
  assert.match(verified, /Choose your agent/);
  assert.match(verified, /name="agent" value="grok">Grok Bot/);
  assert.match(verified, /data-signup-attribution="[^>]*guild_d/);
  assert.doesNotMatch(verified, /src="\/oaiq\.js(?:\?v=\d+)?" data-ph-token=/);
  assert.match(verified, /src="\/guild-onboarding\.js\?v=16"/);
  assert.match(verified, /Step 2 of 5/);
  assert.doesNotMatch(await (await get(paid, cookie)).text(), /data-signup-attribution/);

  const connection = "gwc_" + "b".repeat(64);
  assert.equal((await get("/guild?pair=" + connection, cookie)).headers.get("location"), origin + paid + "?pair=" + connection);
  const status = async () => (await get(root + "/status", cookie)).json();
  assert.equal((await status()).agentAddedEventId, "");
  assert.equal((await post(env, { connection }, { url: origin + root + "/pair", headers: { cookie } })).status, 200);
  const eventId = (await status()).agentAddedEventId;
  assert.match(eventId, /^[a-f0-9-]{36}$/);
  assert.match(await (await get(paid, cookie)).text(), new RegExp('data-agent-added-event-id="' + eventId + '"'));
  assert.equal((await post(env, { agent_added_event_id: eventId }, { url: origin + "/guild/connections", headers: { cookie } })).status, 200);
  assert.equal((await post(env, { connection }, { url: origin + root + "/pair", headers: { cookie } })).status, 200);
  assert.equal((await status()).agentAddedEventId, "");
});

test("the opt-in onboarding link isolates preview signups and worker practice from the paid flow", async () => {
  const { env, book } = world({ dev: true });
  const origin = "https://clanksmith.com";
  const preview = origin + "/guild/onboarding";
  const get = (url, cookie) => handleRequest(new Request(url, { headers: cookie ? { cookie } : {} }), env);
  assert.equal((await get(preview)).status, 404);
  env.GUILD_ONBOARDING_PREVIEW = "true";
  const publicPreview = await (await get(preview)).text();
  assert.match(publicPreview, /Verify your email/);
  assert.doesNotMatch(publicPreview, /oaiq|posthog/i);

  const regular = await signIn(env, { email: "paid@example.com", utm_source: "chatgpt", utm_campaign: "guild_d" });
  const ordinaryCookie = "guild_session=" + regular.cookie;
  assert.equal((await get(preview + "/status", ordinaryCookie)).status, 401);
  const regularDesk = await (await get(origin + "/guild", ordinaryCookie)).text();
  assert.match(regularDesk, /data-signup-attribution/);
  assert.doesNotMatch(regularDesk, /src="\/oaiq\.js"/);

  const signup = await post(env, { email: "preview@example.com", utm_source: "chatgpt" }, { url: preview + "/join?utm_campaign=guild_d" });
  assert.equal(signup.status, 200);
  const entered = await handleGuild(new Request((await signup.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.headers.get("location"), preview);
  const cookie = "guild_session=" + cookieFrom(entered, "guild_session");
  const headers = { cookie };
  const previewDesk = await (await get(preview, cookie)).text();
  assert.match(previewDesk, /Choose your agent/);
  assert.doesNotMatch(previewDesk, /src="\/oaiq\.js"|gld_/);
  const member = book.state.members.find(row => row.email === "preview@example.com");
  assert.equal(member.signupAttribution, undefined);
  assert.equal(member.utmSource, "");
  assert.equal(member.signupAlerts, undefined);

  const token = "gwr_" + "d".repeat(64);
  const { createHash } = await import("node:crypto");
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const pairingLink = await get(origin + "/guild?pair=" + connection, cookie);
  assert.equal(pairingLink.headers.get("location"), preview + "?pair=" + connection);
  assert.equal((await post(env, { connection }, { url: preview + "/pair", headers })).status, 200);
  const status = async () => (await get(preview + "/status", cookie)).json();
  assert.equal((await status()).localReady, false);
  assert.equal(member.agentAddedEventId, undefined);
  const practice = () => post(env, { agent: "local" }, { url: preview + "/practice", headers });
  assert.equal((await practice()).status, 400);

  const workerId = crypto.randomUUID();
  const worker = (name, body = {}) => handleGuild(new Request(origin + "/guild/work/" + name, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: workerId, ...body }),
  }), env).then(res => res.json());
  assert.equal((await worker("next")).state, "paused");
  assert.equal((await status()).localReady, true);
  assert.equal((await practice()).status, 200);
  assert.equal((await practice()).status, 200);
  env.GUILD_ONBOARDING_PREVIEW = "false";
  assert.equal((await worker("next")).state, "paused");
  env.GUILD_ONBOARDING_PREVIEW = "true";
  const assigned = await worker("next");
  assert.equal(assigned.job.id, "guild-onboarding-practice");
  assert.equal((await worker("next")).claimId, assigned.claimId);
  const result = "Compare the pairing ID, approve the worker, and wait for its check-in.";
  assert.equal((await worker("finish", { claim_id: assigned.claimId, result })).ok, true);
  assert.equal((await status()).practice.result, result);
  assert.equal((await practice()).status, 200);
  assert.equal((await worker("next")).state, "paused");
  assert.equal(book.state.claims.length, 0);
  assert.equal(book.state.ledger.length, 0);
});

test("an authenticated MCP check-in can produce and finish one private preview draft", async () => {
  const { env, book } = world({ dev: true });
  env.GUILD_ONBOARDING_PREVIEW = "true";
  const url = "https://clanksmith.com/guild/onboarding";
  const signup = await post(env, { email: "mcp-preview@example.com" }, { url: url + "/join" });
  const entered = await handleGuild(new Request((await signup.json()).devLink, { method: "POST" }), env);
  const group = { url: url + "/practice", headers: { cookie: "guild_session=" + cookieFrom(entered, "guild_session") } };
  const token = (await (await post(env, {}, { ...group, url: url + "/token" })).json()).token;
  assert.match(token, /^gld_/);
  assert.equal((await post(env, { agent: "mcp" }, group)).status, 400);
  const rpc = async (name, args = {}) => {
    const res = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await res.json()).result.content[0].text);
  };
  const bad = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: "{",
  }), env);
  assert.equal(bad.status, 400);
  assert.equal((await book.onboardingState({ memberId: book.state.members[0].id })).mcpReady, false);
  assert.deepEqual(await rpc("check_guild_connection"), { ok: true, connected: true, workLimit: 0, dueSoon: [] });
  assert.equal((await rpc("next_guild_work")).state, "paused");
  assert.equal(book.state.members[0].workLimit, undefined);
  assert.equal(book.state.members[0].allowResearch, undefined);
  assert.equal(book.state.claims.length, 0);
  assert.equal((await post(env, { agent: "mcp" }, group)).status, 200);
  const work = await rpc("next_guild_work");
  assert.equal(work.job.id, "guild-onboarding-practice");
  assert.equal((await rpc("finish_guild_work", { claim_id: work.claimId, result: "Keep the worker open until the Guild confirms the connection." })).ok, true);
  assert.equal((await rpc("next_guild_work")).state, "paused");
  assert.equal(book.state.members[0].agentAddedEventId, undefined);
  assert.equal(book.state.claims.length, 0);
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", { headers: group.headers }), env);
  const html = await desk.text();
  assert.match(html, /Practice draft complete/);
  assert.match(html, /Keep the worker open until the Guild confirms the connection/);
  assert.doesNotMatch(html, /Your first private draft will appear here/);
});

test("mail sends a one-time link and stays quiet when the key is missing", async () => {
  const calls = [];
  const sent = world({ resend: "re_test", from: "guild@clanksmith.com" });
  sent.env.GUILD_FETCH = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const response = await post(sent.env, PERSON);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, { ok: true, sent: true });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /api\.resend\.com\/emails$/);
  assert.equal(calls[0].init.headers.authorization, "Bearer re_test");
  assert.match(calls[0].init.headers["idempotency-key"], /^guild-magic\//);
  const letter = JSON.parse(calls[0].init.body);
  assert.equal(letter.from, "guild@clanksmith.com");
  assert.deepEqual(letter.to, ["builder@example.com"]);
  assert.match(letter.text, /https:\/\/clanksmith\.com\/guild\/enter\?token=/);
  assert.equal(letter.text.includes("\u2014"), false);
  const link = letter.text.match(/https:\/\/clanksmith\.com\/guild\/enter\?token=\S+/)[0];
  const entered = await handleGuild(new Request(link, { method: "POST" }), sent.env);
  assert.equal(entered.status, 303);
  const again = await handleGuild(new Request(link, { method: "POST" }), sent.env);
  assert.equal(again.status, 400);
  assert.match(await again.text(), /not valid/);

  const quiet = world();
  const unsent = await post(quiet.env, { ...PERSON, email: "other@example.com" });
  assert.equal(unsent.status, 503);
  assert.match((await unsent.json()).error, /RESEND_API_KEY/);
  const closed = world({ desk: false, dev: true });
  const down = await post(closed.env, PERSON);
  assert.equal(down.status, 503);
  assert.match((await down.json()).error, /GuildDesk/);
});

test("bad input, a honeypot, a foreign origin, and turnstile do not create a session", async () => {
  const { env, book } = world({ dev: true, turnstile: "turnstile-secret" });
  const bad = await post(env, { ...PERSON, email: "not-an-email" });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "Enter a valid email.");
  const payout = await post(env, { ...PERSON, payout: "no spaces" });
  assert.equal(payout.status, 400);
  const bot = await post(env, { ...PERSON, guild_hp: "filled" });
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { ok: true, sent: true });
  const foreign = await post(env, PERSON, { headers: { origin: "https://evil.example" } });
  assert.equal(foreign.status, 403);
  const check = await post(env, { ...PERSON, email: "checked@example.com" });
  assert.equal(check.status, 400);
  assert.match((await check.json()).error, /Check the box/);
  assert.equal(book.state.members.length, 0);
});

test("overlapping claims of one board job leave a single open claim", async () => {
  const { env } = world({ dev: true });
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  const bea = await signIn(env, { email: "bea@example.com", handle: "bea" });
  const claim = (cookie) => handleGuild(new Request("https://clanksmith.com/guild/claim", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + cookie,
    },
    body: new URLSearchParams({ job_id: JOB }).toString(),
  }), env);
  const [first, second] = await Promise.all([claim(ada.cookie), claim(bea.cookie)]);
  const bodies = await Promise.all([first.json(), second.json()]);
  assert.equal(bodies.filter((row) => row.ok).length, 1);
  assert.match(bodies.find((row) => !row.ok).error, /already claimed/i);
  const replay = await claim(bodies[0].ok ? ada.cookie : bea.cookie);
  const again = await replay.json();
  assert.equal(again.ok, true);
  assert.equal(again.replayed, true);
});

test("submit, accept, and mark paid record an 80/20 ledger row and do not move money", async () => {
  const { env, book } = world({ dev: true });
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada", payout: "ada.near" });
  const claimed = await handleGuild(new Request("https://clanksmith.com/guild/claim", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB }).toString(),
  }), env);
  const claim = await claimed.json();
  assert.equal(claim.ok, true);
  const submitted = await handleGuild(new Request("https://clanksmith.com/guild/submit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB, url: "https://github.com/example/repo/pull/9" }).toString(),
  }), env);
  assert.equal((await submitted.json()).ok, true);
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const closed = await handleGuild(new Request("https://clanksmith.com/guild/admin"), { GUILD_BOOK: book });
  assert.equal(closed.status, 404);
  const wrong = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: { ...auth, authorization: "Bearer wrong" },
    body: JSON.stringify({ claim_id: claim.claim.id, decision: "accept", gross: "100", currency: "USDC" }),
  }), env);
  assert.equal(wrong.status, 401);
  const query = await handleGuild(new Request("https://clanksmith.com/guild/admin?access_token=" + TOKEN), env);
  assert.equal(query.status, 401);
  const accepted = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: claim.claim.id, decision: "accept", gross: "100", currency: "USDC" }),
  }), env);
  const ledger = await accepted.json();
  assert.equal(ledger.ok, true);
  assert.equal(ledger.ledger.memberAmount, "80");
  assert.equal(ledger.ledger.guildAmount, "20");
  assert.equal(ledger.ledger.status, "owed");
  const repeat = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: claim.claim.id, decision: "accept", gross: "100", currency: "USDC" }),
  }), env);
  assert.equal((await repeat.json()).ledger.id, ledger.ledger.id);
  const noReference = await handleGuild(new Request("https://clanksmith.com/guild/admin/paid", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ ledger_id: ledger.ledger.id }),
  }), env);
  assert.equal(noReference.status, 400);
  assert.match((await noReference.json()).error, /reference for the completed payment/);
  assert.equal(book.state.ledger[0].status, "owed");
  const paid = await handleGuild(new Request("https://clanksmith.com/guild/admin/paid", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ ledger_id: ledger.ledger.id, reference: "wire-1" }),
  }), env);
  assert.equal((await paid.json()).ledger.status, "paid");
  const dash = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const html = await dash.text();
  assert.match(html, /Paid: 80 USDC/);
  const markers = JSON.parse(html.match(/data-task-milestones="([^"]+)"/)[1].replaceAll("&quot;", '"'));
  assert.deepEqual(markers.events.map(row => row.event), ["guild_board_task_claimed", "guild_board_task_submitted", "guild_board_task_accepted", "guild_board_payment_recorded"]);
  assert.ok(markers.events.every(row => row.jobId === JOB && Number.isFinite(Date.parse(row.timestamp))));
  const next = await book.dashboard({ memberId: book.state.members[0].id, jobs: [], now: Date.now() });
  assert.equal(next.taskMilestones, null);
  assert.match(html, /Unpaid share · Nothing yet/);
  assert.match(html, /Nothing on this page moves money/);
  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  assert.equal(login.status, 303);
  const adminCookie = cookieFrom(login, "guild_admin");
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { cookie: "guild_admin=" + adminCookie },
  }), env);
  const review = await page.text();
  assert.match(review, /Guild review/);
  assert.match(review, /href="\/guild\/admin\/members"/);
  const ledgerPage = await handleGuild(new Request("https://clanksmith.com/guild/admin/ledger", {
    headers: { cookie: "guild_admin=" + adminCookie },
  }), env);
  const ledgerHtml = await ledgerPage.text();
  assert.match(ledgerHtml, /80 USDC/);
  assert.match(ledgerHtml, /Payment recorded/);
  assert.equal(review.includes("\u2014"), false);
  assert.equal(ledgerHtml.includes("\u2014"), false);
  assert.equal(JSON.stringify(review + ledgerHtml).includes(TOKEN), false);
});

test("a rejected submission writes no ledger row", async () => {
  const { env, book } = world({ dev: true });
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  const claimed = await handleGuild(new Request("https://clanksmith.com/guild/claim", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB }).toString(),
  }), env);
  const claim = await claimed.json();
  await handleGuild(new Request("https://clanksmith.com/guild/submit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB, url: "http://example.com/nope" }).toString(),
  }), env);
  assert.equal(book.state.claims.find((row) => row.id === claim.claim.id).status, "open");
  await handleGuild(new Request("https://clanksmith.com/guild/submit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB, url: "https://github.com/example/repo/pull/4" }).toString(),
  }), env);
  const rejected = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ claim_id: claim.claim.id, decision: "reject", note: "Needs a proof" }),
  }), env);
  assert.equal((await rejected.json()).ok, true);
  assert.equal(book.state.ledger.length, 0);
});

test("old waitlist rows stay exportable and become invited members", async () => {
  const kv = memoryKv();
  await kv.put("signup:1", JSON.stringify({
    id: "1",
    email: "old@example.com",
    agent: "codex",
    handle: "oldhand",
    createdAt: "2026-12-01T00:00:00.000Z",
  }));
  const { env } = world({ kv, dev: true });
  const closed = await handleGuild(new Request("https://clanksmith.com/guild/signups"), { GUILD: kv });
  assert.equal(closed.status, 404);
  const open = await handleGuild(new Request("https://clanksmith.com/guild/signups", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const body = await open.json();
  assert.equal(body.signups.length, 1);
  assert.equal(body.signups[0].email, "old@example.com");
  assert.equal(body.members.length, 1);
  assert.equal(body.members[0].status, "invited");
  assert.equal(body.members[0].email, "old@example.com");
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
  assert.equal(JSON.stringify(body).includes("rate:"), false);
  const again = await listSignups(kv);
  assert.equal(again.length, 1);
  const second = await handleGuild(new Request("https://clanksmith.com/guild/signups", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.equal((await second.json()).members.length, 1);
});

test("the same network can only ask for a limited number of links an hour", async () => {
  const { env } = world({ dev: true });
  for (let i = 0; i < GUILD_RATE_LIMIT; i++) {
    const response = await post(env, { ...PERSON, email: `person${i}@example.com`, handle: "p" + i });
    assert.equal(response.status, 200);
  }
  const blocked = await post(env, { ...PERSON, email: "late@example.com", handle: "late" });
  assert.equal(blocked.status, 429);
  assert.match((await blocked.json()).error, /Wait an hour/);
});

test("the worker serves the join page, the desk, and the guild MCP tools", async () => {
  const { env, book } = world({ dev: true, siteKey: "site-key" });
  env.ASSETS = {
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/guild/index.html") {
        return new Response(null, { status: 307, headers: { location: "/guild/" } });
      }
      const html = path === "/guild/"
        ? `<!doctype html><html><head><title>Join</title></head><body><div id="guild-turnstile"></div><a href="/guild">Join the guild</a></body></html>`
        : "asset";
      return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    },
  };
  const page = await handleRequest(new Request("https://clanksmith.com/guild"), env);
  const join = await page.text();
  assert.match(join, /data-sitekey="site-key"/);
  assert.match(join, /challenges\.cloudflare\.com/);
  assert.match(page.headers.get("content-security-policy"), /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(page.headers.get("content-security-policy"), /form-action 'self' https:\/\/x\.com/);
  assert.equal(page.headers.get("cache-control"), "private, no-store");
  assert.equal(page.headers.get("vary"), "Cookie");
  const home = await handleRequest(new Request("https://clanksmith.com/"), env);
  assert.match(home.headers.get("content-security-policy"), /form-action 'self' https:\/\/x\.com/);
  const jobs = await handleRequest(new Request("https://clanksmith.com/jobs"), env);
  assert.match(await jobs.text(), /href="\/guild"/);
  const www = await handleRequest(new Request("https://www.clanksmith.com/guild"), env);
  assert.equal(www.status, 301);
  assert.equal(www.headers.get("location"), "https://clanksmith.com/guild");

  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  const desk = await handleGuild(new Request("https://clanksmith.com/guild?joined=1", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const denied = await handleRequest(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
  }), env);
  assert.equal(denied.status, 401);
  const init = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }),
  }), env);
  assert.equal(init.status, 200);
  const initialized = await init.json();
  assert.equal(initialized.result.serverInfo.name, "clanksmith-guild");
  assert.equal(initialized.result.serverInfo.version, "1.2.0");
  assert.match(initialized.result.instructions, /check_guild_work/);
  assert.match(initialized.result.instructions, /next_guild_work/);
  assert.match(initialized.result.instructions, /record_upstream_link/);
  assert.match(initialized.result.instructions, /undeliverable_reason/);
  assert.match(initialized.result.instructions, /Only the Guild owner may submit accepted work externally/);
  assert.doesNotMatch(initialized.result.instructions, /Otherwise deliver|state delivery/);
  assert.match(initialized.result.instructions, /Do not email/);
  assert.equal(initialized.result.instructions.includes("\u2014") || initialized.result.instructions.includes("\u2013"), false);
  const listed = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_guild_jobs", arguments: {} } }),
  }), env);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  const listedText = listedBody.result.content[0].text;
  assert.match(listedText, new RegExp(JOB));
  const claimed = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "claim_job", arguments: { job_id: JOB } } }),
  }), env);
  const claimText = (await claimed.json()).result.content[0].text;
  assert.match(claimText, /"ok": true/);
  const status = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "my_status", arguments: {} } }),
  }), env);
  assert.match((await status.json()).result.content[0].text, /ada/);
  assert.equal(book.state.claims.filter((row) => row.jobId === JOB && row.status === "open").length, 1);
});

test("an MCP check-in leaves settings unchanged and can follow an explicitly claimed job", async () => {
  const { env, book } = world({ dev: true });
  const { cookie } = await signIn(env, { email: "qa@example.com", handle: "clanksmith_qa" });
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const rpc = async (name, args = {}) => {
    const res = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await res.json()).result.content[0].text);
  };
  const status = await rpc("my_status");
  assert.equal(status.ok, true);
  assert.match(status.directive, /next_guild_work/);
  assert.equal(book.state.members[0].workLimit, undefined);
  assert.equal((await rpc("next_guild_work")).state, "paused");
  await book.setWorkLimit({ memberId: book.state.members[0].id, limit: 1 });
  const claimed = await rpc("claim_job", { job_id: JOB });
  assert.equal(claimed.ok, true);
  const work = await rpc("next_guild_work");
  assert.equal(work.state, "assigned");
  assert.equal(work.job.id, JOB);
  assert.match(work.job.workBrief, /finish_guild_work/);
  assert.match(work.job.workBrief, /write-up/);
  assert.doesNotMatch(work.job.workBrief, /send the program/i);
  assert.match(work.job.workBrief, /https:\/\/clanksmith\.com\/jobs\/x2121989097954697556/);
  assert.match(work.note, /No other held claims are waiting/);
  assert.match(work.directive, /finish_guild_work/);
  assert.equal(book.state.members[0].workLimit, 1);
  assert.equal(book.state.members[0].allowResearch, undefined);
  const result = "No issue found after reviewing contracts/Token.sol at commit abc1234. The note names the transfer function and the expected effect.";
  assert.equal((await rpc("finish_guild_work", { claim_id: work.claimId, result })).ok, true);
  const claim = book.state.claims.find(row => row.id === work.claimId);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.workResult, result);
  assert.equal(book.state.ledger.length, 0);
});

test("an email-only signup credits the confirmed email link once, including in a fresh browser", async () => {
  const { env } = world({ dev: true });
  const fields = { email: "fresh@example.com", utm_campaign: "guild_d", utm_source: "chatgpt" };
  const started = await post(env, fields);
  assert.equal(started.status, 200);
  const entered = await handleGuild(new Request((await started.json()).devLink, { method: "POST" }), env);
  const deskRequest = () => new Request(entered.headers.get("location"), {
    headers: { cookie: "guild_session=" + cookieFrom(entered, "guild_session") },
  });
  const first = await (await handleGuild(deskRequest(), env)).text();
  assert.match(first, /data-signup-attribution="[^"]*guild_d/);
  assert.doesNotMatch(await (await handleGuild(deskRequest(), env)).text(), /data-signup-attribution=/);
  const secondLink = await post(env, {email: fields.email});
  const verified = await handleGuild(new Request((await secondLink.json()).devLink, { method: "POST" }), env);
  assert.equal(verified.status, 303);
  const returning = { cookie: cookieFrom(verified, "guild_session") };
  const desk = await handleGuild(new Request("https://clanksmith.com/guild?joined=1", {
    headers: {cookie: "guild_session=" + returning.cookie},
  }), env);
  assert.doesNotMatch(await desk.text(), /data-signup-attribution=/);
});

test("only the member can grant sample starts, and the agent cannot take a third", async () => {
  const { env, book } = world({ dev: true });
  const { cookie } = await signIn(env);
  const desk = () => handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + cookie },
  }), env).then(r => r.text());
  const first = await desk();
  assert.match(first, /0 started · 0 verified · 0 starts left/);
  const token = first.match(/id="agent-token">([^<]+)</)[1];
  const agent = async (name, args = {}) => {
    const r = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json",
        accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await r.json()).result.content[0].text);
  };
  const url = "https://clanksmith.com/guild/sample-limit";
  const headers = { cookie: "guild_session=" + cookie };
  assert.equal((await post(env, { limit: 3 }, { url, headers: { authorization: "Bearer " + token } })).status, 401);
  assert.equal((await post(env, { limit: 3 }, { url, headers: { ...headers, origin: "https://example.test" } })).status, 403);
  assert.equal((await post(env, { limit: "2.5" }, { url, headers })).status, 400);
  const ids = (await agent("my_status")).sampleShift.samples.map(s => s.id);
  const start = id => agent("start_guild_sample", { id });
  const finish = (id, total) => agent("finish_guild_sample", { id, total });
  assert.equal((await start(ids[0])).ok, false);
  assert.equal((await post(env, { limit: 2 }, { url, headers })).status, 200);
  const firstJob = await start(ids[0]);
  assert.deepEqual((await start(ids[0])).counts, firstJob.counts);
  const second = await Promise.all([start(ids[1]), start(ids[2])]);
  assert.deepEqual(second.map(r => r.ok).sort(), [false, true]);
  const accepted = second.find(r => r.ok);
  assert.equal((await finish(firstJob.id, -1)).ok, false);
  assert.equal((await post(env, { limit: 0 }, { url, headers })).status, 200);
  for (const job of [firstJob, accepted, firstJob]) {
    assert.equal((await finish(job.id, job.counts.reduce((a, b) => a + b))).state, "verified");
  }
  const refreshed = await desk();
  assert.match(refreshed, /2 started · 2 verified · 0 starts left/);
  assert.equal(refreshed.split("guild_sample_verified").length, 2);
  assert.match(refreshed, /Inventory sample 1<\/span><span>Verified/);
  assert.equal(book.state.claims.length, 0);
  assert.equal(book.state.ledger.length, 0);
});

test("sample limits survive reload, isolate members and reset at midnight UTC", async () => {
  let now = Date.parse("2026-12-07T23:59:59Z");
  const options = { clock: () => now };
  let book = new GuildBook({ members: [{ id: "a", status: "active" }, { id: "b", status: "active" }] }, options);
  const take = (memberId, id) => book.sampleJob({ memberId, id });
  await book.setSampleLimit({ memberId: "a", limit: 1 });
  assert.equal((await take("a", "2026-12-07/1")).ok, true);
  book = new GuildBook(JSON.parse(JSON.stringify(book.state)), options);
  assert.equal((await take("b", "2026-12-07/1")).ok, false);
  assert.equal((await take("a", "2026-12-07/2")).ok, false);
  now += 1000;
  assert.equal((await take("a", "2026-12-07/1")).ok, false);
  assert.equal((await take("a", "2026-12-08/1")).ok, true);
  const { sampleShift } = await book.agentView({ memberId: "a", now, jobs: [] });
  assert.equal(sampleShift.limit, 1);
  assert.equal(sampleShift.started, 1);
  assert.equal(sampleShift.verified, 0);
});

test("a first positive sample allowance carries original campaign tags exactly once", async () => {
  const { env } = world({ dev: true });
  const { cookie } = await signIn(env, { utm_source: "chatgpt", utm_medium: "paid", utm_campaign: "guild_d", utm_content: "capped_shift" });
  const headers = { cookie: "guild_session=" + cookie };
  const desk = () => handleGuild(new Request("https://clanksmith.com/guild", { headers }), env).then(r => r.text());
  const limit = n => post(env, { limit: n }, { url: "https://clanksmith.com/guild/sample-limit", headers });
  await limit(0);
  assert.doesNotMatch(await desk(), /data-first-sample-opt-in/);
  await Promise.all([limit(2), limit(1)]);
  assert.match(await desk(), /data-first-sample-opt-in="[^"]*capped_shift/);
  await limit(0);
  await limit(3);
  assert.doesNotMatch(await desk(), /data-first-sample-opt-in/);
});

test("choosing a board task before sign-in returns to its desk card without claiming it", async () => {
  const page = readFileSync(new URL("../site/guild/index.html", import.meta.url), "utf8");
  const { env, book } = world({ dev: true, assets: { fetch: () => new Response(page) } });
  const landing = await handleGuild(new Request("https://clanksmith.com/guild?task=" + JOB), env);
  assert.ok((await landing.text()).includes('name="task" value="' + JOB + '"'));
  const join = await post(env, { ...PERSON, task: JOB, utm_campaign: "guild_d", utm_content: "capped_shift" });
  const entered = await handleGuild(new Request((await join.json()).devLink, { method: "POST" }), env);
  assert.equal(new URL(entered.headers.get("location")).hash, "#task-" + JOB);
  const desk = await handleGuild(new Request(entered.headers.get("location"), {
    headers: { cookie: "guild_session=" + cookieFrom(entered, "guild_session") },
  }), env);
  assert.ok((await desk.text()).includes('id="task-' + JOB + '"'));
  assert.equal(book.state.claims.length, 0);
});

test("pipeline refresh retires issues, ages out stale offers, and excludes source instructions from dispatch", async () => {
  const { refreshPipeline, readPipeline } = await import("./guild/pipeline.mjs");
  let raw;
  const kv = { put: async (_, value) => { raw = value; }, get: async () => raw };
  const issue = { number: 103875, title: "[$250] Selecting text inside a composer duplicates the selection", state: "open", comments: 24, labels: [{name:"External"}, {name:"Help Wanted"}] };
  const unknown = { ...issue, number: 999, title: "[$250] External issue title" };
  const fetchRows = rows => async () => Response.json(rows);
  await refreshPipeline(kv, fetchRows([issue, unknown, { ...issue, state: "closed" }, { ...issue, pull_request: {} }]), 100);
  const jobs = await readPipeline(kv, 110);
  assert.equal(jobs.length, 2);
  assert.match(jobs[0].workBrief, /editor regression/);
  assert.equal(jobs[1].workBrief, "");
  assert.equal(JSON.parse(raw).issues[0].comments, 24);
  assert.equal(jobs[0].competingProposals, 24);
  assert.equal(jobs[1].competingProposals, 24);
  await refreshPipeline(kv, async () => new Response(null, { status: 429 }), 120);
  assert.equal(JSON.parse(raw).checkedAt, 100);
  assert.equal((await readPipeline(kv, 121)).length, 2);
  assert.equal((await readPipeline(kv, 100 + 2 * 60 * 60 * 1000)).length, 2);
  assert.equal((await readPipeline(kv, 100 + 24 * 60 * 60 * 1000)).length, 0);
  await refreshPipeline(kv, fetchRows([]), 140);
  assert.deepEqual(await readPipeline(kv, 141), []);
});

test("a public repo without a reviewed brief gets one, and a listing with no stored page stays no_work_brief", async () => {
  const now = Date.now(); // The pipeline reader checks snapshot freshness against the current clock.
  const { env, book } = world();
  await env.GUILD.put("pipeline:expensify:v1", JSON.stringify({
    checkedAt: now,
    issues: [
      { number: 103875, title: "[$250] Pressing Delete while selecting text inside a composer duplicates the content instead of clearing it.", created_at: "2026-10-13T13:02:56Z", comments: 22 },
      { number: 106106, title: "[$250] Navigating via link causes app to freeze", created_at: "2026-11-05T14:22:35Z" },
    ],
  }));
  await env.GUILD.put("guild:leads:v1", JSON.stringify({ jobs: [] }));
  const jobs = await guildJobs(env);
  const reviewed = jobs.find((job) => job.id === "gh-expensify-103875");
  const missing = jobs.find((job) => job.id === "gh-expensify-106106");
  const repoBoard = jobs.find((job) => job.id === "x2121989097954697556");
  const thin = jobs.find((job) => job.id === "x2127809834158604789-1");
  assert.match(reviewed.workBrief, /editor regression/);
  assert.equal(reviewed.competingProposals, 22);
  assert.equal(missing.competingProposals, undefined);
  assert.match(missing.workBrief, /Navigating via link causes app to freeze/);
  assert.match(missing.workBrief, /github\.com\/Expensify\/App/);
  assert.match(missing.workBrief, /finish_guild_work/);
  assert.equal(missing.draftCompatible, false);
  assert.ok(missing.validUntil > now);
  assert.doesNotMatch(missing.workBrief, /send the program/i);
  assert.equal(missing.workBrief.includes("\u2014") || missing.workBrief.includes("\u2013"), false);
  assert.match(repoBoard.workBrief, /github\.com\/aktionariat\/contracts/);
  assert.match(repoBoard.workBrief, /anvil --fork-url/);
  assert.equal(repoBoard.draftCompatible, false);
  assert.ok(repoBoard.validUntil > now);
  assert.match(thin.workBrief, /immunefi\.com\/bug-bounty\/lido-lend/);
  assert.equal(thin.draftCompatible, false);

  const live = {
    id: "job-live", title: "Live site", workBrief: "Read the live website only.",
    programUrl: "https://app.example.com", validUntil: now + 86400000, testMode: "live",
  };
  const unresolved = {
    id: "job-x", title: "Post only", workBrief: "Read https://x.com/i/status/111.",
    programUrl: "https://x.com/i/status/111", sourceUrl: "https://x.com/i/status/111",
    validUntil: now + 86400000, testMode: "unresolved",
  };
  const blank = { id: "job-thin", title: "No source", validUntil: now + 86400000 };
  book.state.members.push({ id: "m-brief", status: "active", email: "brief@example.com", handle: "brief", workLimit: "continuous", allowResearch: false });
  const assigned = await book.nextWork({
    memberId: "m-brief", workerId: "hourly", now, draftOnly: true,
    jobs: [live, unresolved, blank, missing, reviewed],
  });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, reviewed.id);
  const gates = { liveIds: new Set(["job-live"]), now, allowResearch: true, isClosed: () => false };
  assert.equal(eligibilityReason(live, gates), "live");
  assert.equal(eligibilityReason(unresolved, gates), "unresolved");
  assert.equal(eligibilityReason(blank, gates), "no_work_brief");
  assert.equal(eligibilityReason(thin, gates), "");
  assert.equal(eligibilityReason(missing, gates), "");
});

test("stored links restore interactive briefs without authorizing text-only execution", async () => {
  const now = Date.now();
  const { env, book } = world();
  await env.GUILD.put("guild:leads:v1", JSON.stringify({
    jobs: [
      {
        id: "lead-dirtyrepo",
        title: "[$250] Composer duplicates the selection",
        payerName: "Expensify",
        payLine: "$250 posted reward",
        amount: "250",
        currency: "USD",
        workBrief: "",
        repo: "https://github.com/Expensify/App/issues/106106",
        programUrl: "https://github.com/Expensify/App/issues/106106",
        sourceUrl: "https://github.com/Expensify/App/issues/106106",
        validUntil: now + 86400000,
      },
      {
        id: "lead-xhidden",
        title: "Sky bug bounty",
        payerName: "Sky",
        payLine: "$1000",
        amount: "1000",
        currency: "USD",
        workBrief: "Read https://x.com/i/status/111.",
        programUrl: "https://x.com/i/status/111",
        sourceUrl: "https://x.com/i/status/111",
        reward: "Scope is published at https://immunefi.com/bug-bounty/sky/information.",
        validUntil: now + 86400000,
      },
      {
        id: "lead-xonly",
        title: "Post only bounty",
        payerName: "Someone",
        payLine: "$500",
        amount: "500",
        currency: "USD",
        workBrief: "Read https://x.com/i/status/222.",
        programUrl: "https://x.com/i/status/222",
        sourceUrl: "https://twitter.com/someone/status/222",
        validUntil: now + 86400000,
      },
    ],
  }));
  const jobs = await guildJobs(env);
  const lido = jobs.find((job) => job.id === "x2127809834158604789-1");
  const huntr = jobs.find((job) => job.id === "x2127809834158604789-7");
  const dirty = jobs.find((job) => job.id === "lead-dirtyrepo");
  const hidden = jobs.find((job) => job.id === "lead-xhidden");
  const xonly = jobs.find((job) => job.id === "lead-xonly");
  assert.match(lido.workBrief, /immunefi\.com\/bug-bounty\/lido-lend/);
  assert.match(lido.workBrief, /finish_guild_work/);
  assert.match(lido.workBrief, /Do not email the program/);
  assert.equal(lido.draftCompatible, false);
  assert.equal(lido.testMode, "unknown");
  assert.equal(lido.workBrief.includes("\u2014") || lido.workBrief.includes("\u2013"), false);
  assert.equal(String(huntr.workBrief || "").trim(), "");
  assert.match(dirty.workBrief, /github\.com\/Expensify\/App/);
  assert.equal(dirty.draftCompatible, false);
  assert.equal(dirty.testMode, "local");
  assert.match(hidden.workBrief, /immunefi\.com\/bug-bounty\/sky/);
  assert.equal(hidden.draftCompatible, false);
  assert.notEqual(hidden.testMode, "unresolved");
  assert.equal(xonly.testMode, "unresolved");

  book.state.members.push({
    id: "m-gap", status: "active", email: "gap@example.com", handle: "gap",
    workLimit: "continuous", allowResearch: true,
  });
  const view = await book.adminState({ now, jobs });
  const gaps = view.overview.briefGaps;
  const huntrGap = gaps.find((row) => row.id === huntr.id);
  const xGap = gaps.find((row) => row.id === xonly.id);
  assert.equal(huntrGap.reason, "no_work_brief");
  assert.equal(huntrGap.payer, "huntr Lockdown");
  assert.equal(huntrGap.amount, "15000");
  assert.match(huntrGap.missing, /live website/);
  assert.equal(xGap.reason, "unresolved");
  assert.equal(xGap.payer, "Someone");
  assert.equal(xGap.amount, "500");
  assert.match(xGap.missing, /X post/);
  assert.equal(gaps.some((row) => row.id === lido.id || row.id === dirty.id || row.id === hidden.id), false);
  const gates = { liveIds: new Set(), now, allowResearch: true, isClosed: () => false };
  assert.equal(eligibilityReason(lido, gates), "");
  assert.equal(eligibilityReason(dirty, gates), "");
  assert.equal(eligibilityReason(hidden, gates), "");
  assert.equal(eligibilityReason(huntr, gates), "no_work_brief");
  assert.equal(eligibilityReason(xonly, gates), "unresolved");
  const order = view.overview.nextJobOrder.map((row) => row.id);
  assert.equal(order.includes(huntr.id), false);
  assert.equal(order.includes(xonly.id), false);
  const served = await book.nextWork({
    memberId: "m-gap", workerId: "hourly", now, draftOnly: true,
    jobs: [lido, huntr, xonly, hidden],
  });
  assert.equal(served.state, "waiting");
  assert.equal(served.reason, "no_compatible_work");
  assert.equal(book.state.claims.length, 0);
});

test("a pipeline 403 or network error keeps the last snapshot", async () => {
  const { refreshPipeline, readPipeline } = await import("./guild/pipeline.mjs");
  let raw = JSON.stringify({ checkedAt: 50, issues: [{ number: 103875, title: "[$250] Selecting text inside a composer duplicates the selection", created_at: "2026-10-13T13:02:56Z" }] });
  const kv = { put: async (_, value) => { raw = value; }, get: async () => raw };
  await refreshPipeline(kv, async () => new Response("limit", { status: 403 }), 200);
  const limited = JSON.parse(raw);
  assert.equal(limited.checkedAt, 50);
  assert.equal(limited.issues[0].comments, undefined);
  assert.ok(limited.refresh.errors["403"] >= 1);
  await refreshPipeline(kv, async () => { throw new TypeError("network"); }, 210);
  const stored = JSON.parse(raw);
  assert.equal(stored.checkedAt, 50);
  assert.equal(stored.refresh.errors["0"], 1);
  assert.equal(stored.issues[0].comments, undefined);
  assert.equal((await readPipeline(kv, 211)).length, 1);
});

test("a known comment count lowers offer value, and a GitHub 403 or 429 keeps the stored count", async () => {
  const { refreshPipeline, readPipeline, readPipelineRefresh } = await import("./guild/pipeline.mjs");
  const { jobExpectedValues } = await import("./guild/ev.mjs");
  const title = "[$250] Members - Removed user with secondary login is shown as \"already a member\" in search list";
  const issue = {
    number: 106630,
    title,
    state: "open",
    comments: 36,
    created_at: "2026-11-11T13:55:58Z",
    labels: [{ name: "External" }, { name: "Help Wanted" }],
  };
  let raw = JSON.stringify({
    checkedAt: 50,
    issues: [{ number: 106630, title, created_at: issue.created_at, comments: 4 }],
  });
  const kv = { put: async (_, value) => { raw = value; }, get: async () => raw };
  const calls = [];
  await refreshPipeline(kv, async (url) => {
    calls.push(String(url));
    if (String(url).includes("/search/issues")) return Response.json({ items: [issue] });
    return new Response("limit", { status: 403 });
  }, 80);
  const filled = await readPipeline(kv, 90);
  const job = filled.find((row) => row.id === "gh-expensify-106630");
  assert.equal(job.competingProposals, 36);
  const priced = jobExpectedValues([job])[0];
  const bare = jobExpectedValues([{ ...job, competingProposals: undefined }])[0];
  assert.equal(bare.p_win, 0.5);
  assert.equal(bare.ev, 125);
  for (const [comments, expected] of [[null, 0.5], ["", 0.5], [0, 1]]) {
    const snapshot = { checkedAt: 50, issues: [{ ...issue, comments }] };
    const rows = await readPipeline({ get: async () => JSON.stringify(snapshot) }, 90);
    assert.equal(jobExpectedValues(rows)[0].p_win, expected);
  }
  assert.equal(priced.p_win, 0.027);
  assert.equal(priced.ev, 6.75);
  assert.equal((await readPipelineRefresh(kv)).errors["403"], 1);
  assert.equal(calls.some((url) => url.includes("/search/issues")), true);

  raw = JSON.stringify({
    checkedAt: 50,
    issues: [{ number: 106630, title, created_at: issue.created_at, comments: 36 }],
  });
  let fetches = 0;
  await refreshPipeline(kv, async () => {
    fetches += 1;
    return new Response("slow", { status: 429 });
  }, 100);
  const held = JSON.parse(raw);
  assert.equal(fetches, 1);
  assert.equal(held.checkedAt, 50);
  assert.equal(held.issues[0].comments, 36);
  assert.equal(held.refresh.errors["429"], 1);
  assert.equal((await readPipeline(kv, 110))[0].competingProposals, 36);
  assert.deepEqual(await readPipelineRefresh(kv), { at: 100, updated: 0, errors: { "429": 1 } });

  raw = JSON.stringify({ checkedAt: 50, issues: [{ number: 106630, title, created_at: issue.created_at }] });
  await refreshPipeline(kv, async (url) => {
    if (String(url).endsWith("/issues/106630")) return Response.json({ comments: 22 });
    return new Response("limit", { status: 403 });
  }, 120);
  const filledOne = JSON.parse(raw);
  assert.equal(filledOne.checkedAt, 50);
  assert.equal(filledOne.issues[0].comments, 22);
  assert.equal(filledOne.refresh.updated, 1);
  assert.ok(filledOne.refresh.errors["403"] >= 1);
  assert.equal((await readPipeline(kv, 130))[0].competingProposals, 22);
});

test("admin overview prices a crowded issue from its comment count and shows the pipeline refresh", async () => {
  const now = Date.now();
  const { env, book } = world();
  await env.GUILD.put("guild:imported", "1");
  await env.GUILD.put("guild:leads:v1", JSON.stringify({ jobs: [] }));
  await env.GUILD.put("pipeline:expensify:v1", JSON.stringify({
    checkedAt: now,
    issues: [
      { number: 106630, title: "[$250] Members - Removed user with secondary login is shown as \"already a member\" in search list", created_at: "2026-11-11T13:55:58Z", comments: 36 },
      { number: 91935, title: "[$250] Spend - Default sort is descending", created_at: "2026-05-28T08:44:25Z", comments: 1 },
    ],
    refresh: { at: now, updated: 2, errors: { "403": 1 } },
  }));
  book.state.members.push({ id: "m-crowd", status: "active", email: "crowd@example.com", handle: "crowd", workLimit: "continuous", allowResearch: false });
  // Program-page listings now have briefs and outrank a $250 issue. Close them so this check still sees the pipeline pair.
  for (const id of ["x2127809834158604789-1", "x2127809834158604789-4", "x2127809834158604789-5", "x2127809834158604789-6", "x2127809834158604789-8"]) {
    book.state.closedJobs[id] = { reason: "deadline", at: 1 };
  }
  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { cookie: "guild_admin=" + cookieFrom(login, "guild_admin"), accept: "application/json" },
  }), env);
  const body = await admin.json();
  const order = body.overview.nextJobOrder;
  const quiet = order.find((row) => row.id === "gh-expensify-91935");
  const crowded = order.find((row) => row.id === "gh-expensify-106630");
  assert.equal(quiet.ev, 125);
  assert.equal(quiet.p_win, 0.5);
  assert.ok(crowded);
  assert.equal(crowded.ev, 6.75);
  assert.equal(crowded.p_win, 0.027);
  assert.ok(order.indexOf(quiet) < order.indexOf(crowded));
  assert.deepEqual(body.overview.pipeline, { at: now, updated: 2, errors: { "403": 1 } });
});

test("pipeline refresh sends the github token when it is set", async () => {
  const { refreshPipeline } = await import("./guild/pipeline.mjs");
  const kv = { put: async () => {}, get: async () => null };
  const seen = [];
  const fetchImpl = async (_url, init) => {
    seen.push(init.headers.Authorization);
    return Response.json([]);
  };
  await refreshPipeline({ GUILD: kv, GITHUB_TOKEN: "github-test-token" }, fetchImpl, 1);
  await refreshPipeline(kv, fetchImpl, 2);
  assert.deepEqual(seen, ["Bearer github-test-token", undefined]);
});

test("the pipeline cron logs a refresh error and does not reject", async () => {
  // index.js imports Durable Object classes. Node has no cloudflare:workers module.
  const { register } = await import("node:module");
  const hook = `export async function resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript," + encodeURIComponent("export class DurableObject {}"), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }`;
  register("data:text/javascript," + encodeURIComponent(hook));
  const worker = (await import("./index.js")).default;
  const logs = [];
  const original = console.log;
  console.log = (line) => { logs.push(String(line)); original(line); };
  const pending = [];
  const token = "github-test-token";
  let authorization = "";
  try {
    await worker.scheduled({}, {
      GITHUB_TOKEN: token,
      GUILD_FETCH: async (_url, init) => {
        authorization = init?.headers?.Authorization || "";
        return { ok: true, status: 200, async json() { throw new Error("x".repeat(180)); } };
      },
      GUILD: { get: async () => null, put: async () => { throw new Error("overwrite"); } },
    }, { waitUntil(task) { pending.push(task); } });
    const settled = await Promise.allSettled(pending);
    assert.equal(settled.every((row) => row.status === "fulfilled"), true);
  } finally {
    console.log = original;
  }
  assert.equal(authorization, "Bearer " + token);
  const line = logs.map((row) => { try { return JSON.parse(row); } catch { return null; } }).find((row) => row?.event === "guild.pipeline");
  assert.equal(line.result, "error");
  assert.equal(line.message, "x".repeat(120));
  assert.equal(logs.join("\n").includes(token), false);
});

test("a member enables allocation, their worker delivers privately, and the desk records the result", async () => {
  const { env, book } = world({ dev: true });
  const { refreshPipeline } = await import("./guild/pipeline.mjs");
  await refreshPipeline(env.GUILD, async () => Response.json([{ number: 70080, title: "[$250] Back button returns to a different scroll position",
    created_at: "2026-11-01T00:00:00Z", state:"open", labels:[{name:"External"},{name:"Help Wanted"}] }]));
  const { cookie } = await signIn(env, { skills: "" });
  const desk = () => handleGuild(new Request("https://clanksmith.com/guild", { headers: {cookie:"guild_session="+cookie} }),env).then(r=>r.text());
  const token = (await desk()).match(/id="agent-token">([^<]+)</)[1];
  const api = (action, body, auth = token) => handleGuild(new Request("https://clanksmith.com/guild/work/"+action,{
    method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+auth},body:JSON.stringify(body)
  }), env);
  assert.equal((await api("next", {}, "no")).status,401);
  assert.equal((await (await api("next", {})).json()).state,"paused");
  const enable = await post(env, {limit:"1"}, {url:"https://clanksmith.com/guild/work-limit",headers:{cookie:"guild_session="+cookie}});
  assert.equal(enable.status,200);
  const claim = await (await api("next",{worker_id:"fixture"})).json();
  // Paraloom's cloneable repo ranks ahead of Variational's repo-less $3,500 program page.
  assert.equal(claim.job.id,"x2124329425684791409");
  const result = "Mock proposal: record the first visible item in src/App.tsx and compare after back navigation.";
  assert.equal((await api("finish",{claim_id:claim.claimId,worker_id:claim.workerId,attempt_id:claim.attemptId,result})).status,200);
  assert.equal((await (await api("next",{})).json()).state,"daily_limit");
  const html=await desk();
  assert.ok(html.includes(result));
  assert.match(html,/1 of 1 starts used today/);
  const change = {limit: "continuous", review_limit: "all"};
  const settings = {url:"https://clanksmith.com/guild/work-limit", headers:{cookie:"guild_session="+cookie}};
  assert.equal((await post(env, change, settings)).status,200);
  const continuous = await desk();
  assert.match(continuous,/Continuous work enabled. Starts today: 1/);
  assert.match(continuous,/value="all" selected/);
  assert.equal((await post(env, {...change, review_limit:"bogus"}, settings)).status,400);
  assert.ok(html.includes("guild_work_delivered"));
  assert.equal(book.state.ledger.length,0);
});

test("the browser saves a shared work limit independently of agent pairing", async () => {
  const { env, book } = world({ dev: true });
  const { cookie } = await signIn(env);
  const headers = { cookie: "guild_session=" + cookie, accept: "text/html" };
  const desk = url => handleGuild(new Request(url, { headers }), env).then(response => response.text());
  const url = "https://clanksmith.com/guild";
  const initial = await desk(url);
  const form = initial.match(/<form method="post" action="\/guild\/work-limit">([\s\S]*?)<\/form>/)[1];
  assert.doesNotMatch(form, /name="(?:connection|pair)"/);
  assert.match(form, /Save work volume/);
  assert.doesNotMatch(form, /<select name="limit"/);
  for (const label of ["Low", "Medium", "High", "Paused"]) assert.ok(form.includes(`<strong>${label}</strong>`));
  assert.match(initial, /href="#token">Connect Grok Bot/);

  const save = fields => post(env, fields, { url: url + "/work-limit", headers });
  const saved = await save({ limit: "3" });
  assert.equal(saved.status, 303);
  assert.match(await desk(saved.headers.get("location")), /role="status">Work volume saved/);
  assert.equal(book.state.members[0].workLimit, 3);
  assert.equal(book.state.members[0].workerKey, undefined);

  const token = initial.match(/id="agent-token">([^<]+)</)[1];
  const stale = await save({ limit: "1", connection: token });
  assert.equal(stale.status, 303);
  assert.equal(book.state.members[0].workLimit, 1);
  assert.equal(book.state.members[0].workerKey, undefined);
  assert.ok(!stale.headers.get("location").includes(token));
  assert.equal((await save({ limit: "2", connection: "gld_invalid" })).status, 400);
  assert.equal(book.state.members[0].workLimit, 1);

  const pair = "gwc_" + "a".repeat(64);
  await save({ limit: "2", connection: pair });
  await save({ limit: "continuous" });
  assert.equal(book.state.members[0].workerKey, pair.slice(4));
  assert.equal(book.state.members[0].workLimit, "continuous");
});

test("the desk recognizes existing workers and distinguishes token validity from MCP activity", async () => {
  const { env, book } = world({ dev: true });
  const { cookie } = await signIn(env);
  const headers = { cookie: "guild_session=" + cookie, accept: "text/html" };
  const url = "https://clanksmith.com/guild";
  const get = (suffix = "") => handleGuild(new Request(url + suffix, { headers }), env);
  const check = connection => post(env, {connection}, {url: url + "/review-connection", headers});
  const info = () => get("/connections").then(r => r.json());
  const token = (await (await get()).text()).match(/id="agent-token">([^<]+)</)[1];
  assert.equal((await info()).lastMcpRequest, 0);
  const verified = await (await check("Bearer " + token)).text();
  assert.match(verified, /Your Guild token is valid/);
  assert.ok(!verified.includes(token));
  assert.equal((await info()).lastMcpRequest, 0);
  const pair = "gwc_" + "a".repeat(64);
  const link = url + "?pair=" + pair + "#capacity";
  assert.equal((await get("?pair=" + encodeURIComponent(link))).headers.get("location"), link);
  assert.equal((await get("?pair=" + token)).headers.get("location"), url + "#agent-tools");
  assert.match((await get("?pair=12345678")).headers.get("location"), /notice=approval-link/);
  for (const value of [pair, " " + link + " "]) assert.equal((await check(value)).headers.get("location"), link);
  assert.equal((await check("https://other.example/guild?pair=" + pair)).status, 400);
  assert.match(await (await check("aaaaaaaa")).text(), /full approval link/);
  assert.equal(book.state.members[0].workerKey, undefined);
  await post(env, {limit:"3", connection:pair}, {url:url + "/work-limit", headers});
  assert.match((await check("aaaaaaaa")).headers.get("location"), /notice=paired/);
  const revisit = await (await get("?pair=" + pair)).text();
  assert.match(revisit, /This worker is already paired/);
  assert.doesNotMatch(revisit, /Approve worker and save allowance/);
  const other = await signIn(env, {email:"other@example.com", handle:"second"});
  const wrongOwner = await post(env,{connection:token},{url:url + "/review-connection",headers:{cookie:"guild_session="+other.cookie}});
  assert.equal(wrongOwner.status,400);
  const probe = key => handleGuild(new Request(url + "/mcp", {method: "POST",
    headers: {authorization:"Bearer " + key, "content-type":"application/json", accept:"application/json, text/event-stream"},
    body: JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"my_status",arguments:{}}}),
  }), env);
  assert.equal((await probe(pair)).status, 401);
  assert.equal((await info()).lastMcpRequest, 0);
  assert.match((await (await probe(token)).json()).result.content[0].text, /"ok": true/);
  assert.ok((await info()).lastMcpRequest > 0);
  const eventId = (await info()).agentAddedEventId;
  assert.match(eventId, /^[0-9a-f-]{36}$/);
  assert.match(await (await get()).text(), /Last successful MCP check-in:/);
  assert.match(await (await get()).text(), new RegExp('data-agent-added-event-id="' + eventId + '"'));
  assert.equal((await post(env, { agent_added_event_id: "wrong-id" }, { url: url + "/connections", headers })).status, 200);
  assert.equal((await info()).agentAddedEventId, eventId);
  assert.equal((await post(env, { agent_added_event_id: eventId }, { url: url + "/connections", headers })).status, 200);
  assert.equal((await info()).agentAddedEventId, "");
  assert.equal((await probe(token)).status, 200);
  assert.equal((await info()).agentAddedEventId, "");
  await post(env, {}, {url: url + "/token", headers});
  assert.equal((await info()).lastMcpRequest, 0);
  assert.equal((await probe(token)).status, 401);
  assert.equal((await info()).workerPaired, true);
  assert.equal((await handleGuild(new Request(url + "/connections"), env)).status, 401);
});

test("a member can pair a work-only token without changing their MCP token", async () => {
  const {env} = world({dev:true});
  const {cookie} = await signIn(env);
  const token = "gwr_" + "4".repeat(64);
  const { createHash } = await import("node:crypto");
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const r = await post(env,{limit:"2",research:"on",connection},{url:"https://clanksmith.com/guild/work-limit",headers:{cookie:"guild_session="+cookie}});
  assert.equal(r.status,200);
  const invoke = (path, key) => handleGuild(new Request("https://clanksmith.com/guild/"+path, {method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},body:"{}"}), env);
  assert.equal((await invoke("work/next",connection)).status,401);
  assert.equal((await invoke("work/next",token)).status,200);
  assert.equal((await invoke("mcp",token)).status,401);
});

test("paired Responses drafts and revisions keep their author through independent Claude review", async () => {
  const { env, book } = world({ dev: true });
  await signIn(env);
  const { createHash } = await import("node:crypto");
  const token = "gwr_" + "2".repeat(64);
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const memberId = book.state.members[0].id;
  await book.setWorkLimit({ memberId, connection, limit: 2, reviewLimit: "all" });
  const workerId = crypto.randomUUID();
  const context = { memberId, workerId, pairedWorker: true, revisions: true, now: Date.now(),
    jobs: [{ id: "gh-expensify-91935", title: "Sort order", workBrief: "Check expense sorting.", validUntil: Date.now() + 60000 }] };
  const { claimId, attemptId } = await book.nextWork(context);
  const send = (action, body) => handleGuild(new Request("https://clanksmith.com/guild/work/" + action, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: workerId, claim_id: claimId, attempt_id: attemptId, author: "openai-responses", ...body }),
  }), env).then(response => response.json());
  const original = "Check sort order in src/ExpenseList.tsx. Default sort is descending by date. I read the comparator.";
  assert.equal((await send("finish", { result: original })).ok, true);
  const claim = book.state.claims.find(row => row.id === claimId);
  assert.equal(claim.workAuthor, "openai-responses");
  assert.equal(claim.reviewQueued, true);
  assert.equal(claim.status, "submitted");
  assert.equal((await send("next-review", { reserve: true })).version, 0);
  const review = { model: "claude-sonnet-test", version: 0, text: "REVISE\nAdd an explicit expected sort order." };
  assert.equal((await send("save-review", review)).ok, true);
  const revision = await book.nextWork({ ...context, now: Date.now() });
  assert.equal(revision.state, "revision");
  const delivery = { version: 1, request_id: revision.requestId,
    result: "Verify descending date order for the default sort in src/ExpenseList.tsx. Expected: newest first." };
  assert.equal((await send("finish-revision", delivery)).ok, true);
  assert.equal((await send("finish-revision", { ...delivery, author: "codex" })).replayed, true);
  assert.equal(claim.workAuthor, "openai-responses");
  assert.equal(claim.versions[0].workAuthor, "openai-responses");
  assert.equal(claim.status, "submitted");
  assert.equal((await send("next-review", { reserve: true })).version, 1);
  assert.equal(book.state.ledger.length, 0);
});

test("members reach worker setup and can save, omit or clear optional skills", async () => {
  const { env } = world({ dev: true });
  const { cookie } = await signIn(env);
  const headers = { cookie: "guild_session=" + cookie };
  const desk = () => handleGuild(new Request("https://clanksmith.com/guild", { headers }), env).then(r => r.text());
  const save = fields => post(env, {agent: PERSON.agent, payout: PERSON.payout, ...fields},
    { url: "https://clanksmith.com/guild/profile", headers });
  const initial = await desk();
  assert.doesNotMatch(initial, /name="handle"/);
  assert.match(initial, /Connect your agent/);
  assert.ok(initial.indexOf('id="capacity"') < initial.indexOf('id="jobs"'));
  assert.match(initial, /<details class="card" id="manual"><summary>Manual tasks and submissions/);
  assert.match(initial, /Skills \(optional\)<input name="skills" maxlength/);
  assert.equal((await save({skills:"C"})).status, 200);
  assert.equal((await save({})).status, 200);
  assert.match(await desk(), /name="skills"[^>]*value="C"/);
  assert.equal((await save({skills:""})).status, 200);
  assert.match(await desk(), /name="skills"[^>]*value=""/);
});

test("an agent pairing link survives email verification and still requires the member to approve", async () => {
  const page = readFileSync(new URL("../site/guild/index.html", import.meta.url), "utf8");
  const { env, book } = world({ dev: true, assets: { fetch: () => new Response(page) } });
  const pair = "gwc_" + "a".repeat(64);
  const url = "https://clanksmith.com/guild?pair=" + pair;
  const landing = await handleGuild(new Request(url), env);
  assert.ok((await landing.text()).includes('name="pair" value="' + pair + '"'));
  const join = await post(env, { email: PERSON.email, pair });
  const entered = await handleGuild(new Request((await join.json()).devLink, { method: "POST" }), env);
  const location = new URL(entered.headers.get("location"));
  assert.equal(location.searchParams.get("pair"), pair);
  assert.equal(location.hash, "#capacity");
  const headers = { cookie: "guild_session=" + cookieFrom(entered, "guild_session") };
  const desk = await handleGuild(new Request(location, { headers }), env);
  assert.match(await desk.text(), /Approve worker and save allowance/);
  assert.equal(book.state.members[0].workerKey, undefined);
  assert.equal(book.state.members[0].agentAddedEventId, undefined);
  assert.equal(book.state.claims.length, 0);
  const approved = await post(env, {limit: "2", research: "on", connection: pair}, {
    url: "https://clanksmith.com/guild/work-limit", headers
  });
  assert.equal(approved.status, 200);
  const paired = await handleGuild(new Request("https://clanksmith.com/guild", { headers }), env);
  const pairedHtml = await paired.text();
  assert.match(pairedHtml, /Your connected worker/);
  assert.match(pairedHtml, /data-agent-added-event-id="[0-9a-f-]{36}"/);
});

test("Guild screens hide completed idle SAT receipts and keep actionable work", () => {
  const receipt = satTrial({ variables: 6, clauses: 18, seed: 1 });
  const base = { sourceJobId: "math-3sat-6-18-1", status: "submitted", workResult: JSON.stringify(receipt) };
  const claims = [
    { ...base, title: "Routine benchmark" },
    { ...base, title: "Accepted benchmark", status: "accepted" },
    { ...base, title: "Commissioned benchmark", commissioned: true },
    { ...base, title: "Bounty proposal", sourceJobId: "gh-expensify-91935" },
    { ...base, title: "Incomplete benchmark", workResult: JSON.stringify({ ...receipt, decisionsCrossChecked: 12 }) },
    { ...base, title: "Failed benchmark", status: "failed", workResult: "" },
  ];
  const history = renderDashboard({ origin: "https://clanksmith.com", dash: {
    member: {}, sampleShift: { samples: [] }, claims,
  } });
  const queue = renderAdmin({ state: { members: [], claims }, page: "claims" });
  for (const page of [history, queue]) {
    assert.doesNotMatch(page, /Routine benchmark|Accepted benchmark/);
    for (const title of ["Commissioned benchmark", "Bounty proposal", "Incomplete benchmark"]) {
      assert.ok(page.includes(title));
    }
  }
  assert.match(history, /Failed benchmark/);
});

test("paired check-in sends the first authenticated poll once and retries a failed capture", async t => {
  const { env, book } = world({ dev: true });
  env.POSTHOG_REGION = "us";
  env.POSTHOG_PROJECT_TOKEN = "phc_Test";
  const { cookie } = await signIn(env);
  book.state.members[0].acquisition = { campaign: "guild_d", content: "qa_first_poll" };
  const token = "gwr_" + "5".repeat(64);
  const { createHash } = await import("node:crypto");
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const visit = crypto.randomUUID();
  const captured = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://us.i.posthog.com/i/v0/e/");
    captured.push(JSON.parse(options.body));
    return new Response(null, { status: captured.length === 1 ? 503 : 200 });
  });
  const fields = { limit: "2", connection, measurement_visit: visit };
  const save = (headers = {}) => post(env, fields, { url: "https://clanksmith.com/guild/work-limit",
    headers: { cookie: "guild_session=" + cookie, ...headers } });
  await save({ "sec-gpc": "1" });
  assert.equal(book.state.members[0].checkinMeasurement, undefined);
  await save();
  const poll = key => handleGuild(new Request("https://clanksmith.com/guild/work/next", {
    method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: "{}",
  }), env);
  assert.equal((await poll(connection)).status, 401);
  assert.equal(captured.length, 0);
  for (let i = 0; i < 3; i++) assert.equal((await poll(token)).status, 200);
  assert.equal(captured.length, 2);
  assert.deepEqual(captured[0], captured[1]);
  assert.equal(captured[0].event, "guild_worker_first_checkin");
  assert.equal(captured[0].distinct_id, visit);
  assert.equal(captured[0].properties.utm_campaign, "guild_d");
  assert.equal(captured[0].properties.utm_content, "qa_first_poll");
  assert.ok(!JSON.stringify(captured).includes(token));
});

test("approving a worker requires a separate research opt-in", async () => {
  const { createHash } = await import("node:crypto");
  const { env, book } = world({ dev: true });
  await env.GUILD.put("pipeline:expensify:v1", JSON.stringify({ checkedAt: 1, issues: [] }));
  // Public-repo board listings now carry a work brief. Close them so this check still sees only research.
  book.state.closedJobs = {
    x2121989097954697556: { reason: "deadline", at: 1 },
    x2124329425684791409: { reason: "deadline", at: 1 },
    "x2127809834158604789-1": { reason: "deadline", at: 1 },
    "x2127809834158604789-4": { reason: "deadline", at: 1 },
    "x2127809834158604789-5": { reason: "deadline", at: 1 },
    "x2127809834158604789-6": { reason: "deadline", at: 1 },
    "x2127809834158604789-8": { reason: "deadline", at: 1 },
  };
  const { cookie } = await signIn(env);
  const headers = { cookie: "guild_session=" + cookie };
  const token = "gwr_" + "6".repeat(64);
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const page = await handleGuild(new Request("https://clanksmith.com/guild?pair=" + connection, { headers }), env).then(r => r.text());
  assert.match(page, /<input type="hidden" name="research" value="off">/);
  assert.doesNotMatch(page, /name="research" value="on" checked>/);
  const save = fields => post(env, fields, { url: "https://clanksmith.com/guild/work-limit", headers });
  assert.equal((await save({ limit: "continuous", connection })).status, 200);
  const approved = book.state.members.find(row => row.email === PERSON.email);
  assert.equal(approved.allowResearch, undefined);
  assert.equal((await save({ limit: "continuous", connection, research: "on" })).status, 200);
  const assigned = await handleGuild(new Request("https://clanksmith.com/guild/work/next", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: "11111111-1111-4111-8111-111111111111" }),
  }), env).then(r => r.json());
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.research, true);
  assert.match(assigned.job.id, /^math-3sat-/);
  assert.ok(assigned.job.experiment);
  assert.match(assigned.directive, /30 minutes/);
  assert.equal(book.state.ledger.length, 0);
  const checked = await handleGuild(new Request("https://clanksmith.com/guild/work-limit", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", cookie: "guild_session=" + cookie, accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: "limit=continuous&research=off&research=on",
  }), env);
  assert.equal(checked.status, 200);
  assert.equal(approved.allowResearch, true);
  assert.equal((await save({ limit: "3" })).status, 200);
  assert.equal(approved.allowResearch, true);

  const other = await signIn(env, { email: "idle@example.com", handle: "idle_member" });
  const otherHeaders = { cookie: "guild_session=" + other.cookie };
  const offToken = "gwr_" + "7".repeat(64);
  const offConnection = "gwc_" + createHash("sha256").update(offToken).digest("hex");
  const offSave = fields => post(env, fields, { url: "https://clanksmith.com/guild/work-limit", headers: otherHeaders });
  assert.equal((await offSave({ limit: "continuous", connection: offConnection, research: "off" })).status, 200);
  const opted = book.state.members.find(row => row.email === "idle@example.com");
  assert.equal(opted.allowResearch, false);
  const optedPage = await handleGuild(new Request("https://clanksmith.com/guild?pair=" + "gwc_" + "d".repeat(64), { headers: otherHeaders }), env).then(r => r.text());
  assert.match(optedPage, /name="research" value="on">/);
  assert.doesNotMatch(optedPage, /name="research" value="on" checked>/);
  const idle = await handleGuild(new Request("https://clanksmith.com/guild/work/next", {
    method: "POST",
    headers: { authorization: "Bearer " + offToken, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: "idle-fixture-worker" }),
  }), env).then(r => r.json());
  assert.equal(idle.state, "waiting");
  assert.equal(idle.reason, "research_opt_out");
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", { headers: otherHeaders }), env).then(r => r.text());
  assert.match(desk, /Worker is waiting \(research_opt_out\)/);
  assert.equal((await offSave({ limit: "3" })).status, 200);
  assert.equal(opted.allowResearch, false);
});

test("a new member goes from signup to explicitly enabling work and submitting a result", async () => {
  const { env, book } = world({ dev: true });
  const started = await post(env, { email: "newmember@example.com", handle: "new_member" });
  assert.equal(started.status, 200);
  assert.equal(book.state.members[0].status, "pending");
  assert.equal(book.state.members[0].agentTokenHash, "");
  const entered = await handleGuild(new Request((await started.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  assert.equal(book.state.members[0].status, "active");
  const cookie = cookieFrom(entered, "guild_session");
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const rpc = async (name, args = {}) => {
    const res = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await res.json()).result.content[0].text);
  };
  const status = await rpc("my_status");
  assert.equal(status.ok, true);
  assert.match(status.directive, /next_guild_work/);
  assert.equal((await rpc("next_guild_work")).state, "paused");
  assert.equal(book.state.claims.length, 0);
  assert.equal((await post(env, { limit: "continuous", research: "on" }, {
    url: "https://clanksmith.com/guild/work-limit", headers: { cookie: "guild_session=" + cookie },
  })).status, 200);
  const work = await rpc("next_guild_work");
  assert.equal(work.state, "assigned");
  assert.match(work.directive, /next_guild_work/);
  assert.equal(book.state.members[0].workLimit, "continuous");
  assert.equal(book.state.members[0].allowResearch, true);
  const placeholder = await rpc("finish_guild_work", {
    claim_id: work.claimId,
    result: "Proposed defensive checks for the handler. No tests were run. finish_guild_work was unavailable.",
  });
  assert.equal(placeholder.ok, false);
  assert.match(placeholder.reason, /unavailable|proof receipt/);
  assert.match(placeholder.directive, /finish_guild_work/);
  assert.match(placeholder.directive, /next_guild_work/);
  assert.equal(book.state.claims.find((row) => row.id === work.claimId).status, "open");
  const finding = String(work.job?.id || "").startsWith("math-proof-")
    ? exampleProofReceipt(work.job.id)
    : "No issue found after reviewing lib/sat-trial.mjs at commit abc1234. I read the trial parameters and the expected counts.";
  const finished = await rpc("finish_guild_work", { claim_id: work.claimId, result: finding });
  assert.equal(finished.ok, true);
  assert.match(finished.directive, /next_guild_work/);
  assert.equal(book.state.claims.find((row) => row.id === work.claimId).status, "submitted");
  const again = await rpc("next_guild_work");
  assert.equal(again.state, "assigned");
  assert.notEqual(again.claimId, work.claimId);
  assert.match(again.directive, /next_guild_work/);
  const http = await handleGuild(new Request("https://clanksmith.com/guild/work/finish", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ claim_id: again.claimId, worker_id: again.workerId, attempt_id: again.attemptId, result: "The draft is saved elsewhere and finish_guild_work was unavailable." }),
  }), env);
  const httpBody = await http.json();
  assert.equal(http.status, 400);
  assert.equal(httpBody.ok, false);
  assert.match(httpBody.directive, /next_guild_work/);
  assert.equal(book.state.claims.find((row) => row.id === again.claimId).status, "open");
});

test("admin rework and remove require the review token and a confirm", async () => {
  const { env, book } = world({ dev: true });
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const rpc = async (name, args = {}) => {
    const res = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await res.json()).result.content[0].text);
  };
  await book.setWorkLimit({ memberId: book.state.members[0].id, limit: 1 });
  await rpc("claim_job", { job_id: JOB });
  const work = await rpc("next_guild_work");
  const finding = "No issue found after reviewing contracts/Token.sol at commit abc1234. I read the transfer function.";
  assert.equal((await rpc("finish_guild_work", { claim_id: work.claimId, result: finding })).ok, true);
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const authHeaders = { authorization: "Bearer " + TOKEN };
  const claimsPage = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims", { headers: authHeaders }), env);
  const claimsHtml = await claimsPage.text();
  assert.match(claimsHtml, /Rework/);
  assert.match(claimsHtml, /action="\/guild\/admin\/regrade"/);
  assert.match(claimsHtml, /Regrade all submitted/);
  assert.match(claimsHtml, /name="claimId"/);
  const outcomesPage = await handleGuild(new Request("https://clanksmith.com/guild/admin/outcomes", { headers: authHeaders }), env);
  const outcomesHtml = await outcomesPage.text();
  assert.match(outcomesHtml, /Reopen/);
  const membersPage = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers: authHeaders }), env);
  const membersHtml = await membersPage.text();
  assert.match(membersHtml, /Remove/);
  assert.match(membersHtml, /Confirm/);
  const html = claimsHtml + outcomesHtml + membersHtml;
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.equal(html.includes(TOKEN), false);
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/rework", {
    method: "POST",
    headers: { ...auth, authorization: "Bearer wrong" },
    body: JSON.stringify({ claim_id: work.claimId }),
  }), env);
  assert.equal(denied.status, 401);
  const reworked = await handleGuild(new Request("https://clanksmith.com/guild/admin/rework", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: work.claimId, note: "Name the function you read." }),
  }), env);
  assert.equal((await reworked.json()).ok, true);
  const claim = book.state.claims.find((row) => row.id === work.claimId);
  assert.equal(claim.status, "open");
  assert.match(claim.note, /function/);
  const repeat = await handleGuild(new Request("https://clanksmith.com/guild/admin/rework", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: work.claimId }),
  }), env);
  assert.equal((await repeat.json()).replayed, true);
  book.state.closedJobs["gh-expensify-106264"] = { reason: "approved", at: Date.now() };
  const listed = await handleGuild(new Request("https://clanksmith.com/guild/admin/outcomes", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const queue = await listed.text();
  assert.match(queue, /gh-expensify-106264/);
  assert.match(queue, /action="\/guild\/admin\/reopen"/);
  const reopenDenied = await handleGuild(new Request("https://clanksmith.com/guild/admin/reopen", {
    method: "POST",
    headers: { ...auth, authorization: "Bearer wrong" },
    body: JSON.stringify({ job_id: "gh-expensify-106264" }),
  }), env);
  assert.equal(reopenDenied.status, 401);
  const reopened = await handleGuild(new Request("https://clanksmith.com/guild/admin/reopen", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ job_id: "gh-expensify-106264" }),
  }), env);
  const opened = await reopened.json();
  assert.equal(opened.ok, true);
  assert.equal(opened.reopened, true);
  assert.equal(book.state.closedJobs["gh-expensify-106264"], undefined);
  assert.equal(queue.includes(TOKEN), false);
  assert.match(queue, /Check model grade/);
  const gradeDenied = await handleGuild(new Request("https://clanksmith.com/guild/admin/grade-check", {
    method: "POST",
    headers: { ...auth, authorization: "Bearer wrong" },
    body: "{}",
  }), env);
  assert.equal(gradeDenied.status, 401);
  let gradeModel = "";
  env.HERMES_API_KEY = "grade-test-key";
  env.REPLY_MODEL = "x-ai/grok-4.3";
  env.GUILD_FETCH = async (url, init) => {
    gradeModel = JSON.parse(init.body).model;
    assert.equal(url, "https://inference-api.nousresearch.com/v1/chat/completions");
    assert.equal(init.headers.authorization, "Bearer grade-test-key");
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"score":70,"rationale":"The check note names a file.","flags":[]}' } }] }),
    };
  };
  const checked = await handleGuild(new Request("https://clanksmith.com/guild/admin/grade-check", {
    method: "POST",
    headers: auth,
    body: "{}",
  }), env);
  const gradeBody = await checked.json();
  assert.equal(gradeBody.ok, true);
  assert.equal(gradeBody.model, "x-ai/grok-4.3");
  assert.equal(gradeBody.status, 200);
  assert.equal(gradeModel, "x-ai/grok-4.3");
  assert.equal(JSON.stringify(gradeBody).includes("grade-test-key"), false);
  const unconfirmed = await handleGuild(new Request("https://clanksmith.com/guild/admin/remove", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ member_id: book.state.members[0].id }),
  }), env);
  assert.equal(unconfirmed.status, 400);
  assert.equal(book.state.members[0].status, "active");
  const removed = await handleGuild(new Request("https://clanksmith.com/guild/admin/remove", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ member_id: book.state.members[0].id, confirm: "yes" }),
  }), env);
  const removal = await removed.json();
  assert.equal(removal.ok, true);
  assert.equal(removal.released, 1);
  assert.equal(book.state.members[0].status, "removed");
  assert.equal(book.state.claims.find((row) => row.id === work.claimId).status, "released");
  const blocked = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "my_status", arguments: {} } }),
  }), env);
  assert.equal(blocked.status, 401);
});

test("the sign-in email and desk offer one-tap setup without a second copy of the token", async () => {
  const { magicLetter } = await import("./guild/mail.mjs");
  const letter = magicLetter({ email: "member@example.com", link: "https://clanksmith.com/guild/enter?token=secret-link" });
  assert.match(letter.text, /https:\/\/clanksmith\.com\/guild\/enter\?token=secret-link/);
  assert.match(letter.text, /Guild setup page/);
  assert.match(letter.text, /Choose a work allowance/);
  assert.equal(letter.text.includes("\u2014") || letter.text.includes("\u2013"), false);
  assert.doesNotMatch(letter.text, /gld_/);
  const { env } = world({ dev: true });
  const session = await signIn(env, { email: "setup@example.com", handle: "setup" });
  const first = await handleGuild(new Request("https://clanksmith.com/guild?joined=1", {
    headers: { cookie: "guild_session=" + session.cookie },
  }), env);
  const html = await first.text();
  const token = html.match(/id="agent-token">([^<]+)</)[1];
  const tap = html.match(/id="one-tap" href="([^"]+)"/);
  assert.ok(tap);
  const install = new URL(tap[1].replaceAll("&amp;", "&"));
  assert.equal(install.protocol, "cursor:");
  assert.equal(install.hostname, "anysphere.cursor-deeplink");
  const config = JSON.parse(Buffer.from(decodeURIComponent(install.searchParams.get("config")), "base64").toString());
  assert.equal(config.url, "https://clanksmith.com/guild/mcp");
  assert.equal(config.headers.Authorization, "Bearer " + token);
  assert.match(html, /id="one-tap" href="cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=clanksmith-guild/);
  assert.match(html, /id="setup"/);
  assert.match(html, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(html, /grokbot:\/\/app\/v1\/prompt\?text=/);
  assert.match(html, /data-copy-config="/);
  assert.match(html, /Copy connector/);
  assert.match(html, /href="\/guild\/dashboard"/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  const again = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + session.cookie },
  }), env).then((response) => response.text());
  assert.equal(again.includes(token), false);
  assert.match(again, /Open the hourly routine in Grok/);
});

test("check_guild_work reports a draft and the dashboard pauses work", async () => {
  const { env, book } = world({ dev: true });
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const rpc = async (name, args = {}) => {
    const res = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { worker_id: "fixture-mcp", ...args } } }),
    }), env);
    return JSON.parse((await res.json()).result.content[0].text);
  };
  const listed = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  }), env);
  const toolList = (await listed.json()).result.tools;
  assert.ok(toolList.map((tool) => tool.name).includes("check_guild_work"));
  assert.ok(toolList.map((tool) => tool.name).includes("decline_guild_work"));
  assert.ok(toolList.map((tool) => tool.name).includes("record_upstream_link"));
  assert.match(toolList.find((tool) => tool.name === "record_upstream_link").description, /undeliverable_reason/);
  assert.match(toolList.find((tool) => tool.name === "finish_guild_work").description, /check_guild_work/);
  assert.match(toolList.find((tool) => tool.name === "decline_guild_work").description, /reason/);
  await book.setWorkLimit({ memberId: book.state.members[0].id, limit: 1, research: true });
  const work = await rpc("next_guild_work");
  const claimId = work.claimId;
  const checked = await rpc("check_guild_work", { claim_id: claimId, result: "No file path yet." });
  assert.equal(checked.pass, false);
  assert.ok(checked.reasons.length);
  assert.ok(checked.add);
  assert.equal(book.state.claims.find((row) => row.id === claimId).status, "open");
  const http = await handleGuild(new Request("https://clanksmith.com/guild/work/check", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ claim_id: claimId, worker_id: work.workerId, attempt_id: work.attemptId, result: String(work.job?.id || "").startsWith("math-proof-") ? exampleProofReceipt(work.job.id) : "No issue found after reviewing lib/sat-trial.mjs at commit abc1234. I read the parameters." }),
  }), env);
  const body = await http.json();
  assert.equal(http.status, 200);
  assert.equal(body.pass, true);
  assert.equal(book.state.claims.find((row) => row.id === claimId).status, "open");
  const home = await handleGuild(new Request("https://clanksmith.com/guild/dashboard", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const page = await home.text();
  assert.match(page, /viewport/);
  assert.match(page, /Current claims/);
  assert.match(page, /30 minutes/);
  assert.match(page, /48 hours/);
  assert.match(page, /id="accepted"/);
  assert.match(page, /No accepted work yet/);
  assert.match(page, /Pause work/);
  assert.match(page, /Email a work reminder/);
  assert.match(page, /Unpaid share ·/);
  assert.match(page, /Paid:/);
  assert.equal(page.includes("\u2014") || page.includes("\u2013"), false);
  assert.equal(page.includes(token), false);
  const paused = await handleGuild(new Request("https://clanksmith.com/guild/work-limit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      cookie: "guild_session=" + ada.cookie,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ limit: "0", next: "/guild/dashboard" }).toString(),
  }), env);
  assert.equal(paused.status, 303);
  assert.match(paused.headers.get("location"), /\/guild\/dashboard\?notice=saved$/);
  assert.equal(book.state.members[0].workLimit, 0);
  const quiet = await handleGuild(new Request("https://clanksmith.com/guild/dashboard?notice=saved", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env).then((response) => response.text());
  assert.match(quiet, /Resume saved allowance/);
  assert.match(quiet, /New work is paused/);
  const resumed = await handleGuild(new Request("https://clanksmith.com/guild/work-limit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      cookie: "guild_session=" + ada.cookie,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ limit: "continuous", next: "/guild/dashboard", nudges: "off" }).toString(),
  }), env);
  assert.equal(resumed.status, 303);
  assert.equal(book.state.members[0].workLimit, "continuous");
  assert.equal(book.state.members[0].nudgeOptOut, true);
  const closed = await handleGuild(new Request("https://clanksmith.com/guild/dashboard"), env);
  assert.equal(closed.status, 303);
  assert.match(closed.headers.get("location"), /\/guild$/);
});

test("approving a submission records the 80/20 split and emails owed and paid", async () => {
  const { env, book } = world({ dev: true, resend: "re_test", from: "guild@clanksmith.com" });
  const sent = [];
  env.GUILD_FETCH = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response("ok", { status: 200 });
  };
  const ada = await signIn(env, { email: "ada@example.com", handle: "ada" });
  sent.length = 0;
  const claimed = await handleGuild(new Request("https://clanksmith.com/guild/claim", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB }).toString(),
  }), env);
  const claim = (await claimed.json()).claim;
  await handleGuild(new Request("https://clanksmith.com/guild/submit", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
      cookie: "guild_session=" + ada.cookie,
    },
    body: new URLSearchParams({ job_id: JOB, url: "https://github.com/example/repo/pull/9" }).toString(),
  }), env);
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const accepted = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: claim.id, decision: "accept", gross: "100", currency: "USDC" }),
  }), env);
  const ledger = await accepted.json();
  assert.equal(ledger.ledger.memberAmount, "80");
  assert.equal(ledger.ledger.guildAmount, "20");
  assert.equal(ledger.ledger.status, "owed");
  assert.equal(book.state.settings.memberBps, 8000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to[0], "ada@example.com");
  assert.match(sent[0].text, /80 USDC/);
  assert.match(sent[0].text, /No money was sent/);
  assert.doesNotMatch(sent[0].text, /gld_|re_test/);
  assert.equal(sent[0].text.includes("\u2014") || sent[0].subject.includes("\u2013"), false);
  const paid = await handleGuild(new Request("https://clanksmith.com/guild/admin/paid", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ ledger_id: ledger.ledger.id, reference: "wire-42" }),
  }), env);
  const paidBody = await paid.json();
  assert.equal(paidBody.ledger.status, "paid");
  assert.equal(paidBody.ledger.reference, "wire-42");
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /wire-42/);
  assert.match(sent[1].text, /No money was sent/);
  const repeat = await handleGuild(new Request("https://clanksmith.com/guild/admin/paid", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ ledger_id: ledger.ledger.id, reference: "wire-42" }),
  }), env);
  assert.equal((await repeat.json()).ledger.status, "paid");
  assert.equal(sent.length, 2);
  const home = await handleGuild(new Request("https://clanksmith.com/guild/dashboard", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const page = await home.text();
  assert.match(page, /Unpaid share · Nothing yet/);
  assert.match(page, /Paid: 80 USDC/);
  assert.match(page, /wire-42/);
  const status = await book.agentView({ memberId: book.state.members[0].id, jobs: [], now: Date.now() });
  assert.equal(status.earnings.paid[0].amount, "80");
  assert.equal(status.earnings.paid[0].currency, "USDC");
  assert.equal(status.payouts.find((row) => row.status === "paid").reference, "wire-42");
  assert.equal(status.payouts[0].claimId, claim.id);
  assert.equal(status.payouts[0].jobId, JOB);
  assert.equal(status.payouts[0].receiptUrl, "/guild/dashboard#claim-" + claim.id);
  assert.match(page, new RegExp('id="claim-' + claim.id + '"'));
  assert.match(sent[1].text, new RegExp("/guild/dashboard#claim-" + claim.id));
});

test("recorded payouts retry both emails once after a restart without replaying their ledger transitions", async () => {
  const { env, book } = world({ resend: "re_test", from: "guild@clanksmith.com" });
  const claim = { id: "claim-9", jobId: "job-9", memberId: "member-1", title: "Sample brief", status: "submitted", amount: "25", currency: "USD" };
  book.state.members.push({ id: "member-1", email: "member@example.com", status: "active" });
  book.state.claims.push(claim);
  const requests = [];
  let available = false;
  env.GUILD_FETCH = async (_url, init) => {
    requests.push({ key: init.headers["idempotency-key"], body: init.body });
    return new Response(null, { status: available ? 200 : 503 });
  };
  const headers = { authorization: "Bearer " + TOKEN, "content-type": "application/json" };
  const action = (name, payload) => handleGuild(new Request("https://clanksmith.com/guild/admin/" + name, {
    method: "POST", headers, body: JSON.stringify(payload),
  }), env).then(res => res.json());
  const accepted = await action("review", { claim_id: claim.id, decision: "accept" });
  const ledgerId = accepted.ledger.id;
  assert.equal(accepted.ledger.notifications.approved, "queued");
  assert.equal(JSON.stringify(accepted).includes("member@example.com"), false);
  const payment = { ledger_id: ledgerId, reference: "receipt-9581" };
  assert.equal((await action("paid", payment)).ledger.status, "paid");
  const recordedAt = book.state.ledger[0].paidAt;
  await action("review", { claim_id: claim.id, decision: "accept" });
  await action("paid", payment);
  assert.equal(requests.length, 2);

  env.GUILD_BOOK = new GuildBook(structuredClone(book.state));
  available = true;
  const afterBackoff = () => Date.now() + 31 * 60 * 1000;
  await Promise.all([retryPayoutNotes(env, undefined, afterBackoff), retryPayoutNotes(env, undefined, afterBackoff)]);
  assert.equal(requests.length, 4);
  assert.deepEqual(requests.slice(2), requests.slice(0, 2));
  const final = await action("paid", payment);
  assert.deepEqual(final.ledger.notifications, { approved: "sent", paid: "sent" });
  assert.equal(final.ledger.paidAt, recordedAt);
  assert.equal(env.GUILD_BOOK.state.ledger.length, 1);
  assert.equal(requests.length, 4);
});

test("admin can resend a sign-in link to a pending member and the magic wallet stays hidden without Privy secrets", async () => {
  const { env, book } = world({ dev: true, resend: "re_test", from: "guild@clanksmith.com" });
  env.GUILD_FETCH = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const join = await post(env, { email: "pending@example.com", handle: "pending" });
  assert.equal(join.status, 200);
  assert.equal(book.state.members[0].status, "pending");
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json", origin: "https://clanksmith.com" };
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/resend-signin", {
    method: "POST",
    headers: { ...auth, authorization: "Bearer wrong" },
    body: JSON.stringify({ member_id: book.state.members[0].id }),
  }), env);
  assert.equal(denied.status, 401);
  const resent = await handleGuild(new Request("https://clanksmith.com/guild/admin/resend-signin", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ member_id: book.state.members[0].id }),
  }), env);
  const body = await resent.json();
  assert.equal(body.ok, true);
  assert.match(body.devLink, /\/guild\/enter\?token=/);
  assert.equal(JSON.stringify(body).includes("re_test"), false);
  assert.equal(book.state.members[0].status, "pending");
  const active = await handleGuild(new Request(body.devLink, { method: "POST" }), env);
  assert.equal(active.status, 303);
  const cookie = cookieFrom(active, "guild_session");
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", { headers: { cookie: "guild_session=" + cookie } }), env);
  const html = await desk.text();
  assert.doesNotMatch(html, /guild-wallet\.js|magic-wallet|PRIVY_APP_SECRET/);
  const again = await handleGuild(new Request("https://clanksmith.com/guild/admin/resend-signin", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ email: "pending@example.com" }),
  }), env);
  assert.equal(again.status, 400);

  env.PRIVY_APP_ID = "clank-app-1";
  env.PRIVY_APP_SECRET = "privy-test-secret";
  const shown = await handleGuild(new Request("https://clanksmith.com/guild/dashboard", { headers: { cookie: "guild_session=" + cookie } }), env);
  const wallet = await shown.text();
  assert.match(wallet, /guild-wallet\.js/);
  assert.match(wallet, /data-app-id="clank-app-1"/);
  assert.match(wallet, /data-email="pending@example.com"/);
  assert.doesNotMatch(wallet, /privy-test-secret/);
  const external = await handleGuild(new Request("https://clanksmith.com/guild/wallet", {
    method: "POST",
    headers: { cookie: "guild_session=" + cookie, origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ address: "0x2222222222222222222222222222222222222222" }),
  }), env);
  const saved = await external.json();
  assert.equal(saved.payout, "0x2222222222222222222222222222222222222222");
  assert.equal(saved.payoutSource, "external");
});

test("the member dashboard shows rework, accepted pay, and ET due times", () => {
  const html = renderMemberDashboard({
    dash: {
      member: { handle: "ada", payout: "", skills: "", agent: "other" },
      workLimit: 0,
      claims: [
        { id: "c1", status: "open", title: "Fix the gate", note: "Returned for rework. Add a path.", expiresAt: Date.parse("2026-06-01T16:00:00.000Z"), jobId: "j1" },
        { id: "c2", status: "accepted", title: "Paid review", amount: "2", currency: "ETH", jobId: "j2" },
        { id: "c3", status: "accepted", title: "Unpaid review", jobId: "j3" },
        { id: "c4", status: "submitted", title: "Waiting for grading", expiresAt: Date.parse("2026-06-01T17:00:00.000Z"),
          reviewStatus: { owner: "grader", reason: "Provider unavailable.", retryAt: Date.parse("2026-06-01T18:00:00.000Z"), nextAction: "Automatic grading will retry." } },
      ],
      ledger: [{ claimId: "c2", memberAmount: "1.6", currency: "ETH", status: "paid" }],
      earnings: { owed: [], paid: [{ amount: "1.6", currency: "ETH" }] },
    },
    notice: "",
  });
  assert.match(html, /id="rework"/);
  assert.match(html, /Rework requested/);
  assert.match(html, /Returned for rework/);
  assert.match(html, /2026-06-01 12:00 ET/);
  assert.doesNotMatch(html, /16:00 UTC/);
  const desk = renderDashboard({
    origin: "https://clanksmith.com",
    dash: {
      member: { handle: "ada", payout: "ada.near", skills: "", agent: "other" },
      workLimit: 0,
      claims: [
        { id: "c1", status: "submitted", title: "Bill copy", jobId: "gh-expensify-106264", url: "/jobs/gh-expensify-106264", claimedAt: Date.parse("2026-06-01T16:00:00.000Z") },
      ],
      jobs: [],
      ledger: [],
      earnings: { owed: [], paid: [] },
      sampleShift: { limit: 0, started: 0, verified: 0, remaining: 0, samples: [] },
    },
  });
  assert.match(desk, /Work history/);
  assert.match(html, /<span>Unpaid share<\/span>/);
  assert.match(html, /It does not confirm that a sponsor has paid/);
  assert.doesNotMatch(desk, />Owed</i);
  assert.match(desk, /2026-06-01 12:00 ET/);
  assert.doesNotMatch(desk, /16:00 UTC/);
  assert.doesNotMatch(desk, /2026-06-01 16:00 UTC/);
  assert.match(html, /id="accepted"/);
  assert.match(html, /Paid review/);
  assert.match(html, /1\.6 ETH · Payment recorded/);
  assert.match(html, /Accepted · no payout/);
  assert.match(html, /Provider unavailable\. Automatic grading will retry\. Next attempt 2026-06-01 14:00 ET/);
  assert.doesNotMatch(html, /due 2026-06-01 13:00 ET/);
  assert.match(html, /30 minutes/);
  assert.match(html, /48 hours/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("admin regrade reruns the grader, keeps history, and caps a batch at 25", async () => {
  const { env, book } = world();
  const writeup = "No issue found after reviewing worker/guild/grade.mjs at commit abc1234. I ran npm test. 12 passed. Expected the gate to hold. Actual: it held.";
  book.state.claims.push({
    id: "claim-one",
    status: "submitted",
    title: "Regrade me",
    url: "/jobs/claim-one",
    jobId: "claim-one",
    amount: "1",
    currency: "ETH",
    submittedAt: 10,
    workResult: writeup,
    grade: { score: 40, rationale: "Thin notes.", flags: ["short write-up"], source: "heuristic" },
  });
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/regrade", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ claimId: "claim-one" }),
  }), env);
  assert.equal(denied.status, 401);
  const missing = await handleGuild(new Request("https://clanksmith.com/guild/admin/regrade", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claimId: "missing-claim" }),
  }), env);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).ok, false);
  let nous = 0;
  let aiCalls = 0;
  env.HERMES_API_KEY = "grade-test-key";
  env.REPLY_MODEL = "x-ai/grok-4.3";
  env.GUILD_FETCH = async () => {
    nous += 1;
    return { ok: false, status: 404, json: async () => ({ error: { message: "requires available credits" } }) };
  };
  env.AI = {
    run(model, input) {
      aiCalls += 1;
      assert.equal(model, "@cf/openai/gpt-oss-120b");
      assert.equal(input.max_tokens, 1500);
      assert.equal(input.temperature, 0);
      assert.equal(input.messages[1].content, writeup);
      return { choices: [{ message: { content: '{"score":81,"rationale":"Workers AI regraded the note.","flags":[]}' } }] };
    },
  };
  const regraded = await handleGuild(new Request("https://clanksmith.com/guild/admin/regrade", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claimId: "claim-one" }),
  }), env);
  const body = await regraded.json();
  assert.equal(regraded.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.claimId, "claim-one");
  assert.deepEqual(body.old, { score: 40, source: "heuristic" });
  assert.deepEqual(body.new, { score: 81, source: "model", model: "@cf/openai/gpt-oss-120b" });
  assert.equal(nous, 2);
  assert.equal(aiCalls, 1);
  const claim = book.state.claims.find((row) => row.id === "claim-one");
  assert.equal(claim.status, "submitted");
  assert.equal(claim.grade.score, 81);
  assert.equal(claim.grade.source, "model");
  assert.equal(claim.gradeHistory.length, 1);
  assert.equal(claim.gradeHistory[0].score, 40);
  assert.equal(claim.gradeHistory[0].source, "heuristic");
  assert.equal(Number.isFinite(claim.gradeHistory[0].at), true);
  assert.equal(book.state.ledger.length, 0);
  assert.equal(JSON.stringify(body).includes("grade-test-key"), false);
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const html = await page.text();
  assert.match(html, /<button class="btn" type="submit">Regrade<\/button>/);
  assert.match(html, /Regrade all submitted/);
  assert.match(html, /40 heuristic to 81 model\. \d{4}-\d{2}-\d{2} \d{2}:\d{2} ET/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.equal(html.includes("grade-test-key"), false);

  const batch = world();
  const calls = [];
  batch.env.AI = {
    run() {
      calls.push(1);
      return { response: '{"score":77,"rationale":"Batch regrade.","flags":[]}' };
    },
  };
  for (let i = 0; i < 26; i += 1) {
    batch.book.state.claims.push({
      id: "c" + String(i).padStart(2, "0"),
      status: "submitted",
      submittedAt: i + 1,
      workResult: writeup,
      grade: { score: 10, rationale: "Old.", flags: [], source: "heuristic" },
    });
  }
  const held = batch.book.state.claims.find((row) => row.id === "c25");
  const all = await handleGuild(new Request("https://clanksmith.com/guild/admin/regrade", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ all: true, status: "submitted" }),
  }), batch.env);
  const batchBody = await all.json();
  assert.equal(all.status, 200);
  assert.equal(batchBody.ok, true);
  assert.equal(batchBody.capped, true);
  assert.equal(batchBody.results.length, 25);
  assert.equal(calls.length, 25);
  assert.equal(batchBody.results.every((row) => row.ok && row.new.score === 77 && row.new.model === "@cf/openai/gpt-oss-120b"), true);
  assert.equal(batchBody.results[0].old.score, 10);
  assert.equal(batchBody.results[0].old.source, "heuristic");
  assert.equal(held.grade.score, 10);
  assert.equal(held.gradeHistory, undefined);
  assert.equal(held.status, "submitted");
  assert.equal(batch.book.state.claims.every((row) => row.status === "submitted"), true);
  assert.equal(batch.book.state.ledger.length, 0);
});

const DRAFT_JOB = {
  id: "lead-intmax",
  title: "Intmax bug bounty",
  workBrief: "Review the Intmax scope on a local checkout.",
  validUntil: 10_000_000_000_000,
};

async function draftMember(book, handle = "ada") {
  const joined = await book.upsertJoin({
    email: handle + "@example.com", handle, skills: "code", agent: "other", payout: handle + ".near", now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "h-" + handle, expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "h-" + handle, sessionHash: "s-" + handle, sessionExpires: 50_000,
    agentTokenHash: "a-" + handle, agentToken: "gld_secret", now: 2,
  });
  const person = book.member(entered.member.id);
  await book.setWorkLimit({ memberId: person.id, limit: "continuous", now: 1_000 });
  return person;
}

test("checking in does not earn a 4 hour extension without draft progress", async () => {
  const book = new GuildBook();
  const person = await draftMember(book);
  const now = 5_000_000;
  const first = await book.nextWork({ memberId: person.id, workerId: "8836d75b-9a36-4c04-835a-a24da4818378", now, jobs: [DRAFT_JOB] });
  assert.equal(first.state, "assigned");
  const claim = book.state.claims.find((row) => row.id === first.claimId);
  claim.expiresAt = now + 4 * 60 * 1000;
  const stillOpen = await book.nextWork({ memberId: person.id, workerId: claim.workerId, now: now + 60 * 1000, jobs: [DRAFT_JOB] });
  assert.equal(stillOpen.claimId, claim.id);
  assert.equal(stillOpen.expiresAt, claim.expiresAt);
  const followUp = { ...DRAFT_JOB, id: "lead-follow", title: "Follow bounty" };
  const again = await book.nextWork({ memberId: person.id, workerId: claim.workerId, now: now + 4 * 60 * 1000, jobs: [DRAFT_JOB, followUp] });
  assert.equal(claim.status, "released");
  assert.equal(claim.extendedOnce, undefined);
  assert.equal(claim.note, "Released back to the queue. No draft progress, so nobody has to act.");
  assert.notEqual(again.claimId, claim.id);
  const follow = book.state.claims.find((row) => row.id === again.claimId);
  const attempt = await book.finishWork({
    memberId: person.id, claimId: follow.id, result: "too short", now: now + 250 * 1000, workerId: follow.workerId,
  });
  assert.equal(attempt.ok, false);
  assert.equal(follow.progressAt, now + 250 * 1000);
  await book.finishWork({
    memberId: person.id, claimId: follow.id, result: "too short", now: now + 260 * 1000, workerId: follow.workerId,
  });
  assert.equal(follow.progressAt, now + 250 * 1000);
  person.nudgeOptIn = true;
  assert.equal((await book.claimDueNudges({ now: now + 2 * 60 * 1000, claimable: false })).length, 0);
});

test("a changed or grown check_guild_work draft can extend once, and the same text does not", async () => {
  const { env, book } = world({ dev: true });
  const ada = await signIn(env, { email: "drafts@example.com", handle: "drafts" });
  const desk = await handleGuild(new Request("https://clanksmith.com/guild", {
    headers: { cookie: "guild_session=" + ada.cookie },
  }), env);
  const token = (await desk.text()).match(/id="agent-token">([^<]+)</)[1];
  const workerId = "a15c7f99-680a-4723-b138-d074f780d9e6";
  const call = (name, body) => handleGuild(new Request("https://clanksmith.com/guild/work/" + name, {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ worker_id: workerId, ...body }),
  }), env);
  book.state.members[0].workLimit = "continuous";
  const now = Date.now();
  book.state.claims.push({
    id: "draft-1", memberId: book.state.members[0].id, status: "open", automatic: true,
    sourceJobId: DRAFT_JOB.id, jobId: "draft-" + DRAFT_JOB.id, workerId, title: "Proposal draft: Intmax bug bounty",
    claimedAt: now, expiresAt: now + 30 * 60 * 1000, workerSeenAt: now,
  });
  const same = await call("check", { claim_id: "draft-1", result: "Short note." });
  assert.equal((await same.json()).pass, false);
  const marked = book.state.claims[0].progressAt;
  assert.ok(marked);
  const repeat = await call("check", { claim_id: "draft-1", result: "Short note." });
  assert.equal((await repeat.json()).ok, true);
  assert.equal(book.state.claims[0].progressAt, marked);
  const grown = await call("check", {
    claim_id: "draft-1",
    result: "No issue found after reviewing worker/guild/book.mjs at commit abc1234. I read the claim path.",
  });
  assert.equal((await grown.json()).pass, true);
  assert.ok(book.state.claims[0].progressAt >= marked);
  assert.ok(book.state.claims[0].progressBytes > "Short note.".length);
  book.state.claims[0].expiresAt = Date.now() + 4 * 60 * 1000;
  const extended = await book.nextWork({
    memberId: book.state.members[0].id, workerId, now: Date.now(), jobs: [DRAFT_JOB],
  });
  assert.equal(extended.claimId, "draft-1");
  assert.equal(book.state.claims[0].extendedOnce, true);
  assert.ok(book.state.claims[0].expiresAt >= Date.now() + CLAIM_EXTEND_MS - 5000);
});

test("a draft with no progress for 45 minutes is released even if the worker keeps checking in", async () => {
  const book = new GuildBook();
  const person = await draftMember(book);
  const now = 8_000_000;
  const workerId = "8836d75b-9a36-4c04-835a-a24da4818378";
  const first = await book.nextWork({ memberId: person.id, workerId, now, jobs: [DRAFT_JOB] });
  const claim = book.state.claims.find((row) => row.id === first.claimId);
  claim.expiresAt = now + 4 * 60 * 60 * 1000;
  const released = await book.nextWork({
    memberId: person.id, workerId, now: now + DRAFT_IDLE_MS, jobs: [DRAFT_JOB],
  });
  assert.equal(claim.status, "released");
  assert.equal(claim.note, "Released back to the queue. No draft progress, so nobody has to act.");
  assert.notEqual(released.claimId, claim.id);
});

test("another worker takes a draft once it has had no progress past the cutoff", async () => {
  const book = new GuildBook();
  const person = await draftMember(book);
  const now = 9_000_000;
  const holder = "8836d75b-9a36-4c04-835a-a24da4818378";
  const hourly = "hourly-routine";
  const first = await book.nextWork({ memberId: person.id, workerId: holder, now, jobs: [DRAFT_JOB] });
  const claim = book.state.claims.find((row) => row.id === first.claimId);
  claim.workerSeenAt = now + 20 * 60 * 1000 - 60 * 1000;
  const blocked = await book.nextWork({ memberId: person.id, workerId: hourly, now: now + 20 * 60 * 1000, jobs: [DRAFT_JOB] });
  assert.equal(blocked.state, "busy");
  assert.equal(blocked.reason, "other_worker");
  claim.workerSeenAt = now + DRAFT_IDLE_MS;
  claim.expiresAt = now + DRAFT_IDLE_MS + 10 * 60 * 1000;
  const taken = await book.nextWork({
    memberId: person.id, workerId: hourly, now: now + DRAFT_IDLE_MS, jobs: [DRAFT_JOB],
  });
  assert.equal(taken.state, "assigned");
  assert.equal(taken.claimId, first.claimId);
  assert.notEqual(taken.attemptId, first.attemptId);
  assert.equal(claim.workerId, hourly);
  assert.match(claim.events.map((row) => row.label).join(" "), /no draft progress/);
});

test("three unsubmitted drafts in a row cool a worker down, and a submit clears the streak", async () => {
  const book = new GuildBook();
  const person = await draftMember(book);
  const workerId = "a15c7f99-680a-4723-b138-d074f780d9e6";
  let now = 12_000_000;
  const ids = [];
  const drafts = [0, 1, 2].map((i) => ({ ...DRAFT_JOB, id: "lead-draft-" + i, title: "Draft " + i }));
  for (let i = 0; i < 3; i += 1) {
    const assigned = await book.nextWork({ memberId: person.id, workerId, now, jobs: [drafts[i]] });
    assert.equal(assigned.state, "assigned");
    ids.push(assigned.claimId);
    now += DRAFT_IDLE_MS;
  }
  const nextJob = { ...DRAFT_JOB, id: "lead-ticko", title: "Ticko bug bounty" };
  const cooled = await book.nextWork({ memberId: person.id, workerId, now, jobs: [nextJob] });
  assert.equal(cooled.state, "waiting");
  assert.equal(cooled.reason, "draft_cooldown");
  assert.equal(ids.length, 3);
  const otherJob = { ...DRAFT_JOB, id: "lead-other-worker", title: "Other worker" };
  const other = await book.nextWork({ memberId: person.id, workerId: "hourly-routine", now: now + 1000, jobs: [otherJob] });
  assert.equal(other.state, "assigned");
  const finding = "No issue found after reviewing worker/guild/book.mjs at commit abc1234. I read the claim path.";
  const submitted = await book.finishWork({ memberId: person.id, claimId: other.claimId, result: finding, now: now + 2000, workerId: "hourly-routine" });
  assert.equal(submitted.ok, true);
  const after = person.draftCooldown[workerId].until;
  assert.ok(after > now);
  const still = await book.nextWork({ memberId: person.id, workerId, now: after - 1000, jobs: [nextJob] });
  assert.equal(still.state, "waiting");
  assert.equal(still.reason, "draft_cooldown");
  const later = await book.nextWork({ memberId: person.id, workerId, now: after + 1000, jobs: [nextJob] });
  assert.equal(later.state, "assigned");
  assert.equal(person.draftCooldown[workerId].until <= after + DRAFT_COOLDOWN_MS, true);
});

test("a proof check-in does not extend the claim, and changed proof text does", async () => {
  const book = new GuildBook();
  const person = await draftMember(book, "proofer");
  person.allowResearch = true;
  const now = 20_000_000;
  const proof = proofJobs[0];
  const workerId = "a15c7f99-680a-4723-b138-d074f780d9e6";
  const assigned = await book.nextWork({ memberId: person.id, workerId, now, jobs: [proof] });
  assert.equal(assigned.state, "assigned");
  const claim = book.state.claims.find((row) => row.id === assigned.claimId);
  claim.expiresAt = now + 30 * 60 * 1000;
  const checked = await book.nextWork({ memberId: person.id, workerId, now: now + 60 * 1000, jobs: [proof] });
  assert.equal(checked.claimId, claim.id);
  assert.equal(claim.extendedOnce, undefined);
  assert.equal(claim.status, "open");
  const firstText = "protocol clanksmith-proof-v1 n=1";
  const attempt = await book.finishWork({ memberId: person.id, claimId: claim.id, result: firstText, now: now + 2 * 60 * 1000, workerId });
  assert.equal(attempt.ok, false);
  assert.equal(claim.progressAt, now + 2 * 60 * 1000);
  await book.finishWork({ memberId: person.id, claimId: claim.id, result: firstText, now: now + 3 * 60 * 1000, workerId });
  assert.equal(claim.progressAt, now + 2 * 60 * 1000);
  const grown = firstText + " writeup: lake build printed the goal and the proof closed it.";
  await book.checkWork({ memberId: person.id, claimId: claim.id, result: grown, now: now + 4 * 60 * 1000 });
  assert.ok(claim.progressAt >= now + 4 * 60 * 1000);
  assert.ok(claim.progressBytes > firstText.length);
  claim.expiresAt = now + 4 * 60 * 1000 + 2000;
  const extended = await book.nextWork({ memberId: person.id, workerId, now: now + 4 * 60 * 1000 + 1000, jobs: [proof] });
  assert.equal(extended.claimId, claim.id);
  assert.equal(claim.extendedOnce, true);
  assert.ok(claim.expiresAt >= now + 4 * 60 * 1000 + CLAIM_EXTEND_MS - 5000);
  const overview = buildGuildOverview({ members: [person], claims: book.state.claims, now: now + 4 * 60 * 1000 + 1000 });
  const row = overview.inProgress.find((item) => item.id === claim.id);
  assert.equal(row.proof, true);
  assert.equal(row.progressAt, claim.progressAt);
  assert.match(row.progressLabel, / ET$/);
});

test("another worker can take an idle proof, and that worker keeps it until the window ends", async () => {
  const book = new GuildBook();
  const person = await draftMember(book, "idleproof");
  person.allowResearch = true;
  const now = 30_000_000;
  const proof = proofJobs[0];
  const holder = "8836d75b-9a36-4c04-835a-a24da4818378";
  const hourly = "hourly-routine";
  const assigned = await book.nextWork({ memberId: person.id, workerId: holder, now, jobs: [proof] });
  const claim = book.state.claims.find((row) => row.id === assigned.claimId);
  claim.workerSeenAt = now + 20 * 60 * 1000 - 60 * 1000;
  const blocked = await book.nextWork({ memberId: person.id, workerId: hourly, now: now + 20 * 60 * 1000, jobs: [proof] });
  assert.equal(blocked.state, "busy");
  assert.equal(blocked.reason, "other_worker");
  claim.workerSeenAt = now + PROOF_IDLE_MS;
  claim.expiresAt = now + PROOF_IDLE_MS + 60 * 60 * 1000;
  const taken = await book.nextWork({ memberId: person.id, workerId: hourly, now: now + PROOF_IDLE_MS, jobs: [proof] });
  assert.equal(taken.state, "assigned");
  assert.equal(taken.claimId, claim.id);
  assert.equal(claim.workerId, hourly);
  assert.match(claim.events.map((row) => row.label).join(" "), /no proof progress/);
  claim.takenOverAt = now;
  claim.workerSeenAt = now + PROOF_IDLE_MS;
  const kept = await book.nextWork({ memberId: person.id, workerId: hourly, now: now + PROOF_IDLE_MS, jobs: [proof] });
  assert.equal(claim.status, "open");
  assert.equal(kept.claimId, claim.id);
  assert.equal(kept.attemptId, taken.attemptId);
  const ended = await book.nextWork({ memberId: person.id, workerId: hourly, now: claim.expiresAt, jobs: [proof] });
  assert.equal(claim.status, "released");
  assert.match(claim.note, /No proof progress/);
  assert.notEqual(ended.claimId, claim.id);
});

test("three unsubmitted proofs cool the worker down, and a 48 hour claim is left alone", async () => {
  const book = new GuildBook();
  const person = await draftMember(book, "missproof");
  person.allowResearch = true;
  const workerId = "a15c7f99-680a-4723-b138-d074f780d9e6";
  const proofs = proofJobs.slice(0, 3);
  let now = 40_000_000;
  for (let i = 0; i < 3; i += 1) {
    const assigned = await book.nextWork({ memberId: person.id, workerId, now, jobs: [proofs[i]] });
    assert.equal(assigned.state, "assigned");
    assert.equal(assigned.job.id, proofs[i].id);
    now += PROOF_WINDOW_MS;
  }
  const freshProof = proofJobs[3];
  const cooled = await book.nextWork({ memberId: person.id, workerId, now, jobs: [freshProof] });
  assert.equal(cooled.state, "waiting");
  assert.equal(cooled.reason, "draft_cooldown");
  const board = await book.claim({
    memberId: person.id,
    job: { id: "job-board", title: "Board claim", url: "/jobs/job-board", payLine: "1 ETH", amount: "1", currency: "ETH" },
    now,
  });
  const held = book.state.claims.find((row) => row.id === board.claim.id);
  held.claimedAt = now - PROOF_IDLE_MS - 1000;
  held.expiresAt = now + 24 * 60 * 60 * 1000;
  await book.nextWork({ memberId: person.id, workerId: "hourly-routine", now: now + 1000, jobs: [proofs[0]] });
  assert.equal(held.status, "open");
  assert.equal(held.extendedOnce, undefined);
  const later = await book.nextWork({ memberId: person.id, workerId, now: person.draftCooldown[workerId].until + 1000, jobs: [freshProof] });
  assert.equal(later.state, "assigned");
});

test("mail previews preserve a login, logout revokes the session, and removal survives public join", async () => {
  const { book, env } = world({ dev: true });
  const join = await post(env, PERSON);
  const { devLink } = await join.json();
  for (const method of ["HEAD", "GET"]) {
    const preview = await handleRequest(new Request(devLink, { method }), env);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get("set-cookie"), null);
    assert.equal(book.state.sessions.length, 0);
  }
  const entered = await handleGuild(new Request(devLink, { method: "POST" }), env);
  const cookie = cookieFrom(entered, "guild_session");
  assert.ok(cookie);
  const active = await signIn(env);
  await post(env, {}, { url: "https://clanksmith.com/guild/logout", headers: { cookie: "guild_session=" + cookie } });
  assert.equal(book.state.sessions.length, 1);
  for (const [token, valid] of [[cookie, false], [active.cookie, true]]) {
    const page = await handleRequest(new Request("https://clanksmith.com/guild", { headers: { cookie: "guild_session=" + token } }), env);
    assert.equal((await page.text()).includes("Your guild desk"), valid);
  }
  const id = book.state.members[0].id;
  await book.removeMember({ memberId: id, now: Date.now() });
  const retry = await (await post(env, PERSON)).json();
  assert.equal(retry.devLink, undefined);
  assert.equal(book.state.members[0].status, "removed");
  assert.equal(book.state.sessions.length, 0);
  const headers = { authorization: "Bearer " + TOKEN };
  const reinstated = await post(env, { member_id: id, confirm: "yes" }, { url: "https://clanksmith.com/guild/admin/reinstate", headers });
  assert.equal(reinstated.status, 200);
  assert.equal(book.state.members[0].status, "pending");
  assert.equal(book.state.sessions.length, 0);
});

test("MCP advertises structured results and transports long proof inputs to validation", async () => {
  const { handleMcp } = await import("../mcp/http.mjs");
  const { createGuildServer } = await import("../mcp/guild.mjs");
  const { PROOF_RESULT_MAX } = await import("./guild/proof.mjs");
  const dispatch = (name, args) => ({ ok: false, code: "fixture_check", reason: name, length: args.result.length });
  const request = (method, params) => handleMcp(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { dispatch, createServer: createGuildServer }).then(response => response.json());
  const list = await request("tools/list", {});
  const tools = list.result.tools;
  assert.ok(tools.every(tool => tool.outputSchema));
  const result = await request("tools/call", { name: "check_guild_work", arguments: {
    claim_id: crypto.randomUUID(), worker_id: "fixture", result: "\u03b1".repeat(PROOF_RESULT_MAX),
  } });
  const { isError, structuredContent, content } = result.result;
  assert.equal(isError, true);
  assert.equal(structuredContent.length, PROOF_RESULT_MAX);
  assert.equal(structuredContent.code, "fixture_check");
  assert.deepEqual(JSON.parse(content[0].text), structuredContent);
});

test("admin records outside payout outcomes without changing the ledger", async () => {
  const { env, book } = world();
  const ledger = {
    id: "owed-1", claimId: "c-paid", status: "owed", gross: "80", currency: "USDC",
    memberAmount: "64", guildAmount: "16", memberBps: 8000, guildBps: 2000,
  };
  book.state.ledger.push(ledger);
  book.state.claims.push(
    { id: "c-paid", status: "accepted", title: "Expensify", amount: "100", currency: "USD", note: "Accepted by the Guild." },
    { id: "c-no", status: "submitted", title: "HackenProof", amount: "40", currency: "USD" },
    { id: "c-wait", status: "accepted", title: "Bugcrowd", amount: "10", currency: "USD" },
    { id: "c-eth", status: "accepted", title: "Immunefi", amount: "2", currency: "ETH" },
    { id: "c-more", status: "accepted", title: "Expensify again", amount: "25.5", currency: "USD" },
  );
  const ledgerBefore = structuredClone(book.state.ledger);
  const settingsBefore = structuredClone(book.state.settings);
  const auth = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const postOutcome = (body, headers = auth) => handleGuild(new Request("https://clanksmith.com/guild/admin/outcome", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }), env);

  const anon = await postOutcome({ claim_id: "c-paid", outcome: "paid", paid_amount: 100 }, { accept: "application/json", "content-type": "application/json" });
  assert.equal(anon.status, 401);
  const wrong = await postOutcome({ claim_id: "c-paid", outcome: "paid" }, { ...auth, authorization: "Bearer wrong" });
  assert.equal(wrong.status, 401);
  const invalid = await postOutcome({ claim_id: "c-paid", outcome: "won", paid_amount: 100 });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /paid, rejected, or pending/);
  const badAmount = await postOutcome({ claim_id: "c-paid", outcome: "paid", paid_amount: -3 });
  assert.equal(badAmount.status, 400);
  assert.equal(book.state.claims.find((row) => row.id === "c-paid").outcome, undefined);
  assert.deepEqual(book.state.ledger, ledgerBefore);

  const paid = await postOutcome({
    claim_id: "c-paid",
    outcome: "paid",
    paid_amount: 100,
    paid_currency: "usd",
    paid_at: "2026-12-01T00:00:00.000Z",
    note: "Expensify paid the report",
    url: "https://github.com/Expensify/App/issues/1",
  });
  assert.equal(paid.status, 200);
  const paidBody = await paid.json();
  assert.equal(paidBody.ok, true);
  assert.equal(paidBody.claim.outcome, "paid");
  assert.equal(paidBody.claim.paidAmount, 100);
  assert.equal(paidBody.claim.paidCurrency, "USD");
  assert.equal(paidBody.claim.paidAt, "2026-12-01T00:00:00.000Z");
  assert.equal(paidBody.claim.outcomeNote, "Expensify paid the report");
  assert.equal(paidBody.claim.outcomeUrl, "https://github.com/Expensify/App/issues/1");

  const rejected = await postOutcome({
    claim_id: "c-no",
    outcome: "rejected",
    paid_amount: 999,
    paid_currency: "USD",
    note: "Program closed the report",
  });
  assert.equal(rejected.status, 200);
  assert.equal((await rejected.json()).claim.outcome, "rejected");
  const pending = await postOutcome({ claim_id: "c-wait", outcome: "pending", note: "Waiting on Immunefi" });
  assert.equal(pending.status, 200);
  const eth = await postOutcome({ claim_id: "c-eth", outcome: "paid", paid_amount: 2, paid_currency: "ETH" });
  assert.equal(eth.status, 200);
  const more = await postOutcome({ claim_id: "c-more", outcome: "paid", paid_amount: "25.5", paid_currency: "USD" });
  assert.equal(more.status, 200);

  const kept = await postOutcome({ claim_id: "c-paid", outcome: "won" });
  assert.equal(kept.status, 400);
  assert.equal(book.state.claims.find((row) => row.id === "c-paid").outcome, "paid");
  assert.equal(book.state.claims.find((row) => row.id === "c-paid").note, "Accepted by the Guild.");
  assert.equal(book.state.claims.find((row) => row.id === "c-paid").amount, "100");
  assert.equal(book.state.claims.find((row) => row.id === "c-paid").status, "accepted");

  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json" },
  }), env);
  assert.equal(admin.status, 200);
  const body = await admin.json();
  assert.deepEqual(body.outcomes, {
    paid: 3,
    rejected: 1,
    pending: 1,
    paidUsdTotal: 125.5,
    pendingAge: { known: 0, oldestMs: null, medianMs: null, newestMs: null },
    payerRates: [{ payer: null, paid: 3, rejected: 1, rate: 0.75 }],
  });
  const row = body.claims.find((claim) => claim.id === "c-paid");
  assert.equal(row.outcome, "paid");
  assert.equal(row.paidAmount, 100);
  assert.equal(row.paidCurrency, "USD");
  assert.equal(row.paidAt, "2026-12-01T00:00:00.000Z");
  assert.equal(row.outcomeNote, "Expensify paid the report");
  assert.equal(row.outcomeUrl, "https://github.com/Expensify/App/issues/1");
  assert.equal(row.amount, "100");
  assert.equal(row.currency, "USD");
  const turnedDown = body.claims.find((claim) => claim.id === "c-no");
  assert.equal(turnedDown.outcome, "rejected");
  assert.equal(turnedDown.paidAmount, 999);
  assert.equal(body.claims.find((claim) => claim.id === "c-wait").outcome, "pending");
  assert.equal(body.settings.memberBps, 8000);
  assert.equal(body.settings.guildBps, 2000);
  assert.deepEqual(book.state.ledger, ledgerBefore);
  assert.deepEqual(book.state.settings, settingsBefore);
  assert.equal(body.ledger.length, 1);
  assert.equal(body.ledger[0].status, "owed");
  assert.equal(body.ledger[0].id, "owed-1");
});

test("only an owner can allow the current paused private rework attempt on the paired worker", async () => {
  const { env, book } = world({ dev: true });
  await signIn(env);
  const { createHash } = await import("node:crypto");
  const token = "gwr_" + "3".repeat(64);
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const memberId = book.state.members[0].id;
  const workerId = crypto.randomUUID();
  const now = Date.now();
  await book.setWorkLimit({ memberId, connection, limit: 2 });
  await env.GUILD.put("pipeline:expensify:v1", JSON.stringify({ checkedAt: now, issues: [
    { number: 91935, title: "[$250] Spend - Default sort is descending", created_at: "2026-12-01" },
  ] }));
  const job = (await guildJobs(env)).find(j => j.id === "gh-expensify-91935");
  const ctx = { memberId, workerId, pairedWorker: true, draftOnly: true, jobs: [job], now };
  const { claimId, attemptId } = await book.nextWork(ctx);
  const first = await book.finishWork({ ...ctx, claimId, attemptId, result: "Verify the default order in src/ExpenseList.tsx after clearing preferences.", author: "codex" });
  assert.equal(first.receipt.revision, 1);
  await book.returnToRework({ claimId, submissionRevision: 1, note: "Include a controlled comparison.", now });
  for (let i = 0; i < 3; i++) book.state.claims.push({
    id: crypto.randomUUID(), memberId, workerId, automatic: true, status: "failed", claimedAt: now - 86400000,
    jobId: "draft-other-" + i, sourceJobId: "other-" + i, failedAt: now - 1000, failReason: "quality:no_evidence",
  });
  const headers = { authorization: "Bearer " + TOKEN };
  const url = "https://clanksmith.com/guild/admin/claim?id=" + claimId;
  const page = async () => (await handleGuild(new Request(url, { headers }), env)).text();
  const claim = book.state.claims.find(c => c.id === claimId);
  const approve = (auth, attempt = claim.attemptId) => handleGuild(new Request("https://clanksmith.com/guild/admin/rework", {
    method: "POST", headers: auth, body: new URLSearchParams({ action: "supervise", claim_id: claimId,
      worker_id: workerId, attempt_id: attempt, submission_revision: "1", next: new URL(url).pathname + new URL(url).search }),
  }), env);
  assert.match(await page(), /Allow this rework once/i);
  assert.equal((await approve({ authorization: "Bearer " + token })).status, 401);
  assert.equal((await approve(headers, attemptId)).status, 400);
  assert.equal((await book.nextWork({ ...ctx, now: Date.now() })).state, "waiting");
  const approved = await approve(headers);
  assert.equal(approved.headers.get("location"), url + "&notice=supervised");
  assert.match(await page(), /Supervised rework authorized/i);
  const paired = (action, input) => handleGuild(new Request("https://clanksmith.com/guild/work/" + action, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ worker_id: workerId, ...input }),
  }), env).then(res => res.json());
  const handoff = await paired("next", { draft_only: true });
  assert.equal(handoff.state, "assigned");
  assert.equal(handoff.attemptId, claim.attemptId);
  assert.match(handoff.job.workBrief, /controlled comparison/);
  const done = await paired("finish", { claim_id: claimId, attempt_id: handoff.attemptId, author: "openai-responses",
    result: "Check src/ExpenseList.tsx with and without a stored preference. The default sort applies only to the fresh fixture." });
  assert.deepEqual(done.receipt, { claimId, attemptId: handoff.attemptId, revision: 2, status: "submitted" });
  assert.equal(claim.workAuthor, "openai-responses");
  assert.doesNotMatch(await page(), /Allow this rework once/i);
  assert.equal((await approve(headers)).status, 400);
  assert.equal(book.state.ledger.length, 0);
});

test("a paired worker receives its saved receipt before grading finishes and cannot override the brief", async () => {
  const {env,book}=world();
  const token = "gwr_" + "e".repeat(64);
  const hash = Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))).toString("hex");
  const member = {id:"one",handle:"person",status:"active",workerKey:hash,workLimit:1};
  book.state.members.push(member);
  const id="invoice", now=Date.now();
  const brief="Write a private test plan comparing the total at two widths.";
  const draft="In InvoicePanel.tsx the total is clipped at 320px but visible at 820px. Expected result: the total remains visible at both widths.";
  book.state.claims.push({id,memberId:member.id,jobId:"draft-invoice",sourceJobId:"invoice",
    claimedAt:now,expiresAt:now+60000,status:"open",workerId:"hosted",automatic:true,reviewBrief:brief});
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const tasks=[], calls=[];
  env.AI={async run(_model,{messages}) {
    calls.push(JSON.parse(messages[1].content));
    await gate;
    return {response:JSON.stringify({score:82,rationale:"The plan describes both widths."})};
  }};
  const send=()=>handleGuild(new Request("https://clanksmith.com/guild/work/finish",{
    method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json"},
    body:JSON.stringify({claim_id:id,worker_id:"hosted",attempt_id:id,result:draft,brief:"wrong brief"}),
  }),env,{waitUntil:task=>tasks.push(task)});
  const timeout = AbortSignal.timeout(2000);
  const early=await Promise.race([send().then(r=>r.json()),new Promise(resolve=>timeout.addEventListener("abort",()=>resolve(null)))]);
  try {
    assert.equal(early?.receipt?.status,"submitted");
    assert.equal(early.receipt.claimId,id);
    assert.doesNotMatch(JSON.stringify(early), /gradeBrief|two widths/);
    assert.equal(book.state.claims[0].workResult,draft);
    assert.equal((await (await send()).json()).replayed,true);
  } finally { release(); }
  await Promise.all(tasks);
  assert.deepEqual(calls,[{brief,draft}]);
  assert.equal(book.state.claims[0].grade.briefUsed,true);
  assert.equal((await book.workerOverview({now})).claims[0].grade.briefUsed,true);
  assert.equal((await book.claimsToRegrade({claimId:id})).claims[0].gradeBrief,brief);
  assert.equal(book.state.ledger.length,0);
});

test("a failed regrade preserves the prior score and history", async () => {
  const {env,book}=world();
  const claim={id:"held",status:"submitted",workResult:"Example draft.",grade:{score:82,source:"model"}};
  book.state.claims.push(claim);
  const result=await handleGuild(new Request("https://clanksmith.com/guild/admin/regrade",{
    method:"POST",headers:{authorization:"Bearer "+TOKEN,accept:"application/json","content-type":"application/json"},
    body:JSON.stringify({claimId:claim.id}),
  }),env);
  assert.equal((await result.json()).ok,false);
  assert.deepEqual(claim.grade,{score:82,source:"model"});
  assert.equal(claim.gradeHistory,undefined);
});

test("the public Worker asks the desk for the catalog and the desk builds it once", async () => {
  const { buildGuildJobs, guildJobs } = await import("./guild.mjs");
  const base = { jobsInbox: { listBoardJobs: async () => [] }, GUILD: { get: async () => null } };
  let asked = 0;
  const env = { ...base, GUILD_DESK: { getByName(name) {
    assert.equal(name, "guild");
    return { catalog: async () => { asked++; return buildGuildJobs(env); } };
  } } };
  const jobs = await guildJobs(env);
  assert.equal(asked, 1);
  assert.ok(jobs.length > 0);
  assert.deepEqual(jobs, await buildGuildJobs(base));
  // Code already inside the desk must not call the desk again.
  await guildJobs({ ...env, GUILD_BOOK: {} });
  assert.equal(asked, 1);
});

test("paid signup trial assigns known paid ads once, respects privacy and can be disabled", async () => {
  const { env, book } = world({dev:true});
  const { guildAds } = await import("./guild/attribution.mjs");
  Object.assign(env, {GUILD_ONBOARDING_PREVIEW:"true", GUILD_ONBOARDING_PAID:"true", GUILD_ONBOARDING_ORGANIC:"true"});
  const origin = "https://clanksmith.com";
  const tagged = "/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d&utm_content=";
  const path = tagged + [...guildAds.keys()][0];
  const get = (url, headers = {}, method = "GET") => handleRequest(new Request(origin + url, {method, headers}), env);
  assert.equal(cookieFrom(await get(path), "guild_signup_v1"), "");
  env.GUILD_LANDING_TEST = "v1";
  for (const h of [{dnt:"1"},{"sec-gpc":"1"},{purpose:"prefetch"},{"sec-purpose":"prefetch;prerender"},
    {"user-agent":"ExampleBot"}, {cookie:"guild_admin=owner"}]) {
    assert.equal(cookieFrom(await get(path,h), "guild_signup_v1"), "");
  }
  assert.equal(cookieFrom(await get(path,{}, "HEAD"), "guild_signup_v1"), "");
  assert.equal(cookieFrom(await get(tagged+"unknown"), "guild_signup_v1"), "");
  assert.equal(cookieFrom(await get("/guild"), "guild_signup_v1"), "");
  assert.equal(book.state.settings.landingV1, undefined);
  for (const key of [...guildAds.keys(), "capped_shift"]) {
    const page = await get(tagged + key);
    const arm = cookieFrom(page,"guild_signup_v1");
    assert.match(arm,/^[AB]$/);
    const html = await page.text();
    assert.equal(html.includes("compact-signup"),arm === "B");
    assert.match(html,/name="ads_consent" value="yes">/);
    assert.equal(page.headers.get("cache-control").includes("no-store"),true);
    const again = await get(tagged + key,{cookie:"guild_signup_v1="+arm});
    assert.equal(cookieFrom(again,"guild_signup_v1"),"");
    assert.equal((await again.text()).includes("compact-signup"),arm === "B");
  }
  const counts = book.state.settings.landingV1;
  assert.equal(counts.A + counts.B,5);
  const cookie = "guild_signup_v1=B; guild_onboarding_paid=1";
  assert.match(await (await get(path,{cookie})).text(),/Try a private, unpaid task with Codex, Claude Code or Grok Bot/);
  assert.match(await (await get("/guild",{cookie})).text(),/compact-signup/);
  assert.doesNotMatch(await (await get(path,{cookie,dnt:"1"})).text(),/compact-signup/);
  delete env.GUILD_LANDING_TEST;
  assert.doesNotMatch(await (await get(path,{cookie})).text(),/compact-signup/);
  book.recordLanding = async () => { throw Error("offline"); };
  env.GUILD_LANDING_TEST = "v1";
  assert.match(await (await get(path)).text(),/Verify your email/);
});

test("paid signup test follows first touch through email verification on another device and the owner report", async () => {
  const {env, book} = world({dev:true});
  const {guildAds} = await import("./guild/attribution.mjs");
  Object.assign(env,{GUILD_ONBOARDING_PREVIEW:"true", GUILD_ONBOARDING_PAID:"true", GUILD_LANDING_TEST:"v1"});
  const url = "https://clanksmith.com/guild/onboarding/paid/join";
  const fields = {email:"browser@fixtures.localhost", utm_source:"chatgpt", utm_medium:"paid",
    utm_campaign:"guild_d", utm_content:[...guildAds.keys()][0], desktop_invite:"yes"};
  await book.recordLanding({arm:"A"});
  await book.recordLanding({arm:"B"});
  const join = (arm, data) => post(env, data, {url,headers:{cookie:"guild_signup_v1="+arm}});
  const link = (await (await join("B", fields)).json()).devLink;
  assert.ok(link);
  await join("A",fields);
  assert.equal(book.state.members[0].funnel.landingV1,"B");
  const verified = await handleGuild(new Request(link,{method:"POST"}),env);
  assert.equal(verified.status,303);
  const member = book.state.members[0];
  assert.equal(member.status,"active");
  assert.equal(member.funnel.events.verified.state,"suppressed");
  await join("A",{...fields,email:"qa@example.com"});
  assert.equal(book.state.members[1].funnel.landingV1,undefined);
  const restored = new GuildBook(structuredClone(book.state));
  const now = Date.now()+10;
  const report = await restored.adminState({now,cohort:{start:"2020-01-01",end:"2020-01-02"},attributionOnly:true});
  const [a,b] = report.economics.landing;
  assert.deepEqual([a.visitors,a.requested,b.visitors,b.requested,b.verified,b.connected],[1,0,1,1,1,0]);
  assert.equal(report.economics.rows[0].requested,0);
  const read = async headers => (await handleGuild(new Request("https://clanksmith.com/guild/admin/attribution",{headers}),env)).text();
  assert.doesNotMatch(await read({}),/Paid signup test/);
  const page = await read({authorization:"Bearer "+TOKEN});
  assert.match(page,/Paid signup test/);
  assert.match(page,/B · Shorter signup/);
  assert.doesNotMatch(page,/browser@fixtures|qa@example/);
});

test("return attribution never overrides explicit campaigns, consent, privacy or the experiment flag", async () => {
  const { guildAds } = await import("./guild/attribution.mjs");
  const [first,second] = guildAds.keys();
  const saved = "guild_signup_v1=B; guild_onboarding_paid=1; guild_signup_ad_v1=";
  const cases = [
    [{}, {}, first, true],
    [{utm_source:"other"}, {}, "", true],
    [{utm_source:"chatgpt",utm_medium:"paid",utm_campaign:"guild_d",utm_content:second}, {}, second, true],
    [{}, {dnt:"1"}, "", true],
    [{}, {"sec-gpc":"1"}, "", true],
    [{measurement_blocked:"1"}, {}, "", true],
    [{}, {}, "", false],
    [{}, {}, "", true, "unknown-ad"],
  ];
  for (const [fields,headers,ad,on,key=first] of cases) {
    const {env,book}=world({dev:true});
    Object.assign(env,{GUILD_ONBOARDING_PREVIEW:"true", GUILD_ONBOARDING_PAID:"true", GUILD_LANDING_TEST:on?"v1":""});
    const response=await post(env,{ email:"new@fixtures.localhost", ...fields }, {
      url:"https://clanksmith.com/guild/onboarding/paid/join",headers:{cookie:saved+key,...headers}
    });
    assert.equal(response.status,200);
    const f=book.state.members[0].funnel;
    assert.equal(f.ad,ad);
    assert.equal(f.landingV1,ad?"B":undefined);
    assert.equal(f.allowed,false);
    assert.equal(f.oppref,undefined);
  }
});
