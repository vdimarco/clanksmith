import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { handleRequest } from "../site.mjs";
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
  const bad = await verifyPrivyAccessToken({ token: token.slice(0, -4) + "aaaa", appId, appSecret: secret, fetchImpl });
  assert.equal(bad.ok, false);
  assert.doesNotMatch(bad.error, /privy-test-secret|eyJ/);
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
  assert.match(client, /createEthereumWallet|embeddedWallet\.create/);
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
