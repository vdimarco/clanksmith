import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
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
