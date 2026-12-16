import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { GuildBook, MAGIC_TTL_MS } from "./book.mjs";

const origin = "https://clanksmith.com";
const digest = value => createHash("sha256").update(value).digest("hex");
const cookie = "guild_session=browser";

function world() {
  const mail = [];
  const members = ["current", "paired", "pending", "removed"].map((id, i) => ({
    id, email: id + "@example.test", handle: id, status: i < 2 ? "active" : id,
    agentTokenHash: digest(id), workerKey: digest(id + "-worker"), workLimit: i + 1,
  }));
  const book = new GuildBook({
    members,
    sessions: [{ memberId: "current", tokenHash: digest("browser"), expiresAt: Date.now() + 60000 }],
  });
  const env = {
    GUILD_BOOK: book,
    GUILD_DEV_LINKS: "true",
    RESEND_API_KEY: "test",
    GUILD_MAIL_FROM: "guild@example.test",
    GUILD_FETCH: async (_url, init) => { mail.push(JSON.parse(init.body)); return new Response(); },
  };
  const call = (path, init, ctx) => handleGuild(new Request(new URL(path, origin), init), env, ctx);
  const send = (email, fields = {}, headers = {}, ctx) => call("/guild/switch", {
    method: "POST", headers: { origin, cookie, ...headers }, body: new URLSearchParams({ email, ...fields }),
  }, ctx);
  return { env, book, call, send, mail };
}

test("a switch keeps both memberships intact and waits for one-time email confirmation", async () => {
  const { book, call, send, mail } = world();
  const before = structuredClone(book.state.members);
  const pending = [];
  const response = await send(" Paired@EXAMPLE.test ", {
    next: "https://example.test/", handle: "ignored", agent: "codex", doctor: "connect", pair: "gwc_" + "a".repeat(64),
  }, {}, { waitUntil: promise => pending.push(promise) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("set-cookie"), null);
  const result = await response.text();
  assert.match(result, /Check your email/);
  assert.doesNotMatch(result, /example\.test|\/guild\/enter|devLink/);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(mail.length, 1);
  assert.deepEqual(mail[0].to, ["paired@example.test"]);
  const link = new URL(mail[0].text.match(/https:\/\/clanksmith\.com\/guild\/enter\?token=\S+/)[0]);
  assert.deepEqual([...link.searchParams.keys()], ["token"]);
  assert.equal(book.state.links[0].expiresAt - book.state.links[0].createdAt, MAGIC_TTL_MS);
  const preview = await call(link, { headers: { cookie } });
  assert.equal(preview.headers.get("set-cookie"), null);
  assert.match(await preview.text(), /Confirm sign-in/);
  assert.equal(book.state.links[0].usedAt, 0);
  assert.equal(book.state.sessions.length, 1);
  assert.equal(book.state.sessions[0].memberId, "current");
  assert.deepEqual(book.state.members, before);

  link.searchParams.set("next", "https://example.test/");
  const confirm = () => call(link, { method: "POST", headers: { origin, cookie } });
  const entered = await confirm();
  assert.equal(entered.status, 303);
  assert.equal(entered.headers.get("location"), origin + "/guild/dashboard");
  const issued = entered.headers.get("set-cookie").match(/^guild_session=([^;]+)/)[1];
  assert.equal((await book.readSession({ sessionHash: digest(issued), now: Date.now() })).id, "paired");
  assert.deepEqual(book.state.members, before);
  assert.equal((await confirm()).status, 400);
});

test("unknown, inactive and rate-limited addresses get the same response without creating members", async () => {
  const { book, send, mail } = world();
  const before = structuredClone(book.state.members);
  const active = await (await send("paired@example.test")).text();
  for (const address of ["typo", "pending", "removed"]) {
    const attempt = await send(address + "@example.test");
    assert.equal(attempt.status, 200);
    assert.equal(await attempt.text(), active);
  }
  assert.equal(mail.length, 1);
  assert.equal(book.state.links.length, 1);
  for (let i = 0; i < 5; i++) assert.equal(await (await send("paired@example.test")).text(), active);
  assert.equal(mail.length, 5);
  assert.deepEqual(await (await send("unknown@example.test", {}, { accept: "application/json" })).json(), { ok: true });
  assert.deepEqual(await (await send("paired@example.test", {}, { accept: "application/json" })).json(), { ok: true });
  assert.deepEqual(book.state.members, before);
});

test("switching requires the browser session and uses the Guild sign-in form protections", async () => {
  const { env, call, send, mail } = world();
  env.TURNSTILE_SITE_KEY = "site-key";
  env.TURNSTILE_SECRET_KEY = "test";
  const form = await call("/guild/switch", { headers: { cookie } });
  assert.equal(form.headers.get("cache-control"), "no-store");
  const html = await form.text();
  assert.match(html, /method="post" action="\/guild\/switch"/);
  assert.match(html, /class="cf-turnstile" data-sitekey="site-key"/);
  assert.match(html, /name="guild_hp"/);
  assert.doesNotMatch(html, /example\.test/);
  const address = "paired@example.test";
  assert.equal((await call("/guild/switch")).status, 303);
  assert.equal((await send(address, {}, { cookie: "" })).status, 303);
  assert.equal((await send(address, {}, { origin: "https://other.example.test" })).status, 403);
  assert.equal((await send("invalid")).status, 400);
  assert.equal((await send(address)).status, 400);
  assert.equal((await send(address, { guild_hp: "bot" })).status, 200);
  env.GUILD = { get: async () => "999" };
  assert.equal((await send(address)).status, 429);
  assert.equal(mail.length, 0);
});

test("a member who becomes inactive before confirmation cannot be reactivated by switching", async () => {
  const { book, call, send, mail } = world();
  await send("paired@example.test");
  book.member("paired").status = "pending";
  const link = mail[0].text.match(/https:\/\/clanksmith\.com\/guild\/enter\?token=\S+/)[0];
  const response = await call(link, { method: "POST", headers: { origin, cookie } });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(book.member("paired").status, "pending");
  assert.equal(book.state.sessions.length, 1);
});
