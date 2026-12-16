import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "smol-toml";
import { applyLocalFixes, assessLocal } from "../src/local.ts";

const token = "gld_" + "a".repeat(43);
const endpoint = "https://clanksmith.com/guild/mcp";
const section = "[mcp_servers.clanksmith-guild]";
const headers = "[mcp_servers.clanksmith-guild.http_headers]";
const auth = 'Authorization = "Bearer ' + token + '"';

function fixture(t: TestContext, source: string) {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-config-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const directory = join(home, ".codex");
  const path = join(directory, "config.toml");
  mkdirSync(directory);
  writeFileSync(path, source);
  return { options: { home, token, platform: "linux" as const }, path, directory, text: () => readFileSync(path, "utf8") };
}

test("a commented quoted Guild table is repaired in place, preserving other fields, comments, CRLF and unrelated profiles", (t) => {
  const source = [
    'model = "original"',
    '["mcp_servers" . \'clanksmith-guild\'] # managed',
    '  url = "old" # custom endpoint',
    'startup_timeout_sec = 30',
    '[mcp_servers."clanksmith-guild".http_headers] # extra headers',
    "  'authorization' = 'old' # keep this",
    'X-Other = "abc"',
    '[profiles.personal] # retain',
    'model = "profile-model"',
    '',
  ].join("\r\n");
  const { options, text } = fixture(t, source);
  assert.deepEqual(assessLocal(options).wrong, ["Codex"]);
  const [result] = applyLocalFixes(options);
  assert.equal(result.action, "updated");
  assert.equal(readFileSync(result.backup!, "utf8"), source);
  const expected = source.replace('"old"', JSON.stringify(endpoint)).replace("'old'", JSON.stringify("Bearer " + token));
  assert.equal(text(), expected);
  assert.doesNotThrow(() => parse(text()));
  assert.equal(assessLocal(options).status, "ok");
  assert.equal(applyLocalFixes(options)[0].action, "skipped");
  assert.equal(text(), expected);
});

test("the end of a Guild section with a commented profile survives adding the header table", (t) => {
  const source = [section, 'url = "old"', '[profiles.personal] # managed', 'model = "keep"'].join("\n");
  const { options, text } = fixture(t, source);
  assert.equal(applyLocalFixes(options)[0].action, "updated");
  assert.ok(text().includes('[profiles.personal] # managed\nmodel = "keep"'));
  assert.ok(text().includes(headers + "\n" + auth));
  assert.equal(assessLocal(options).status, "ok");
});

test("matching strings belonging to other servers never count as a configured Guild server", (t) => {
  const source = ['[mcp_servers.other]', 'url = "' + endpoint + '"', '[mcp_servers.third.http_headers]', auth].join("\n");
  const { options, text } = fixture(t, source);
  assert.deepEqual(assessLocal(options).missing, ["Codex"]);
  assert.equal(applyLocalFixes(options)[0].action, "updated");
  assert.ok(text().startsWith(source));
  assert.equal(assessLocal(options).status, "ok");
});

test("read valid inline TOML and quoted, lower-case authorization without rewriting", (t) => {
  const source = [section, 'url = "' + endpoint + '"', "http_headers = { 'authorization' = 'Bearer " + token + "' }"].join("\n");
  const { options, text } = fixture(t, source);
  assert.equal(assessLocal(options).status, "ok");
  assert.equal(applyLocalFixes(options)[0].action, "skipped");
  assert.equal(text(), source);
});

for (const [name, source, reason] of [
  ["disabled connector", [section, "enabled = false", 'url = "' + endpoint + '"', headers, auth].join("\n"), /disabled/],
  ["conflicting authentication", [section, 'bearer_token_env_var = "MY_GUILD_TOKEN"', headers, auth].join("\n"), /custom/],
  ["duplicate table", [section, section, headers, auth].join("\n"), /syntax/],
  ["custom inline settings", 'mcp_servers = { clanksmith-guild = { url = "old" } }', /custom/],
  ["misleading multiline content", ['instructions = """', section, 'url = "old"', '"""', section, 'url = "old"'].join("\n"), /custom/],
] as const) {
  test("leave ambiguous or invalid config untouched for " + name, (t) => {
    const { options, text, directory } = fixture(t, source);
    const report = assessLocal(options);
    assert.equal(report.status, "fail");
    assert.equal(report.fixable, false);
    assert.match(report.detail, reason);
    const [result] = applyLocalFixes(options);
    assert.equal(result.action, "skipped");
    assert.match(result.error || "", reason);
    assert.ok(!JSON.stringify({ report, result }).includes(token));
    assert.equal(text(), source);
    assert.deepEqual(readdirSync(directory), ["config.toml"]);
  });
}

test("a targeted fix touches only the requested client and refuses an unknown id", (t) => {
  const { options, text } = fixture(t, 'model = "test"\n');
  const cursor = join(options.home, ".cursor");
  mkdirSync(cursor);
  writeFileSync(join(cursor, "mcp.json"), "{}");
  assert.deepEqual(applyLocalFixes({ ...options, target: "unknown" }), []);
  assert.equal(text(), 'model = "test"\n');
  assert.deepEqual(applyLocalFixes({ ...options, target: "codex" }).map((row) => row.action), ["updated"]);
  assert.equal(readFileSync(join(cursor, "mcp.json"), "utf8"), "{}");
  const report = assessLocal(options);
  assert.deepEqual(report.correct, ["Codex"]);
  assert.deepEqual(report.missing, ["Cursor"]);
  assert.equal(report.status, "ok");
  assert.equal(assessLocal({ ...options, target: "cursor" }).status, "fail");
});

test("an unreadable client does not block independent repairs", (t) => {
  const { options, text } = fixture(t, 'model = "test"\n');
  mkdirSync(join(options.home, ".cursor"));
  writeFileSync(join(options.home, ".cursor", "mcp.json"), "invalid");
  assert.deepEqual(applyLocalFixes(options).map((row) => row.action), ["skipped", "updated"]);
  assert.ok(text().includes(section));
  assert.equal(readFileSync(join(options.home, ".cursor", "mcp.json"), "utf8"), "invalid");
});
