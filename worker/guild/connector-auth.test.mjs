import assert from "node:assert/strict";
import test from "node:test";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { GuildBook } from "./book.mjs";
import { callbackName, challengeOf } from "./connector-auth.mjs";
import { handleRequest } from "../site.mjs";

const origin = "https://clanksmith.com";
const GROK = "grokbot://mcp/oauth/callback";
const verifier = "v".repeat(43);

function world() {
  const book = new GuildBook();
  const rows = new Map();
  const env = {
    GUILD_BOOK: book, GUILD_DEV_LINKS: "true",
    GUILD: { get: async key => rows.get(key) ?? null, put: async (key, value) => { rows.set(key, value); }, list: async () => ({ keys: [], list_complete: true }) },
    ASSETS: { fetch: () => new Response("asset", { status: 404 }) },
  };
  const send = (path, init = {}) => handleRequest(new Request(new URL(path, origin), { redirect: "manual", ...init }), env);
  const post = (path, fields, headers = {}) => send(path, { method: "POST", body: new URLSearchParams(fields),
    headers: { origin, "content-type": "application/x-www-form-urlencoded", ...headers } });
  return { book, env, send, post };
}

const cookieOf = (response, name) => (response.headers.getSetCookie().find(row => row.startsWith(name + "=")) || "").split(";")[0];

async function signIn({ post, send }, email = "member@example.com", cookie = "") {
  const joined = await post("/guild/join", { email }, { accept: "application/json" });
  const entered = await send((await joined.json()).devLink, { method: "POST", headers: { origin, cookie } });
  return { cookie: cookieOf(entered, "guild_session"), entered };
}

const unescape = text => text.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
const fieldsOf = page => Object.fromEntries([...page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, name, value]) => [name, unescape(value)]));

async function request(extra = {}) {
  return { response_type: "code", client_id: "gcl_" + "c".repeat(43), redirect_uri: GROK, state: "state&1",
    code_challenge: await challengeOf(verifier), code_challenge_method: "S256", resource: origin + "/guild/mcp", ...extra };
}

async function approve(site, cookie, extra) {
  const page = await site.send("/guild/oauth/authorize?" + new URLSearchParams(await request(extra)), { headers: { cookie } });
  assert.equal(page.status, 200);
  const done = await site.post("/guild/oauth/authorize", { ...fieldsOf(await page.text()), decision: "allow" }, { cookie });
  assert.equal(done.status, 200);
  return new URL(done.headers.get("refresh").replace("0;url=", ""));
}

const exchange = (site, code, extra = {}) => site.post("/guild/oauth/token", {
  grant_type: "authorization_code", code, client_id: "gcl_" + "c".repeat(43), redirect_uri: GROK, code_verifier: verifier, ...extra,
}, { origin: "https://elsewhere.example" });

test("a standard MCP client connects with browser sign-in and no pasted token", async () => {
  const site = world();
  const { cookie } = await signIn(site);
  const fetchFn = (url, init) => handleRequest(new Request(url, init), site.env);
  const saved = {};
  const provider = {
    redirectUrl: GROK,
    clientMetadata: { client_name: "Grok Bot", redirect_uris: [GROK], token_endpoint_auth_method: "none" },
    state: () => "from-grok",
    clientInformation: () => saved.client, saveClientInformation: value => { saved.client = value; },
    tokens: () => saved.tokens, saveTokens: value => { saved.tokens = value; },
    codeVerifier: () => saved.verifier, saveCodeVerifier: value => { saved.verifier = value; },
    redirectToAuthorization: url => { saved.url = url; },
  };
  const endpoint = new URL(origin + "/guild/mcp");
  const first = new StreamableHTTPClientTransport(endpoint, { authProvider: provider, fetch: fetchFn });
  await assert.rejects(new Client({ name: "grok", version: "1" }).connect(first));
  assert.equal(saved.url.pathname, "/guild/oauth/authorize");

  const page = await site.send(saved.url, { headers: { cookie } });
  const markup = await page.text();
  assert.match(markup, /Allow Grok Bot to use your Guild account\?/);
  assert.match(markup, /member@example\.com/);
  const done = await site.post("/guild/oauth/authorize", { ...fieldsOf(markup), decision: "allow" }, { cookie });
  const back = new URL(done.headers.get("refresh").replace("0;url=", ""));
  assert.equal(back.protocol, "grokbot:");
  assert.equal(back.searchParams.get("state"), "from-grok");

  assert.equal(await auth(provider, { serverUrl: endpoint, authorizationCode: back.searchParams.get("code"), fetchFn }), "AUTHORIZED");
  const client = new Client({ name: "grok", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(endpoint, { authProvider: provider, fetch: fetchFn }));
  const result = await client.callTool({ name: "check_guild_connection", arguments: {} });
  assert.match(JSON.stringify(result), /connected/);
  await client.close();

  const desk = await (await site.send("/guild", { headers: { cookie } })).text();
  assert.match(desk, /Grok Bot · added/);
  assert.doesNotMatch(desk, new RegExp(saved.tokens.access_token));
  assert.doesNotMatch(JSON.stringify(site.book.state), new RegExp(saved.tokens.access_token));

  const id = site.book.state.members[0].connectors[0].id;
  assert.equal((await site.post("/guild/oauth/disconnect", { id }, { cookie })).status, 303);
  assert.equal((await site.send("/guild/mcp", { method: "POST", headers: { authorization: "Bearer " + saved.tokens.access_token } })).status, 401);
});

test("a signed-out member returns to the approval page after the email link", async () => {
  const site = world();
  const page = await site.send("/guild/oauth/authorize?" + new URLSearchParams(await request()));
  assert.match(await page.text(), /Email my sign-in link/);
  const { cookie, entered } = await signIn(site, "new@example.com", cookieOf(page, "guild_connect"));
  assert.match(entered.headers.get("location"), /\/guild\/oauth\/authorize\?/);
  assert.match(await (await site.send(entered.headers.get("location"), { headers: { cookie } })).text(), /Allow Grok Bot/);
});

test("a code works once, only for the app that started the sign-in, and only for five minutes", async () => {
  const site = world();
  const { cookie } = await signIn(site);
  const code = async extra => (await approve(site, cookie, extra)).searchParams.get("code");
  for (const wrong of [{ code_verifier: "x".repeat(43) }, { redirect_uri: "http://localhost:8787/callback" }, { client_id: "gcl_" + "d".repeat(43) }]) {
    const value = await code();
    assert.equal((await exchange(site, value, wrong)).status, 400);
    assert.equal((await exchange(site, value)).status, 400, "a failed attempt uses the code");
  }
  const late = await code();
  site.book.state.members[0].connectorCodes[0].expiresAt = Date.now() - 1;
  assert.equal((await exchange(site, late)).status, 400);
  const good = await code();
  assert.equal((await exchange(site, good)).status, 200);
  assert.equal((await exchange(site, good)).status, 400);
  assert.equal(site.book.state.members[0].connectors.length, 1);
});

test("only known return addresses are accepted", async () => {
  const site = world();
  const { cookie } = await signIn(site);
  for (const bad of ["https://evil.example/callback", "http://localhost.evil.example/callback", "http://localhost@evil.example/", "grokbot://mcp/other",
    "https://www.cursor.com.evil.example/bot/mcp/oauth/callback", "javascript:alert(1)", "https://localhost/callback"]) {
    assert.equal(callbackName(bad), "", bad);
    const page = await site.send("/guild/oauth/authorize?" + new URLSearchParams(await request({ redirect_uri: bad })), { headers: { cookie } });
    assert.equal(page.status, 400);
    assert.equal(page.headers.get("refresh"), null);
    const registered = await site.send("/guild/oauth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [bad] }) });
    assert.equal(registered.status, 400);
  }
  assert.equal(callbackName("http://127.0.0.1:51234/callback"), "an app on this computer");
  for (const bad of [{ code_challenge_method: "plain" }, { code_challenge: "" }, { response_type: "token" }, { resource: "https://evil.example/mcp" }]) {
    assert.equal((await site.send("/guild/oauth/authorize?" + new URLSearchParams(await request(bad)), { headers: { cookie } })).status, 400);
  }
});

test("another site, another account or Cancel cannot grant access", async () => {
  const site = world();
  const { cookie } = await signIn(site);
  const fields = { ...await request(), account: "member@example.com", decision: "allow" };
  assert.equal((await site.post("/guild/oauth/authorize", fields, { cookie, origin: "https://evil.example" })).status, 403);
  const bare = await site.send("/guild/oauth/authorize", { method: "POST", body: new URLSearchParams(fields), headers: { cookie } });
  assert.equal(bare.status, 403);
  assert.equal((await site.post("/guild/oauth/authorize", fields)).status, 401);
  assert.equal((await site.post("/guild/oauth/authorize", { ...fields, account: "other@example.com" }, { cookie })).status, 409);
  const denied = await site.post("/guild/oauth/authorize", { ...fields, decision: "deny" }, { cookie });
  assert.match(denied.headers.get("refresh"), /error=access_denied/);
  assert.doesNotMatch(denied.headers.get("refresh"), /code=/);
  assert.equal(site.book.state.members[0].connectorCodes, undefined);
});

test("one member cannot remove another member's agent, and rotating the token disconnects all", async () => {
  const site = world();
  const owner = await signIn(site, "owner@example.com");
  const other = await signIn(site, "other@example.com");
  const { access_token: token } = await (await exchange(site, (await approve(site, owner.cookie)).searchParams.get("code"))).json();
  const member = site.book.state.members.find(row => row.email === "owner@example.com");
  const { id } = member.connectors[0];
  assert.equal((await site.post("/guild/oauth/disconnect", { id }, { cookie: other.cookie })).status, 400);
  assert.equal(member.connectors.length, 1);
  await site.post("/guild/token", {}, { cookie: owner.cookie });
  assert.equal(member.connectors, undefined);
  assert.equal((await site.send("/guild/mcp", { method: "POST", headers: { authorization: "Bearer " + token } })).status, 401);
});

test("the relay at /mcp is not described as needing a Guild sign-in", async () => {
  const site = world();
  assert.equal((await site.send("/.well-known/oauth-protected-resource")).status, 404);
  const preflight = await site.send("/guild/oauth/token", { method: "OPTIONS" });
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
});
