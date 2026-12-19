import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";

const ORIGIN = "https://clanksmith.com";
const SOURCE = readFileSync(new URL("../guild.mjs", import.meta.url), "utf8");
// Read the routes from the router, so a new admin page is covered without editing this test.
const PATHS = [...new Set(SOURCE.match(/"\/guild\/admin(?:\/[a-z/-]+)?"/g).map((path) => JSON.parse(path)))]
  .filter((path) => path !== "/guild/admin/login");

function world() {
  const store = new Map();
  return {
    GUILD: {
      async get(key) { return store.has(key) ? store.get(key) : null; },
      async put(key, value) { store.set(key, String(value)); },
      async list() { return { keys: [], list_complete: true }; },
    },
    GUILD_BOOK: new GuildBook(),
    AI_USAGE: { recordAiUsage() {}, aiUsage: () => ({ startedAt: 1, rows: [] }) },
    X_REVIEW_TOKEN: "review-secret",
    GUILD_DEV_LINKS: "true",
    ASSETS: { fetch: async () => new Response("ok") },
  };
}

async function signIn(env) {
  const joined = await handleGuild(new Request(ORIGIN + "/guild", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "ada@example.com" }),
  }), env);
  const entered = await handleGuild(new Request((await joined.json()).devLink, { method: "POST" }), env);
  return entered.headers.get("set-cookie").match(/guild_session=[^;]+/)[0];
}

test("a signed-in member cannot open or use any admin page", async () => {
  const env = world();
  const session = await signIn(env);
  assert.ok(PATHS.includes("/guild/admin/costs") && PATHS.length > 25);
  const value = session.split("=")[1];
  // A member session is not an admin cookie, even under the admin cookie's name.
  for (const cookie of ["", session, session + "; guild_admin=" + value, "guild_admin=1"]) {
    for (const path of PATHS) {
      for (const method of ["GET", "POST"]) {
        const response = await handleGuild(new Request(ORIGIN + path, {
          method, headers: { cookie, origin: ORIGIN, accept: "text/html" },
          ...(method === "POST" ? { body: new URLSearchParams({ claim_id: "c" }) } : {}),
        }), env);
        const body = await response.text();
        const where = method + " " + path;
        if (response.status === 200) assert.match(body, /name="token"/, where + " shows more than the sign-in form");
        else assert.ok([401, 403, 404, 405].includes(response.status), where + " returned " + response.status);
        assert.doesNotMatch(body, /class="admin-nav"|Projected cost/, where);
      }
    }
  }
});

test("the member dashboard shows no admin links or AI costs", async () => {
  const env = world();
  const cookie = await signIn(env);
  const response = await handleGuild(new Request(ORIGIN + "/guild/dashboard", { headers: { cookie } }), env);
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.doesNotMatch(body, /\/guild\/admin|AI costs|Projected cost/);
});
