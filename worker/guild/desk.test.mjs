import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { HEARTBEAT_STALE_MS } from "./capacity.mjs";
import { handleGuild } from "../guild.mjs";
import { renderDashboard, renderMemberDashboard } from "./pages.mjs";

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
      X_REVIEW_TOKEN: "review-secret",
      GUILD_DEV_LINKS: "true",
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    },
  };
}

function cookieFrom(response) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(/guild_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function signIn(env) {
  const response = await handleGuild(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "ada@example.com" }),
  }), env);
  assert.equal(response.status, 200);
  const entered = await handleGuild(new Request((await response.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  return cookieFrom(entered);
}

function baseDash(spareCapacity) {
  return {
    member: { handle: "ada", payout: "ada.near", skills: "", agent: "other" },
    workLimit: 1,
    workStarts: 0,
    jobs: [{ id: "job-1", title: "Fix the gate", url: "/jobs/job-1", payLine: "10 USDC", state: "open" }],
    claims: [{ id: "c1", status: "open", title: "Review the gate", jobId: "j2", url: "/jobs/j2", claimedAt: Date.parse("2026-06-01T16:00:00.000Z") }],
    ledger: [],
    earnings: { owed: [{ amount: "4", currency: "USDC" }], paid: [] },
    sampleShift: { limit: 0, started: 0, verified: 0, remaining: 0, samples: [] },
    spareCapacity,
  };
}

const offline = { online: false, stale: false, openSlots: 0, activeClaims: 0, set: false, lastSeen: null };
const stale = { online: false, stale: true, openSlots: 1, activeClaims: 0, set: true, lastSeen: 1, maxConcurrent: 1, hoursPerWeek: 4 };
const online = { online: true, stale: false, openSlots: 1, activeClaims: 0, set: true, lastSeen: Date.now(), maxConcurrent: 1, hoursPerWeek: 4 };

function between(html, start, end) {
  const from = html.indexOf(start);
  const to = end ? html.indexOf(end, from) : html.length;
  assert.ok(from >= 0, start);
  assert.ok(to > from, end || "end");
  return html.slice(from, to);
}

test("an offline or stale desk leads with the Guild Doctor download and folds the rest", () => {
  for (const spare of [offline, stale, undefined]) {
    const html = renderDashboard({ origin: "https://clanksmith.com", dash: baseDash(spare) });
    assert.match(html, /id="doctor-nav"/);
    assert.match(html, /data-doctor-download/);
    assert.match(html, /Download Guild Doctor/);
    assert.match(html, /href="\/guild\/doctor\/download"/);
    assert.ok(html.indexOf('id="doctor"') < html.indexOf('id="now"'));
    assert.ok(html.indexOf('id="now"') < html.indexOf('id="capacity"'));
    assert.ok(html.indexOf('id="capacity"') < html.indexOf('id="jobs"'));
    assert.match(html, /id="doctor-downloads"/);
    assert.match(html, /data-os="mac"[^>]*href="\/guild\/doctor\/download\/mac"/);
    assert.match(html, /data-os="windows"[^>]*href="\/guild\/doctor\/download\/windows"/);
    assert.match(html, /data-os="linux"[^>]*href="\/guild\/doctor\/download\/linux"/);
    assert.match(html, /Download for macOS/);
    assert.match(html, /npx -y clanksmith-guild-doctor@latest/);
    assert.match(html, /Installers are unsigned/);
    assert.match(html, /SmartScreen/);
    assert.match(html, /Gatekeeper/);
    assert.match(html, /Rosetta/);
    assert.match(html, /Install Guild Doctor/);
    assert.match(html, /Guild Doctor is offline until it checks in\. <a href="#doctor">Download Guild Doctor<\/a>/);
    assert.match(html, /<details class="card" id="capacity"/);
    assert.match(html, /<details class="card" id="token"/);
    assert.match(html, /<details class="card" id="claims"/);
    assert.match(html, /<details class="card" id="earnings"/);
    assert.match(html, /<details class="card" id="profile"/);
    assert.match(html, /Connect your agent/);
    assert.match(html, /Save work volume/);
    assert.match(html, /Your agent picks up eligible jobs/);
    const now = between(html, 'id="now"', 'id="capacity"');
    assert.match(now, /Review the gate/);
    assert.match(now, /Unpaid share · 4 USDC/);
    assert.match(now, /Paid: Nothing yet/);
    assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  }
  const staleHtml = renderDashboard({ origin: "https://clanksmith.com", dash: baseDash(stale) });
  assert.match(staleHtml, /Guild Doctor last checked in too long ago/);
  const quietHtml = renderDashboard({ origin: "https://clanksmith.com", dash: baseDash(offline) });
  assert.match(quietHtml, /Guild Doctor has not checked in/);
});

test("an online Guild Doctor collapses to a reinstall line and the header link stays", () => {
  const html = renderDashboard({ origin: "https://clanksmith.com", dash: baseDash(online) });
  assert.match(html, /id="doctor-nav"/);
  assert.match(html, /data-doctor-download/);
  assert.match(html, /Guild Doctor online, reinstall/);
  assert.match(html, /Guild Doctor heartbeat is online\. <a href="#doctor">Reinstall<\/a>/);
  assert.doesNotMatch(html, /id="doctor-downloads"/);
  assert.doesNotMatch(html, /Install Guild Doctor/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("the current job form sits in Current work and is not repeated lower down", () => {
  const html = renderDashboard({
    origin: "https://clanksmith.com",
    dash: {
      ...baseDash(offline),
      jobs: [{ id: "job-yours", title: "Review the payout gate", url: "/jobs/job-yours", payLine: "80 USDC", state: "yours", expiresAt: Date.parse("2026-12-20T12:00:00.000Z") }],
      claims: [],
    },
  });
  const now = between(html, 'id="now"', 'id="capacity"');
  assert.match(now, /Review the payout gate/);
  assert.match(now, /action="\/guild\/submit"/);
  const jobs = html.slice(html.indexOf('id="jobs"'));
  assert.doesNotMatch(jobs, /action="\/guild\/submit"/);
  assert.match(jobs, /Shown at the top of this desk/);
});

test("pairing keeps the work volume form open", () => {
  const html = renderDashboard({
    origin: "https://clanksmith.com",
    pairing: "gwc_" + "a".repeat(64),
    dash: baseDash(offline),
  });
  assert.match(html, /<details class="card" id="capacity"[^>]*open/);
  assert.match(html, /Approve your worker/);
  assert.match(html, /Approve worker and save allowance/);
});

test("the member dashboard header links to the Guild Doctor download", () => {
  const html = renderMemberDashboard({ dash: baseDash(online), notice: "" });
  assert.match(html, /id="doctor-nav"/);
  assert.match(html, /data-doctor-download/);
  assert.match(html, /href="\/guild\/doctor\/download"/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("guild.js sends the header download to the detected OS", () => {
  const script = readFileSync(new URL("../../site/guild.js", import.meta.url), "utf8");
  assert.match(script, /data-doctor-download/);
  assert.match(script, /\/guild\/doctor\/download\//);
  assert.match(script, /doctor-downloads/);
  assert.match(script, /Windows/);
  assert.match(script, /Mac/);
  assert.equal(script.includes("\u2014") || script.includes("\u2013"), false);
});

test("a signed-in desk follows the heartbeat: card when offline or stale, line when online", async () => {
  const { env, book } = world();
  const cookie = await signIn(env);
  const token = book.state.members[0].revealToken;
  assert.match(token, /^gld_/);
  const headers = { cookie: "guild_session=" + cookie };
  const desk = () => handleGuild(new Request("https://clanksmith.com/guild", { headers }), env).then((response) => response.text());
  const first = await desk();
  assert.match(first, /Install Guild Doctor/);
  assert.match(first, /id="doctor-downloads"/);
  assert.ok(first.indexOf('id="doctor"') < first.indexOf('id="now"'));
  const beat = await handleGuild(new Request("https://clanksmith.com/guild/doctor/heartbeat", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ version: "0.1.0" }),
  }), env);
  assert.equal(beat.status, 200);
  const live = await desk();
  assert.match(live, /Guild Doctor online, reinstall/);
  assert.match(live, /id="doctor-nav"/);
  assert.doesNotMatch(live, /Install Guild Doctor/);
  book.state.members[0].doctorHeartbeat.at = Date.now() - HEARTBEAT_STALE_MS - 1000;
  const aged = await desk();
  assert.match(aged, /Guild Doctor last checked in too long ago/);
  assert.match(aged, /id="doctor-downloads"/);
});
