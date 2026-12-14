import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { guildAds, firstTouch, milestone, leaseEvents, finishEvent } from "./attribution.mjs";
import { endpoint } from "./conversions.mjs";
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

async function exerciseSignup(ad, { headers = {}, consent = "yes", resend = false, live = false, email = "fixture@clanksmith.com", key = "mock" } = {}) {
  const { env, calls, book } = harness({ env: { ...paidEnv, OPENAI_ADS_CAPI_KEY: key } });
  const bg = background();
  const url = origin + "/guild?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d&utm_content=" + ad;
  // Optional read-only production check. Every POST still targets the in-memory Worker.
  const landing = live && process.env.GUILD_CHECK_LIVE_LANDING === "1"
    ? await fetch(url, { redirect: "error" }) : await handleRequest(new Request(url), env, bg);
  const html = await landing.text();
  assert.equal(landing.status, 200);
  assert.match(html, /action="\/guild\/onboarding\/paid\/join"/);
  assert.match(html, /name="ads_consent" value="yes">/);
  const form = Object.fromEntries([...html.matchAll(/name="(utm_[a-z]+)" value="([^"]+)"/g)].map(m => [m[1],m[2]]));
  assert.equal(form.utm_content, ad);
  const submit = (path, fields, more = {}) => handleRequest(new Request(origin + path, {
    method: "POST", headers: { origin, accept: "application/json", "content-type": "application/json", ...headers, ...more },
    body: JSON.stringify(fields),
  }), env, bg);
  async function requestLink(tags) {
    const response = await submit("/guild/onboarding/paid/join", { email, ...tags, ads_consent: consent, oppref: "fixture-ref" });
    assert.equal(response.status, 200);
    await bg.drain();
    return (await response.json()).devLink;
  }
  let link = await requestLink(form);
  if (resend) link = await requestLink(resend === "untagged" ? {} : { ...form, utm_content: adIds[1] });
  assert.equal(calls.filter(c => c.url === endpoint).length, 0);
  const entered = await enter(env, link, bg.ctx);
  await bg.drain();
  const cookie = entered.headers.get("set-cookie").match(/guild_session=[^;]+/)[0];
  const page = await handleRequest(new Request(origin + "/guild/onboarding/paid", { headers: { cookie } }), env, bg);
  assert.doesNotMatch(await page.text(), /bzrcdn|oaiq\.js|fixture-ref/);
  const member = book.state.members[0];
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
  for (const options of [{ headers: { "sec-gpc":"1" } }, { headers: { dnt: "1" } }, { consent: "" }, { email:"v@ug.hn" }, { key: "" }]) {
    const { sent, member } = await exerciseSignup(adIds[0], options);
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
