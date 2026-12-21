import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { guildAds, firstTouch, milestone, leaseEvents, finishEvent } from "./attribution.mjs";
import { createHash } from "node:crypto";
import { conversionEvent, endpoint } from "./conversions.mjs";
import { renderAdmin } from "./pages.mjs";
import { GuildBook } from "./book.mjs";
import { handleRequest } from "../site.mjs";

const WAKE = "https://wake.example/hook";
const AUTH = "Bearer wake-secret";

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

function background() {
  const jobs = [];
  return {
    ctx: { waitUntil(promise) { jobs.push(Promise.resolve(promise)); } },
    async drain() {
      while (jobs.length) await Promise.all(jobs.splice(0, jobs.length));
    },
  };
}

function harness(extra = {}) {
  const calls = [];
  const book = new GuildBook();
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    RESEND_API_KEY: "re_test",
    GUILD_MAIL_FROM: "guild@clanksmith.com",
    GUILD_DEV_LINKS: "true",
    CHAT_WAKE_URL: WAKE,
    CHAT_WAKE_AUTH: AUTH,
    GUILD_FETCH: async (url, init) => {
      calls.push({ url: String(url), init });
      const key = init?.headers?.["idempotency-key"] || "";
      if (String(url) === WAKE) return extra.wake ? extra.wake(calls) : new Response(null, { status: 204 });
      if (String(key).startsWith("guild-signup/") && extra.mail) return extra.mail(calls);
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers: { "content-type": "application/json" } });
    },
    ...extra.env,
  };
  return { book, calls, env };
}

function post(env, fields, ctx) {
  return handleRequest(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  }), env, { ctx });
}

function enter(env, link, ctx) {
  return handleRequest(new Request(link, { method: "POST" }), env, { ctx });
}

function signupCalls(calls) {
  return calls.filter((call) => {
    const key = call.init?.headers?.["idempotency-key"] || "";
    return String(key).startsWith("guild-signup/") || call.url === WAKE;
  });
}

function letters(calls) {
  return calls.filter((call) => String(call.init?.headers?.["idempotency-key"] || "").startsWith("guild-signup/"));
}

function hooks(calls) {
  return calls.filter((call) => call.url === WAKE);
}

function body(call) {
  return JSON.parse(call.init.body);
}

const ADA = {
  email: "ada@example.com",
  handle: "ada",
  utm_source: "chatgpt",
  utm_medium: "paid",
  utm_campaign: "guild_d",
  utm_content: "ad1",
};

test("a new member is alerted once when they ask to join and once when they first verify", async () => {
  const { book, calls, env } = harness();
  const bg = background();
  const first = await post(env, ADA, bg.ctx);
  assert.equal(first.status, 200);
  const joined = await first.json();
  assert.equal(joined.ok, true);
  await bg.drain();

  const requestedMail = letters(calls);
  const requestedHooks = hooks(calls);
  assert.equal(requestedMail.length, 1);
  assert.equal(requestedHooks.length, 1);
  const member = book.state.members.find((row) => row.email === "ada@example.com");
  const letter = body(requestedMail[0]);
  assert.equal(letter.from, "guild@clanksmith.com");
  assert.deepEqual(letter.to, ["v@ug.hn"]);
  assert.equal(letter.subject, "New Clanksmith Guild signup: ada@example.com (requested)");
  assert.match(letter.text, /Email: ada@example.com/);
  assert.match(letter.text, /Handle: ada/);
  assert.match(letter.text, /Stage: requested/);
  assert.match(letter.text, /UTM source: chatgpt/);
  assert.match(letter.text, /UTM medium: paid/);
  assert.match(letter.text, /UTM campaign: guild_d/);
  assert.match(letter.text, /UTM content: ad1/);
  assert.match(letter.text, new RegExp("Time: " + member.createdAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(letter.text, /Review: https:\/\/clanksmith.com\/guild\/admin/);
  assert.equal(letter.text.includes("\u2014"), false);
  assert.equal(letter.subject.includes("\u2014"), false);
  assert.equal(requestedMail[0].init.headers["idempotency-key"], "guild-signup/" + member.id + "/requested");
  assert.equal(requestedMail[0].init.headers.authorization, "Bearer re_test");
  const notice = body(requestedHooks[0]);
  assert.deepEqual(notice, {
    type: "guild_signup",
    stage: "requested",
    member_id: member.id,
    email: "ada@example.com",
    handle: "ada",
    utm: { source: "chatgpt", medium: "paid", campaign: "guild_d", content: "ad1" },
    at: member.createdAt,
  });
  assert.equal(requestedHooks[0].init.headers.authorization, AUTH);
  assert.equal(requestedHooks[0].init.method, "POST");

  const again = await post(env, ADA, bg.ctx);
  assert.equal(again.status, 200);
  await bg.drain();
  assert.equal(letters(calls).length, 1);
  assert.equal(hooks(calls).length, 1);

  env.SIGNUP_ALERT_TO = "alerts@ug.example";
  const second = await post(env, { ...ADA, email: "bea@example.com", handle: "bea" }, bg.ctx);
  assert.equal(second.status, 200);
  await bg.drain();
  const beaLetter = letters(calls).map(body).find((row) => row.subject.includes("bea@example.com"));
  assert.equal(beaLetter.subject, "New Clanksmith Guild signup: bea@example.com (requested)");
  assert.deepEqual(beaLetter.to, ["alerts@ug.example"]);
  assert.equal(letters(calls).length, 2);
  assert.equal(hooks(calls).length, 2);

  const entered = await enter(env, joined.devLink, bg.ctx);
  assert.equal(entered.status, 303);
  await bg.drain();
  const verifiedMail = letters(calls).map((call) => ({ call, letter: body(call) })).filter((row) => row.letter.subject.includes("(verified)"));
  const verifiedHooks = hooks(calls).map(body).filter((row) => row.stage === "verified");
  assert.equal(verifiedMail.length, 1);
  assert.equal(verifiedMail[0].letter.subject, "New Clanksmith Guild signup: ada@example.com (verified)");
  assert.match(verifiedMail[0].letter.text, /Stage: verified/);
  assert.match(verifiedMail[0].letter.text, /UTM campaign: guild_d/);
  assert.match(verifiedMail[0].letter.text, /Review: https:\/\/clanksmith.com\/guild\/admin/);
  assert.equal(verifiedMail[0].call.init.headers["idempotency-key"], "guild-signup/" + member.id + "/verified");
  assert.equal(verifiedHooks.length, 1);
  assert.equal(verifiedHooks[0].member_id, member.id);
  assert.equal(verifiedHooks[0].email, "ada@example.com");
  assert.equal(verifiedHooks[0].handle, "ada");
  assert.equal(verifiedHooks[0].at, member.updatedAt);
  assert.deepEqual(verifiedHooks[0].utm, { source: "chatgpt", medium: "paid", campaign: "guild_d", content: "ad1" });

  const repeat = await enter(env, joined.devLink, bg.ctx);
  assert.equal(repeat.status, 400);
  await bg.drain();
  assert.equal(letters(calls).filter((call) => body(call).subject.includes("(verified)")).length, 1);
  assert.equal(hooks(calls).map(body).filter((row) => row.stage === "verified").length, 1);
});

test("a honeypot and a repeat sign-in do not alert", async () => {
  const { book, calls, env } = harness();
  const bg = background();
  const bot = await post(env, { ...ADA, guild_hp: "filled" }, bg.ctx);
  assert.equal(bot.status, 200);
  assert.deepEqual(await bot.json(), { ok: true, sent: true });
  await bg.drain();
  assert.equal(signupCalls(calls).length, 0);
  assert.equal(book.state.members.length, 0);

  const joined = await (await post(env, ADA, bg.ctx)).json();
  await bg.drain();
  await enter(env, joined.devLink, bg.ctx);
  await bg.drain();
  const afterVerify = signupCalls(calls).length;
  assert.equal(afterVerify, 4);

  const resign = await post(env, ADA, bg.ctx);
  assert.equal(resign.status, 200);
  const next = await resign.json();
  assert.ok(next.devLink);
  await bg.drain();
  const back = await enter(env, next.devLink, bg.ctx);
  assert.equal(back.status, 303);
  await bg.drain();
  assert.equal(signupCalls(calls).length, afterVerify);

  const trap = await post(env, { ...ADA, email: "bot@example.com", guild_hp: "x" }, bg.ctx);
  assert.equal(trap.status, 200);
  await bg.drain();
  assert.equal(signupCalls(calls).length, afterVerify);
  assert.equal(book.state.members.some((row) => row.email === "bot@example.com"), false);
});

test("the join response returns before signup alerts finish", { timeout: 1500 }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let sawAlert = false;
  const { calls, env } = harness({
    wake() {
      sawAlert = true;
      return gate.then(() => new Response(null, { status: 204 }));
    },
    mail() {
      sawAlert = true;
      return gate.then(() => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    },
  });
  const bg = background();
  const response = await post(env, ADA, bg.ctx);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  release();
  await bg.drain();
  assert.equal(sawAlert, true);
  assert.equal(letters(calls).length, 1);
  assert.equal(hooks(calls).length, 1);
});

test("an imported email alerts when it first verifies, not when the form is submitted", async () => {
  const { book, calls, env } = harness();
  const bg = background();
  await book.importWaitlist({ signups: [{ id: "old", email: "wait@example.com", handle: "waiter", agent: "codex" }] });
  const joined = await (await post(env, { email: "wait@example.com", handle: "waiter" }, bg.ctx)).json();
  await bg.drain();
  assert.equal(signupCalls(calls).length, 0);
  const entered = await enter(env, joined.devLink, bg.ctx);
  assert.equal(entered.status, 303);
  await bg.drain();
  assert.deepEqual(letters(calls).map(body).map((letter) => letter.subject), [
    "New Clanksmith Guild signup: wait@example.com (verified)",
  ]);
  assert.deepEqual(hooks(calls).map(body).map((notice) => notice.stage), ["verified"]);
});

test("the cron retries a failed alert channel and does not resend a channel that landed", async () => {
  let mailStatus = 502;
  const { calls, env } = harness({
    mail: () => new Response("no", { status: mailStatus }),
  });
  const bg = background();
  const response = await post(env, ADA, bg.ctx);
  assert.equal(response.status, 200);
  await bg.drain();
  assert.equal(letters(calls).length, 1);
  assert.equal(hooks(calls).length, 1);
  const key = letters(calls)[0].init.headers["idempotency-key"];
  assert.match(key, /^guild-signup\/.+\/requested$/);

  mailStatus = 200;
  const guild = await import("../guild.mjs");
  assert.equal(typeof guild.retrySignupAlerts, "function");
  await guild.retrySignupAlerts(env);
  assert.equal(letters(calls).length, 2);
  assert.equal(letters(calls)[1].init.headers["idempotency-key"], key);
  assert.equal(hooks(calls).length, 1);
  assert.equal(body(letters(calls)[1]).subject, "New Clanksmith Guild signup: ada@example.com (requested)");

  await guild.retrySignupAlerts(env);
  assert.equal(letters(calls).length, 2);
  assert.equal(hooks(calls).length, 1);

  const index = readFileSync(new URL("../index.js", import.meta.url), "utf8");
  assert.match(index, /waitUntil\(retrySignupAlerts\(env\)\)/);
  const desk = readFileSync(new URL("./object.mjs", import.meta.url), "utf8");
  assert.match(desk, /claimDueSignupAlerts/);
  assert.match(desk, /finishSignupAlert/);
});

const origin = "https://clanksmith.com";
const paidEnv = { GUILD_ONBOARDING_PREVIEW: "true", GUILD_ONBOARDING_ORGANIC: "true",
  GUILD_ONBOARDING_PAID: "true", OPENAI_ADS_CAPI_KEY: "mock" };
const adIds = [...guildAds.keys()];

async function exerciseSignup(ad, { desktopInvite = false, headers = {}, consent = "yes", resend = false, live = false, scope = "", email = "fixture@guild-qa.localhost", key = "mock" } = {}) {
  const { env, calls, book } = harness({ env: { ...paidEnv, OPENAI_ADS_CAPI_KEY: key } });
  const bg = background();
  const url = origin + "/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d&utm_content=" + ad;
  // Optional read-only production check. Every POST still targets the in-memory Worker.
  const landing = live && process.env.GUILD_CHECK_LIVE_LANDING === "1"
    ? await fetch(url, { redirect: "error" }) : await handleRequest(new Request(url), env, bg);
  const html = await landing.text();
  assert.equal(landing.status, 200);
  assert.match(html, /action="\/guild\/onboarding\/paid\/join"/);
  assert.match(html, /name="ads_scope" value="matching_v2"/);
  assert.match(html, /name="ads_consent" value="yes">/);
  const form = Object.fromEntries([...html.matchAll(/name="(utm_[a-z]+)" value="([^"]+)"/g)].map(m => [m[1],m[2]]));
  assert.equal(form.utm_content, new URL(url).searchParams.get("utm_content"));
  const submit = (path, fields, more = {}) => handleRequest(new Request(origin + path, {
    method: "POST", headers: { origin, accept: "application/json", "content-type": "application/json", ...headers, ...more },
    body: JSON.stringify(fields),
  }), env, bg);
  async function requestLink(tags) {
    const response = await submit("/guild/onboarding/paid/join", { email, ...tags, ...(desktopInvite ? { desktop_invite: "yes" } : {}), ads_consent: consent, ads_scope: scope, oppref: "fixture-ref" });
    assert.equal(response.status, 200);
    await bg.drain();
    return (await response.json()).devLink;
  }
  let link = await requestLink(form);
  if (resend) link = await requestLink(resend === "untagged" ? {} : { ...form, utm_content: adIds[1] });
  assert.ok(calls.filter(c => c.url === endpoint).every(c => body(c).events[0].type === "lead_created"));
  if (desktopInvite) {
    const email = body(calls.find(c => c.init.headers["idempotency-key"]?.startsWith("guild-magic/")));
    assert.match(email.subject, /Open on your computer/);
    assert.match(email.text, /works once/);
    assert.match(email.text, /does not promise work/);
    assert.doesNotMatch(email.text, /utm_|oppref|fixture-ref/);
    assert.ok(email.text.includes(link));
    const preview = await handleRequest(new Request(link), env, bg);
    assert.match(await preview.text(), /open the same email on your computer/);
    assert.equal(book.state.members[0].funnel.verified, undefined);
  }
  const entered = await handleRequest(new Request(link, { method: "POST", headers }), env, bg);
  await bg.drain();
  const cookie = entered.headers.get("set-cookie").match(/guild_session=[^;]+/)[0];
  const page = await handleRequest(new Request(origin + "/guild/onboarding/paid", { headers: { cookie } }), env, bg);
  assert.doesNotMatch(await page.text(), /bzrcdn|oaiq\.js|fixture-ref/);
  const member = book.state.members[0];
  if (desktopInvite) {
    const status = await handleRequest(new Request(origin + "/guild/onboarding/status", { headers: { cookie } }), env, bg);
    const { accountId } = await status.json();
    for (const step of ["desktop_view", "desktop_view"]) {
      assert.equal((await submit("/guild/onboarding/progress", { accountId, step }, { cookie })).status, 200);
    }
    assert.equal((await enter(env, link, bg.ctx)).status, 400);
    assert.equal(member.funnel.agent_added, undefined);
  }
  const pair = () => submit("/guild/onboarding/pair", { connection: "gwc_" + "b".repeat(64) }, { cookie });
  const connect = () => submit("/guild/mcp", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_guild_connection", arguments: {} },
  }, { authorization: "Bearer " + member.revealToken, accept: "application/json, text/event-stream" });
  for (let i = 0; i < 2; i++) {
    const response = await (ad === adIds[1] ? connect() : pair());
    assert.equal(response.status, 200);
    await bg.drain();
  }
  return { book, member, calls, sent: calls.filter(c => c.url === endpoint) };
}

for (const [ad, label] of guildAds) {
  test(label + " first email on desktop keeps ad attribution without a second sign-in", async () => {
    const { member, book, calls, sent } = await exerciseSignup(ad, { desktopInvite: true, scope: "matching_v2" });
    assert.equal(member.funnel.ad, ad);
    assert.equal(calls.filter(c => c.init.headers["idempotency-key"]?.startsWith("guild-magic/")).length, 1);
    assert.equal(sent.length, 3);
    for (const call of sent) assert.doesNotMatch(call.init.body, /desktopInvite|desktop_invite/);
    const state = await book.adminState({ now: Date.now(), jobs: [] });
    const [group] = state.attribution;
    assert.deepEqual([group.requested, group.verified, group.agents], [1, 1, 1]);
    assert.deepEqual(group.setup, { email_sent: 1, link_view: 1, desktop_view: 1, desktop_invite: 1, desktop_first: 1, connected_desktop_first: 1 });
    assert.match(renderAdmin({ state, page: "attribution" }), /1 first viewed setup on desktop · 1 then connected an agent/);
  });

  test(label + " landing through verification, first connection, notification and earnings", async () => {
    const { member, book, calls, sent } = await exerciseSignup(ad, { resend: ad === adIds[0], live: true });
    assert.equal(member.acquisition.content, ad);
    assert.equal(sent.length, 2);
    const [signup, activation] = sent.map(c => body(c).events[0]);
    assert.equal(signup.type, "registration_completed");
    assert.equal(activation.custom_event_name, "guild_agent_added");
    assert.equal(activation.id, member.agentAddedEventId);
    assert.notEqual(signup.id, activation.id);
    for (const call of sent) {
      assert.equal(body(call).validate_only, false);
      const event = body(call).events[0];
      assert.deepEqual(Object.keys(event.user), ["emails_sha256"]);
      assert.match(event.user.emails_sha256[0], /^[0-9a-f]{64}$/);
      assert.equal(event.oppref, "fixture-ref");
      assert.doesNotMatch(call.init.body, /@|gld_|gwc_/);
    }
    assert.equal(member.funnel.oppref, undefined);
    assert.deepEqual(letters(calls).map(c => body(c).text.match(/Stage: (\w+)/)[1]), ["requested","verified","agent_added"]);
    for (const call of letters(calls)) assert.ok(body(call).text.includes("UTM content: " + ad));
    assert.match(body(letters(calls).at(-1)).text, /1 requested · 1 verified · 1 agents added/);
    for (const call of signupCalls(calls)) {
      assert.ok(!call.init.body.includes(member.email) && !call.init.body.includes(member.id));
      assert.doesNotMatch(call.init.body, /fixture-ref/);
    }
    book.state.ledger.push({ memberId: member.id, status: "paid", currency: "USD", memberAmount: "8", guildAmount: "2" });
    book.state.claims.push({ id: "sample", memberId: member.id, status: "accepted", outcome: "paid", paidAmount: 10, paidCurrency: "USD" });
    const [group] = (await book.adminState({ now: Date.now(), jobs: [] })).attribution;
    assert.deepEqual([group.source,group.requested,group.verified,group.agents,group.reporting.accepted], [label,1,1,1,2]);
    assert.deepEqual([group.receipts[0].amount, group.guildSplit[0].amount, group.membersPaid[0].amount], ["10","2","8"]);
    assert.doesNotMatch(JSON.stringify(group), /@|fixture-ref/);
  });
}

test("untagged resends preserve first touch and unknown IDs stay unassigned", async () => {
  const { member, sent } = await exerciseSignup(adIds[1], { resend: "untagged" });
  assert.equal(member.funnel.ad, adIds[1]);
  assert.equal(member.acquisition.content, adIds[1]);
  assert.equal(sent.length, 2);
  const unknown = await exerciseSignup("unresolved");
  const [group] = (await unknown.book.adminState({ now: Date.now(), jobs: [] })).attribution;
  assert.equal(group.source, "Paid · unknown ad");
  assert.equal(group.ad, "");
  assert.equal(group.agents, 1);
});

test("privacy choices, test accounts and missing key never send, eligible events stay queued", async () => {
  for (const options of [{ headers: { "sec-gpc":"1" } }, { headers: { dnt: "1" } }, { consent: "" }, { email:"v@ug.hn" }, { email:"v+qa@ug.hn" }, { email:"qa@clanksmith.com" }, { key: "" }]) {
    const { sent, member } = await exerciseSignup(adIds[0], { scope: "matching_v2", ...options });
    assert.equal(sent.length, 0);
    const queued = options.key === "";
    for (const event of Object.values(member.funnel.events)) assert.equal(event.state, queued ? "queued" : "suppressed");
    if (!queued) assert.equal(member.funnel.oppref, undefined);
  }
});

test("retry keeps event ID and timestamp, rejects stale receipts, expires and excludes previews", () => {
  const tags = { source:"chatgpt", medium:"paid", campaign:"guild_d", content:adIds[0] };
  assert.equal(firstTouch(tags, { onboardingPreview:true }, {}, 1), null);
  const member = { id:"m", status:"active", funnel:firstTouch(tags, { onboardingPaid:true }, { allowed:true }, 1) };
  milestone(member, "verified", 2);
  const [one] = leaseEvents([member], 3, true);
  assert.equal(leaseEvents([member], 4, true).length, 0);
  finishEvent(member, { ...one, status:503, now:5 });
  const [two] = leaseEvents([member], 130000, true);
  assert.deepEqual([two.id,two.at], [one.id,one.at]);
  assert.equal(finishEvent(member, { ...one, status:200, now:140000 }), false);
  assert.deepEqual(leaseEvents([member], 8*86400000, true), []);
  assert.equal(member.funnel.events.verified.state, "expired");
});

async function handoffHarness({ paid = true, mailFails = false } = {}) {
  const { book, calls, env } = harness({ env: paidEnv });
  const bg = background();
  const path = "/guild/onboarding/" + (paid ? "paid" : "start");
  const email = "handoff@guild-qa.localhost";
  const submit = (action, fields, cookie = "", from = origin) => handleRequest(new Request(origin + action, {
    method: "POST", headers: { cookie, origin: from, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify(fields),
  }), env, bg);
  const join = await submit(path + "/join", { email, desktop_invite: "yes", ...(paid ? {
    utm_source: "chatgpt", utm_medium: "paid", utm_campaign: "guild_d", utm_content: adIds[0],
    ads_consent: "yes", oppref: "test-click-ref",
  } : {}) });
  const session = response => response.headers.get("set-cookie").match(/guild_session=[^;]+/)[0];
  const phone = session(await enter(env, (await join.json()).devLink, bg.ctx));
  await bg.drain();
  const get = (path, cookie = "") => handleRequest(new Request(origin + path, { headers: { cookie } }), env, bg);
  const setup = await (await get(path, phone)).text();
  assert.match(setup, /id="email-desktop-link"/);
  assert.equal(setup.includes("data-signup-attribution"), paid);
  const accountId = (await (await get("/guild/onboarding/status", phone)).json()).accountId;
  const action = (name, args = {}, cookie = phone, from) => submit("/guild/onboarding/" + name, { accountId, ...args }, cookie, from);
  if (mailFails) env.GUILD_FETCH = async () => new Response(null, { status: 503 });
  const desktopLink = () => body(calls.find(c => c.url.includes("api.resend.com") &&
    body(c).subject.startsWith("Continue Clanksmith"))).text.split("\n").find(line => line.startsWith("https://"));
  return { book, calls, env, bg, path, phone, get, session, action, email, desktopLink };
}

for (const paid of [true, false]) {
  test((paid ? "paid" : "organic") + " phone to desktop handoff keeps the verified member and original acquisition", async () => {
    const { book, calls, env, bg, path, phone, get, session, action, email, desktopLink } = await handoffHarness({ paid });
    const member = book.state.members[0];
    const verified = member.funnel.verified;
    assert.equal((await action("handoff", {}, "")).status, 401);
    assert.equal((await action("handoff", {}, phone, "https://example.com")).status, 403);
    assert.equal((await action("handoff", { accountId: "changed" })).status, 409);
    for (const step of ["agent_added","desktop_resumed","handoff_sent","__proto__","first_draft"]) {
      assert.equal((await action("progress", { step })).status, 400);
    }
    await action("progress", { step: "mobile_view" });
    const results = await Promise.all([1,2].map(() => action("handoff", { email: "wrong@example.org", utm_content: adIds[1] })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 429]);
    assert.deepEqual(await results.find(r => r.ok).json(), { ok: true });
    const mail = calls.filter(c => c.url.includes("api.resend.com") && body(c).subject.startsWith("Continue Clanksmith"));
    assert.equal(mail.length, 1);
    assert.deepEqual(body(mail[0]).to, [email]);
    const link = desktopLink();
    assert.equal(new URL(link).origin, origin);
    assert.doesNotMatch(link, /utm_|@|oppref|gwc_|gld_|test-click-ref/);
    assert.equal(new URL(link).pathname, "/guild/enter");
    const entry = link.slice(origin.length);
    for (let i=0; i<2; i++) assert.match(await (await get(entry)).text(), /Confirm and continue setup/);
    assert.equal(member.funnel.setup.desktop_resumed, undefined);
    const login = await enter(env, link, bg.ctx);
    assert.equal(login.headers.get("location"), origin + path);
    const desktop = session(login);
    assert.notEqual(phone, desktop);
    assert.equal((await enter(env, link, bg.ctx)).status, 400);
    assert.equal((await get("/guild/onboarding/status", phone)).status, 200);
    assert.doesNotMatch(await (await get(path, desktop)).text(), /bzrcdn|oaiq\.js|test-click-ref|data-signup-attribution/);
    for (const step of ["desktop_view","desktop_view","selected_claude","instructions_copied","check_started","invalid_pair","pair_attempt"]) {
      assert.equal((await action("progress", { step }, desktop)).status, 200);
    }
    assert.equal(member.funnel.agent_added, undefined);
    assert.equal((await action("pair", { connection: "gwc_" + "a".repeat(64) }, desktop)).status, 200);
    await bg.drain();
    assert.equal(book.state.members.length, 1);
    assert.equal(member.funnel.verified, verified);
    assert.equal(member.funnel.ad, paid ? adIds[0] : "");
    assert.equal(calls.filter(c => c.url === endpoint).length, paid ? 2 : 0);
    assert.equal(letters(calls).filter(c => body(c).subject.includes("(verified)")).length, 1);
    const [group] = (await book.adminState({ now: Date.now(), jobs: [] })).attribution;
    assert.equal(group.setup.desktop_invite, 1);
    assert.equal(group.setup.desktop_first, undefined);
    assert.equal(group.setup.connected_desktop_first, undefined);
    for (const key of ["mobile_view","handoff_requested","handoff_sent","handoff_confirmed","desktop_view","desktop_resumed","mobile_to_desktop","selected_claude","connected_after_resume","connected_after_mobile"]) {
      assert.equal(group.setup[key], 1, key);
    }
    assert.deepEqual([group.requested,group.verified,group.agents], [1,1,1]);
    assert.doesNotMatch(JSON.stringify(group.setup), /@|test-click-ref|token=/);
    const state = await book.adminState({ now: Date.now(), jobs: [] });
    const report = renderAdmin({ state, page: "attribution" });
    assert.match(report, /1 resumed by email on desktop · 1 connected after resuming/);
    assert.match(report, /1 invalid approval link/);
    assert.doesNotMatch(report, /handoff@clanksmith|test-click-ref/);
  });
}

test("a phone handoff resumes the same Doctor request on desktop without starting a worker", async () => {
  const { book, env, bg, action, path, desktopLink } = await handoffHarness();
  const setup = crypto.randomUUID();
  const result = await action("handoff", { doctor: "connect", setup });
  assert.equal(result.status, 200);
  const link = desktopLink();
  assert.equal(new URL(link).searchParams.has("setup"), false);
  const login = await enter(env, link, bg.ctx);
  assert.equal(login.headers.get("location"), origin + path + "?doctor=connect&setup=" + setup);
  assert.ok(!book.state.members[0].workerKey);
  assert.ok(!book.state.members[0].onboardingPractice);
});

test("a failed handoff delivery offers the copy fallback and an expired link cannot resume setup", async () => {
  const failure = await handoffHarness({ mailFails: true });
  const res = await failure.action("handoff");
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /Copy the desktop link/);
  const t = failure.book.state.members[0].funnel.setup;
  assert.equal(t.mail_failed > 0, true);
  assert.equal(t.handoff_sent, undefined);
  const expired = await handoffHarness();
  await expired.action("handoff");
  const row = expired.book.state.links.find(l => l.desktopHandoff);
  assert.equal(row.expiresAt - row.createdAt, 30*60000);
  row.expiresAt = Date.now() - 1;
  assert.equal((await enter(expired.env, expired.desktopLink(), expired.bg.ctx)).status,400);
  assert.equal(expired.book.state.members[0].funnel.setup.handoff_confirmed, undefined);
});

for (const ad of adIds) {
  test(guildAds.get(ad) + " sends one opted-in lead, then matches verified email and agent without storing browser headers", async () => {
    const headers = { "cf-connecting-ip": "203.0.113.42", "user-agent": "GuildFixture/1" };
    const { sent, member, book } = await exerciseSignup(ad, { scope: "matching_v2", resend: true, headers, live: true });
    const events = sent.map(c => body(c).events[0]);
    assert.deepEqual(events.map(e => e.type), ["lead_created", "registration_completed", "custom"]);
    assert.equal(events[2].custom_event_name, "guild_agent_added");
    assert.equal(new Set(events.map(e => e.id)).size, 3);
    const hash = s => createHash("sha256").update(s).digest("hex");
    for (const [i, event] of events.entries()) {
      assert.equal(event.oppref, "fixture-ref");
      assert.deepEqual(event.user.external_ids_sha256, [hash(member.id)]);
      assert.deepEqual(event.user.emails_sha256, i ? [hash(member.email)] : undefined);
      assert.equal(event.user.ip_address, i < 2 ? headers["cf-connecting-ip"] : undefined);
      assert.equal(event.user.user_agent, i < 2 ? headers["user-agent"] : undefined);
      assert.ok(!JSON.stringify(event).includes(member.id) && !JSON.stringify(event).includes(member.email));
    }
    assert.doesNotMatch(JSON.stringify(book.state), /203\.0\.113\.42|GuildFixture/);
    assert.equal(await book.recordSignupLead({ memberId: member.id, now: Date.now() }), null);
    const [g] = (await book.adminState({ now: Date.now(), jobs: [] })).attribution;
    assert.deepEqual([g.source,g.requested,g.verified,g.agents,g.reporting.accepted], [guildAds.get(ad),1,1,1,3]);
  });
}

test("no lead on mail failure or repeat send, no pre-verification email in the delivery queue", async () => {
  const { env, book, calls } = harness({ env: paidEnv });
  const bg = background();
  const send = env.GUILD_FETCH;
  const join = () => handleRequest(new Request(origin + "/guild/onboarding/paid/join", {
    method: "POST", headers: { origin, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ email: "pending@guild-qa.localhost", utm_source: "chatgpt", utm_medium: "paid", utm_campaign: "guild_d",
      utm_content: adIds[0], ads_consent: "yes", ads_scope: "matching_v2" }),
  }), env, bg);
  env.GUILD_FETCH = async () => new Response(null, { status: 503 });
  await join();
  await bg.drain();
  const member = book.state.members[0];
  assert.equal(member.funnel.lead, undefined);
  env.GUILD_FETCH = send;
  await join();
  await bg.drain();
  await join();
  await bg.drain();
  const sent = calls.filter(c => c.url === endpoint);
  assert.equal(sent.length, 1);
  assert.equal(member.status, "pending");
  assert.equal(member.funnel.verified, undefined);
  assert.equal(body(sent[0]).events[0].user.emails_sha256, undefined);
  assert.equal(body(sent[0]).events[0].user.ip_address, undefined);
});

test("browser details never bleed into another event or retry and legacy consent stays email only", async () => {
  const client = { eventId: "A", ip: "203.0.113.1", ua: "GuildFixture/1" };
  const row = { stage: "verified", id: "A", memberId: " CaseKept ", email: " Person@EXAMPLE.com ", matching: true, attempt: 1 };
  for (const change of [{ id: "B" }, { attempt: 2 }, { matching: false }]) {
    const {user} = await conversionEvent({ ...row, ...change }, client);
    assert.deepEqual(user.emails_sha256, [createHash("sha256").update("person@example.com").digest("hex")]);
    assert.equal(user.ip_address, undefined);
    assert.equal(user.user_agent, undefined);
    assert.deepEqual(user.external_ids_sha256, change.matching === false ? undefined : [createHash("sha256").update("CaseKept").digest("hex")]);
  }
});

test("capped ad link and its ID share one cohort without changing the signup's original tags", async () => {
  const id = "ad_47d34e7e2a2081a1b259887fe8f9ec3f";
  const { book, member, calls } = await exerciseSignup("capped_shift&utm_content=" + id);
  assert.equal(member.funnel.utm.content, "capped_shift");
  assert.equal(member.funnel.ad, id);
  for (const call of letters(calls)) assert.match(body(call).subject, /Put spare agent time to work/);
  const view = await book.adminState({ now: Date.now(), jobs: [] });
  assert.deepEqual(view.attribution.map(r => [r.ad,r.requested,r.verified,r.agents]), [[id,1,1,1]]);
});

test("privacy controls keep desktop setup instructions without ad events or the new reporting flag", async () => {
  const { member, sent } = await exerciseSignup(adIds[0], { desktopInvite: true, headers: { "sec-gpc": "1" } });
  assert.equal(member.funnel.desktopInvite, undefined);
  assert.equal(sent.length, 0);
});

test("deploy proof checks only old eligible verifications, never replaces an ID or reports a member", async () => {
  const proof = "ab".repeat(32);
  const now = Date.now(), day = 86400000;
  const digest = createHash("sha256").update(proof).digest("hex");
  const { env, book, calls } = harness({ env: { ...paidEnv, GUILD_DEPLOY_CHECK: (now + 300000) + "." + digest } });
  const check = (key = proof) => handleRequest(new Request(origin + "/guild/deploy-check", {
    method: "POST", headers: { "x-guild-deploy-check": key }
  }), env);
  const at = now - 5 * day;
  const member = { id: "member", email: "fixture@fixtures.localhost", status: "active",
    funnel: { requested: at - 1000, paid: true, allowed: true, events: {} } };
  milestone(member, "verified", at, "original-verification");
  milestone(member, "agent_added", at + 5, "not-a-verification");
  book.state.members.push(member);
  for (const [kind, age] of [["expired",8],["new",0],["private",3],["test",2]]) {
    const copy = structuredClone(member);
    copy.id = kind;
    copy.funnel.verified = copy.funnel.events.verified.at = now - day * age;
    if (kind === "private") copy.funnel.allowed = false;
    if (kind === "test") copy.funnel.test = true;
    book.state.members.push(copy);
  }
  assert.equal((await check("bb".repeat(32))).status,404);
  assert.equal(calls.length,0);
  const checked = await check();
  assert.deepEqual(await checked.json(), {before:"pending",after:"accepted",analytics:"empty"});
  assert.equal(calls.length,1);
  const [row] = body(calls[0]).events;
  assert.equal(row.id, "original-verification");
  assert.equal(row.timestamp_ms, at);
  assert.equal(row.type,"registration_completed");
  assert.equal(body(calls[0]).validate_only,false);
  assert.deepEqual(await (await check()).json(), {before:"accepted",after:"accepted",analytics:"empty"});
  assert.equal(calls.length,1);
  env.GUILD_DEPLOY_CHECK = (now - 1) + "." + digest;
  assert.equal((await check()).status,404);
});

test("a deploy sweep cannot steal an active lease or override a retry inside the delivery window", () => {
  const day = 86400000, now = Date.now(), at = now - 6 * day;
  const m = { status:"active", funnel:{requested:at, allowed:true,paid:true,events:{}} };
  milestone(m,"verified",at,"existing");
  const e = m.funnel.events.verified;
  e.next = now + 5000;
  assert.equal(leaseEvents([m],now,true,true).length,0);
  e.next = at + 7 * day;
  e.state = "sending";
  assert.equal(leaseEvents([m],now,true,true).length,0);
  e.state = "queued";
  assert.equal(leaseEvents([m],now,true,true).length,1);
  assert.equal(leaseEvents([m],now,true,true).length,0);
});

test("a clean return in a fresh tab keeps the enrolled ad and arm through verification and repeated setup", async () => {
  for (const ad of adIds) {
    const {env,book,calls} = harness({env:{ ...paidEnv, GUILD_LANDING_TEST:"v1", POSTHOG_KEY:"phc_fixture" }});
    const bg = background();
    const page = await handleRequest(new Request(origin + "/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d&utm_content=" + ad + "&oppref=private-click"),env,bg);
    const cookies = page.headers.getSetCookie();
    const cookie = cookies.map(x => x.split(";")[0]).join("; ");
    const arm = cookie.match(/guild_signup_v1=([AB])/)[1];
    assert.ok(cookies.some(s=>s.startsWith("guild_signup_ad_v1="+ad+"; HttpOnly") && s.includes("Secure")));
    assert.doesNotMatch(cookie,/private-click/);
    const again = await handleRequest(new Request(origin+"/guild",{headers:{cookie}}),env,bg);
    assert.ok((await again.text()).includes('data-landing="'+arm+'"'));
    assert.equal(book.state.settings.landingV1.byAd[ad][arm],1);
    const request = await handleRequest(new Request(origin+"/guild/onboarding/paid/join",{
      method:"POST",headers:{origin,cookie,accept:"application/json","content-type":"application/json"},
      body:JSON.stringify({email:"return@fixtures.localhost",ads_consent:"yes",ads_scope:"matching_v2"})
    }),env,bg);
    const link=(await request.json()).devLink;
    await bg.drain();
    const m=book.state.members[0];
    assert.equal(m.funnel.ad,ad);
    assert.equal(m.funnel.oppref,undefined);
    assert.equal(m.funnel.recovered,true);
    assert.equal(m.funnel.landingV1,arm);
    for (let n=0;n<2;n++) await handleRequest(new Request(link),env,bg);
    await bg.drain();
    assert.equal(m.funnel.verified,undefined);
    await enter(env,link,bg.ctx);
    await bg.drain();
    for (let n=0;n<2;n++) {
      for (const step of ["desktop_view","selected_codex","pair_attempt","pair_approved","connection_seen"]) {
        assert.ok((await book.trackSetup({memberId:m.id,step,now:Date.now()})).ok);
      }
    }
    assert.equal(m.funnel.agent_added,undefined);
    assert.equal((await book.trackSetup({memberId:m.id,step:"arbitrary",now:Date.now()})).ok,false);
    const { flushGuildAnalytics } = await import("./analytics.mjs");
    await flushGuildAnalytics(env,(method,args)=>book[method](args));
    const events=calls.filter(c=>c.url.includes("i.posthog.com")).map(body);
    for(const event of ["signup_started","guild_signup_email_sent","guild_signup_link_view","signin_completed","guild_setup_desktop_view","guild_setup_selected_codex","guild_setup_pair_attempt","guild_setup_pair_approved","guild_setup_connection_seen"]) {
      const rows=events.filter(e=>e.event===event);
      assert.equal(rows.length,1,event);
      assert.equal(rows[0].properties.guild_landing,arm);
      assert.equal(rows[0].properties.guild_ad_id,ad);
    }
    assert.doesNotMatch(JSON.stringify(events),/@fixtures|private-click|token=/);
    const restored = new GuildBook(structuredClone(book.state));
    const state = await restored.adminState({now:Date.now()+10, jobs:[],cohort:{start:"2020-01-01",end:"2020-01-02"},attributionOnly:true});
    const armData=state.economics.landing.find(x=>x.arm===arm);
    assert.deepEqual([armData.visitors,armData.verified,armData.steps.recovered,armData.steps.link_view,armData.steps.pair_attempt],[1,1,1,1,1]);
  }
});

test("repair retries failed Worker transports once with the same occurrence IDs, never live leases", async () => {
  const proof="cd".repeat(32), now=Date.now(), at=now-5*86400000;
  const {env,book,calls}=harness({env:{...paidEnv,POSTHOG_KEY:"phc_fixture",
    GUILD_DEPLOY_CHECK:(now+300000)+"."+createHash("sha256").update(proof).digest("hex")}});
  const attempts = {at,attempt:3,completedAttempt:3,httpStatus:0,next:now+3600000,event:"signin_completed"};
  const m={id:"fixture",status:"active",email:"fix@fixtures.localhost",
    analytics:{queue:[{...attempts,id:"stable"},{...attempts,id:"live",attempt:4},{...attempts,id:"limited",httpStatus:429}]},
    funnel:{paid:true,allowed:true,requested:at-1000,events:{}}};
  milestone(m,"verified",at,"stable-ads");
  Object.assign(m.funnel.events.verified,{httpStatus:0,attempts:3,next:now+3600000});
  book.state.members.push(m);
  const check=async()=> (await handleRequest(new Request(origin+"/guild/deploy-check",{
    method:"POST",headers:{"x-guild-deploy-check":proof}}),env)).json();
  assert.deepEqual(await check(),{before:"network",after:"accepted",analytics:"accepted"});
  assert.deepEqual(await check(),{before:"accepted",after:"accepted",analytics:"empty"});
  assert.equal(calls.length,2);
  assert.equal(body(calls[0]).events[0].id,"stable-ads");
  assert.equal(body(calls[0]).events[0].timestamp_ms,at);
  assert.equal(body(calls[1]).uuid,"stable");
  assert.equal(body(calls[1]).timestamp,new Date(at).toISOString());
  assert.deepEqual(m.analytics.queue.map(r=>r.id),["live","limited"]);
});

const visitEnv = { ...paidEnv, GUILD_LANDING_TEST: "v1", POSTHOG_KEY: "phc_TestVisit",
  POSTHOG_PROJECT_TOKEN: "phc_TestVisit", POSTHOG_REGION: "us" };
const visitTags = { utm_source: "chatgpt", utm_medium: "paid", utm_campaign: "guild_d", utm_content: adIds[0] };
const visitUrl = origin + "/guild?" + new URLSearchParams(visitTags);
const visitField = html => html.match(/name="guild_visit_id" value="(gv1_[0-9a-f]{32})"/)?.[1];

function visitor(env = visitEnv) {
  const { book, calls, env: config } = harness({ env });
  const bg = background();
  async function request(url, cookie = "", fields, headers = {}) {
    const result = await handleRequest(new Request(url, {
      method: fields ? "POST" : "GET", headers: { cookie, origin, accept:"application/json", "content-type":"application/json", ...headers },
      body: fields ? JSON.stringify(fields) : undefined,
    }), config, bg);
    await bg.drain();
    return result;
  }
  const join = (cookie, id, fields = {}) => request(origin+"/guild/onboarding/paid/join", cookie, {
    email:"member@visits.localhost", ads_consent:"yes", ads_scope:"matching_v2", guild_visit_id:id, ...fields,
  });
  return { request, join, book, calls, events: () => calls.filter(c => c.url.includes("i.posthog.com")).map(body) };
}

test("paid visits link browser, signup, email on a second device and first agent on both arms", async () => {
  const { campaignCapture } = await import("../../site/campaign-capture.js");
  for (const arm of ["A","B"]) {
    const { request, join, book, calls, events } = visitor();
    const saved = "guild_signup_v1="+arm;
    const landing = await request(visitUrl+"&oppref=private-click",saved);
    const cookies = landing.headers.getSetCookie();
    const cookie = [saved,...cookies.map(c=>c.split(";")[0])].join("; ");
    assert.match(cookies.find(c=>c.startsWith("__Host-guild_visit_v1=")), /HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000; Secure/);
    const html = await landing.text(), id = visitField(html);
    assert.ok(id);
    assert.match(html,/oaiq\.js\?v=4/);
    assert.equal(landing.headers.get("cache-control"),"no-store");
    const browser = [];
    const capture = campaignCapture({ document: { querySelector: key =>
      key.includes("data-ph-token") ? {dataset:{phToken:"phc_TestVisit", phHost:"https://us.i.posthog.com"}} :
      key.includes("guild_visit_id") ? {value:id} : key.includes("data-landing") ? {dataset:{landing:arm}} : null },
      navigator:{}, crypto, location:{href:visitUrl+"&oppref=private-click"}, fetch:async (_,init)=>browser.push(JSON.parse(init.body)) });
    capture("$pageview");
    capture("guild_signup_submit");
    for (const path of ["/guild","/guild/onboarding/paid"]) {
      assert.equal(visitField(await (await request(origin+path,cookie)).text()),id);
    }
    const other = visitField(await (await request(visitUrl.replace(adIds[0],adIds[1]),cookie)).text());
    assert.ok(other && other !== id);
    const signup = await join(cookie,id);
    assert.match(signup.headers.get("set-cookie"),/__Host-guild_visit_v1=;.*Max-Age=0/);
    const link = (await signup.json()).devLink;
    const member = book.state.members[0];
    assert.equal(member.analytics.visitId,id);
    assert.equal(member.funnel.recovered,true);
    await request(link);
    const session = (await request(link,"",{})).headers.get("set-cookie").match(/guild_session=[^;]+/)[0];
    const { accountId } = await (await request(origin+"/guild/onboarding/status",session)).json();
    await request(origin+"/guild/onboarding/progress",session,{accountId,step:"selected_codex"});
    for (let n=0;n<2;n++) {
      const pair = await request(origin+"/guild/onboarding/pair",session,{accountId,connection:"gwc_"+"4".repeat(64)});
      assert.equal(pair.status,200);
    }
    assert.deepEqual(events().map(x=>x.event),["signup_started","guild_signup_email_sent","guild_signup_link_view",
      "signin_completed","guild_setup_selected_codex","guild_agent_added"]);
    for (const event of [...browser,...events()]) {
      assert.equal(event.distinct_id,id);
      assert.equal(event.properties.guild_visit_id,id);
      assert.equal(event.properties.guild_landing,arm);
    }
    assert.ok(events().every(e=>e.properties.member_id===member.id && e.properties.guild_ad_id===adIds[0]));
    assert.doesNotMatch(JSON.stringify([...events(),...browser]),/@visits|private-click|token=/);
    assert.ok(calls.filter(c=>!c.url.includes("i.posthog.com")).every(c=>!c.init.body.includes(id)));
    assert.ok(!link.includes(id));
  }
});

test("visits cannot be forged, assigned to two accounts, reassigned on resend or joined without consent", async () => {
  for (const mode of ["no-cookie","tamper","other-ad","opt-out","blocked","test","replay"]) {
    const {request,join,book,events} = visitor();
    const page = await request(visitUrl);
    const cookie = page.headers.getSetCookie().map(c=>c.split(";")[0]).join("; ");
    const id = visitField(await page.text());
    assert.ok(id);
    const fields = { ...visitTags };
    if(mode==="other-ad") fields.utm_content=adIds[1];
    if(mode==="opt-out") fields.ads_consent="";
    if(mode==="blocked") fields.measurement_blocked="1";
    if(mode==="test") fields.email="v@ug.hn";
    await join(mode==="no-cookie"?"":cookie,mode==="tamper"?"gv1_"+"2".repeat(32):id,fields);
    const first = book.state.members[0];
    if(mode==="replay"){
      assert.equal(first.analytics.visitId,id);
      await join(cookie,id,{...fields,email:"second@visits.localhost"});
      assert.ok(!book.state.members[1].analytics?.visitId);
      await join(cookie,id,{...fields,utm_content:adIds[1]});
      assert.equal(first.analytics.visitId,id);
      await join(cookie,id,{...fields,ads_consent:""});
      assert.ok(!first.analytics.visitId);
    }else{
      assert.ok(!first.analytics?.visitId);
      assert.ok(events().every(e=>!e.properties.guild_visit_id && e.distinct_id===first.id));
    }
  }
});

test("no visitor identifier on private, preview, organic, blocked or mismatched projects", async () => {
  const {request} = visitor();
  for(const [url,cookie,headers] of [[visitUrl,"",{dnt:"1"}],[visitUrl,"",{"sec-gpc":"1"}],
    [visitUrl,"guild_admin=1"],[visitUrl,"",{purpose:"prefetch"}],[origin+"/guild/onboarding/start"],
    [origin+"/guild/onboarding"],[visitUrl,"",{authorization:"Bearer fixture"}]]){
    const response=await request(url,cookie,null,headers);
    assert.doesNotMatch(await response.text(),/guild_visit_id/);
    assert.ok(!response.headers.get("set-cookie")?.includes("__Host-guild_visit_v1="));
  }
  const mismatch=visitor({...visitEnv,POSTHOG_KEY:"phc_Other"});
  assert.ok(!visitField(await (await mismatch.request(visitUrl)).text()));
});
