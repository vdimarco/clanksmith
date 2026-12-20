import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { grokBotLink, scanAgents } from "../src/agents.js";
import { grokConnectLink } from "../../../worker/guild/setup.mjs";

const connections = ["codex", "claude-code", "cursor", "grok", "muse"].map(id => ({ id, label: id, installed: false, state: "missing", reason: "" }));
const jwt = claims => ["e30", Buffer.from(JSON.stringify(claims)).toString("base64url"), "sig"].join(".");

function fixture(t, files = {}) {
  const home = mkdtempSync(join(tmpdir(), "doctor-agents-"));
  const config = process.env.XDG_CONFIG_HOME;
  delete process.env.XDG_CONFIG_HOME;
  t.after(() => {
    if (config !== undefined) process.env.XDG_CONFIG_HOME = config;
    rmSync(home, { recursive: true, force: true });
  });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text, { mode: 0o755 });
  }
  return home;
}

test("an agent is found by its settings folder or its command, and others are left out", async t => {
  const windows = process.platform === "win32";
  const home = fixture(t, { ["bin/grok" + (windows ? ".exe" : "")]: "", "bin/muse/readme": "" });
  const rows = connections.map(row => ({ ...row, installed: row.id === "cursor" }));
  const found = await scanAgents({ home, connections: rows, directories: [join(home, "bin")] });
  assert.deepEqual(found.map(agent => agent.id), ["cursor", "grok"]);
});

test("the scan reports plans and sign-in without returning credentials or changing files", async t => {
  const home = fixture(t, {
    ".codex/auth.json": JSON.stringify({ tokens: { access_token: "secret-a", id_token: jwt({ email: "private@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro" } }) } }),
    ".claude/.credentials.json": JSON.stringify({ claudeAiOauth: { accessToken: "secret-b", subscriptionType: "max" } }),
    ".grok/auth.json": "{}", ".config/muse/auth.json": "broken",
  });
  const before = readdirSync(home, { recursive: true }).sort();
  const found = await scanAgents({ home, connections: connections.map(row => ({ ...row, installed: true })), directories: [] });
  const by = Object.fromEntries(found.map(agent => [agent.id, agent]));
  assert.deepEqual([by.codex.signedIn, by.codex.plan], [true, "Pro"]);
  assert.deepEqual([by["claude-code"].signedIn, by["claude-code"].plan], [true, "Max"]);
  assert.equal(by.grok.signedIn, false);
  assert.equal(by.muse.signedIn, null);
  assert.equal(by.cursor.signedIn, null);
  assert.doesNotMatch(JSON.stringify(found), /secret|private|example/);
  assert.deepEqual(readdirSync(home, { recursive: true }).sort(), before);
});

test("an unexpected plan value is dropped", async t => {
  const home = fixture(t, { ".claude/.credentials.json": JSON.stringify({ claudeAiOauth: { subscriptionType: "<img src=x>" } }) });
  const [claude] = await scanAgents({ home, connections: [{ ...connections[1], installed: true }], directories: [] });
  assert.deepEqual([claude.signedIn, claude.plan], [true, ""]);
});

test("the Grok Bot message matches the one on the Guild desk and fits the app's limit", () => {
  const link = grokBotLink("https://clanksmith.com");
  assert.equal(link, grokConnectLink("https://clanksmith.com"));
  const text = new URL(link).searchParams.get("text");
  assert.ok(text.length <= 1000);
  assert.match(text, /https:\/\/clanksmith\.com\/guild\/mcp/);
  assert.doesNotMatch(link, /gld_/);
});

test("Grok Bot is listed for browser sign-in, because its connectors live in the app", async t => {
  const home = fixture(t, { ".grokbot/state.json": "{}" });
  const found = await scanAgents({ home, connections: [], directories: [] });
  assert.deepEqual(found.map(agent => [agent.id, agent.state]), [["grok-bot", "in-app"]]);
});
