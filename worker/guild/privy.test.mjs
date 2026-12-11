import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { handleRequest } from "../site.mjs";
import { GuildBook } from "./book.mjs";
import { privyReady, verifyPrivyAccessToken } from "./privy.mjs";

function b64url(bytes) {
  const bin = typeof bytes === "string" ? bytes : String.fromCharCode(...bytes);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonSegment(value) {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

async function signToken({ privateKey, appId, email, exp }) {
  const header = jsonSegment({ alg: "ES256", kid: "test-key", typ: "JWT" });
  const payload = jsonSegment({ iss: "privy.io", aud: appId, sub: "did:privy:member1", exp, iat: exp - 600, email });
  const data = new TextEncoder().encode(header + "." + payload);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, data));
  return header + "." + payload + "." + b64url(signature);
}

test("a Privy access token is checked with the app JWKS and the embedded wallet is stored only for the Guild email", async () => {
  assert.equal(privyReady({}), null);
  assert.equal(privyReady({ PRIVY_APP_ID: "clank-app", PRIVY_APP_SECRET: "" }), null);
  const appId = "clank-app-1";
  const secret = "privy-test-secret";
  assert.deepEqual(privyReady({ PRIVY_APP_ID: appId, PRIVY_APP_SECRET: secret }), { appId });
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const token = await signToken({ privateKey: pair.privateKey, appId, exp });
  const user = {
    linked_accounts: [
      { type: "email", address: "member@example.com" },
      { type: "wallet", chain_type: "ethereum", wallet_client_type: "privy", address: "0xabcDEFabcdefABCDEFabcdefABCDEFabcdefABCD" },
    ],
  };
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(url);
    assert.equal(init.headers.authorization, "Basic " + btoa(appId + ":" + secret));
    assert.equal(init.headers["privy-app-id"], appId);
    if (url.includes("/jwks.json")) return { ok: true, json: async () => ({ keys: [{ ...jwk, kid: "test-key", alg: "ES256" }] }) };
    return { ok: true, json: async () => user };
  };
  const verified = await verifyPrivyAccessToken({ token, appId, appSecret: secret, fetchImpl });
  assert.equal(verified.ok, true);
  assert.equal(verified.email, "member@example.com");
  assert.equal(verified.address, "0xabcDEFabcdefABCDEFabcdefABCDEFabcdefABCD");
  assert.match(seen[0], /\/jwks\.json$/);
  assert.equal(JSON.stringify(verified).includes(secret), false);
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(String(line));
  let bad;
  try {
    bad = await verifyPrivyAccessToken({ token: token.slice(0, -4) + "aaaa", appId, appSecret: secret, fetchImpl });
  } finally {
    console.log = original;
  }
  assert.equal(bad.ok, false);
  assert.equal(bad.reason, "bad_signature");
  assert.doesNotMatch(bad.error, /privy-test-secret|eyJ/);
  const logged = JSON.parse(logs.at(-1));
  assert.deepEqual(logged, { event: "guild.privy.verify", result: "error", reason: "bad_signature", status: null });
  assert.equal(logs.join("").includes(secret), false);
  assert.equal(logs.join("").includes(token), false);
});

test("a Privy users API 401 is a server misconfiguration, not a bad code", async () => {
  const appId = "clank-app-1";
  const secret = "privy-test-secret";
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const exp = Math.floor(Date.now() / 1000) + 600;
  const token = await signToken({ privateKey: pair.privateKey, appId, exp });
  const fetchImpl = async (url) => {
    if (String(url).includes("/jwks.json")) return { ok: true, status: 200, json: async () => ({ keys: [{ ...jwk, kid: "test-key", alg: "ES256" }] }) };
    return { ok: false, status: 401, json: async () => ({ error: secret }) };
  };
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(String(line));
  let verified;
  try {
    verified = await verifyPrivyAccessToken({ token, appId, appSecret: secret, fetchImpl });
  } finally {
    console.log = original;
  }
  assert.equal(verified.ok, false);
  assert.equal(verified.reason, "user_lookup_failed");
  assert.equal(verified.status, 401);
  const logged = JSON.parse(logs.at(-1));
  assert.equal(logged.reason, "user_lookup_failed");
  assert.equal(logged.status, 401);
  assert.equal(logs.join("").includes(token), false);
  assert.equal(logs.join("").includes(secret), false);

  const book = new GuildBook();
  const env = {
    GUILD: { async get() { return null; }, async put() {}, async list() { return { keys: [] }; } },
    GUILD_BOOK: book,
    GUILD_DEV_LINKS: "true",
    PRIVY_APP_ID: appId,
    PRIVY_APP_SECRET: secret,
    GUILD_FETCH: fetchImpl,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  const joined = await handleGuild(new Request("https://clanksmith.com/guild", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ email: "member@example.com", handle: "member" }).toString(),
  }), env);
  const devLink = (await joined.json()).devLink;
  const entered = await handleGuild(new Request(devLink, { method: "POST" }), env);
  const cookie = decodeURIComponent((entered.headers.get("set-cookie") || "").match(/guild_session=([^;]+)/)[1]);
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/wallet", {
    method: "POST",
    headers: {
      origin: "https://clanksmith.com",
      cookie: "guild_session=" + cookie,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({ access_token: token }),
  }), env);
  assert.equal(saved.status, 503);
  const body = await saved.json();
  assert.equal(body.error, "Wallet login is misconfigured on our side. Paste an external address for now.");
  assert.equal(JSON.stringify(body).includes(token), false);
  assert.equal(JSON.stringify(body).includes(secret), false);
});

test("the connect note names the Privy dashboard values and the secret commands", () => {
  const note = readFileSync(new URL("../../site/guild/connect.md", import.meta.url), "utf8");
  assert.match(note, /https:\/\/clanksmith\.com/);
  assert.match(note, /PRIVY_APP_ID/);
  assert.match(note, /PRIVY_APP_SECRET/);
  assert.match(note, /npx wrangler secret put PRIVY_APP_ID --config worker\/wrangler\.jsonc/);
  assert.match(note, /npx wrangler secret put PRIVY_APP_SECRET --config worker\/wrangler\.jsonc/);
  assert.match(note, /jwks\.json/);
  assert.equal(note.includes("\u2014") || note.includes("\u2013"), false);
  const client = readFileSync(new URL("../../site/guild-wallet.js", import.meta.url), "utf8");
  assert.match(client, /@privy-io\/js-sdk-core/);
  assert.match(client, /access_token/);
  assert.match(client, /const \{ user \} = await api\.user\.get\(\)/);
  assert.match(client, /user\?\.linked_accounts/);
  assert.match(client, /embeddedWallet\.create\(\{\}\)/);
  assert.doesNotMatch(client, /createEthereumWallet/);
  assert.match(client, /let step = "login"/);
  assert.match(client, /step = "create"/);
  assert.match(client, /step = "save"/);
  assert.match(client, /console\.error\("guild wallet", step, code, message\)/);
  assert.match(client, /That code did not work\. Request a new code and use the newest email\./);
  assert.match(client, /The magic wallet could not be created \(/);
  assert.match(client, /A new code replaces the old one/);
  assert.match(client, /30000/);
  assert.doesNotMatch(client, /PRIVY_APP_SECRET|privy-test-secret/);
  assert.equal(client.includes("\u2014") || client.includes("\u2013"), false);
});

test("Privy hosts are added to Guild pages only when both secrets are set", async () => {
  const assets = { ASSETS: { fetch: async () => new Response("guild page", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }) } };
  const plain = await handleRequest(new Request("https://clanksmith.com/guild"), assets);
  assert.doesNotMatch(plain.headers.get("content-security-policy"), /privy\.io|esm\.sh/);
  const enabled = await handleRequest(new Request("https://clanksmith.com/guild"), {
    ...assets,
    PRIVY_APP_ID: "clank-app-1",
    PRIVY_APP_SECRET: "privy-test-secret",
  });
  const policy = enabled.headers.get("content-security-policy");
  assert.match(policy, /https:\/\/esm\.sh/);
  assert.match(policy, /https:\/\/auth\.privy\.io/);
  assert.match(policy, /frame-src https:\/\/auth\.privy\.io/);
  const home = await handleRequest(new Request("https://clanksmith.com/"), {
    ...assets,
    PRIVY_APP_ID: "clank-app-1",
    PRIVY_APP_SECRET: "privy-test-secret",
  });
  assert.doesNotMatch(home.headers.get("content-security-policy"), /privy\.io|esm\.sh/);
});
