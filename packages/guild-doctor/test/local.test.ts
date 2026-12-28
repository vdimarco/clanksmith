import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { parse } from "smol-toml";
import { agentConnections, applyLocalFixes, assessLocal, configTargets, removeLocalEntry } from "../src/local.ts";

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

// Formats captured from each agent's own "mcp add" command.
const formats = {
  grok: { path: ".grok/config.toml", before: "[marketplace]\nname = \"keep\"\n", read: (text: string) => (parse(text) as any).mcp_servers["clanksmith-guild"], entry: { url: endpoint, headers: { Authorization: "Bearer " + token } } },
  antigravity: { path: ".gemini/config/mcp_config.json", before: "", read: (text: string) => JSON.parse(text).mcpServers["clanksmith-guild"], entry: { serverUrl: endpoint, headers: { Authorization: "Bearer " + token } } },
  opencode: { path: ".config/opencode/opencode.json", before: '{"update":"keep","mcp":{"servers":{}}}', read: (text: string) => JSON.parse(text).mcp.servers["clanksmith-guild"], entry: { type: "remote", url: endpoint, headers: { Authorization: "Bearer " + token } } },
  muse: { path: ".config/muse/settings.json", before: '{"schema_version":1,"keep":true}', read: (text: string) => JSON.parse(text).mcpServers["clanksmith-guild"], entry: { type: "streamable-http", url: endpoint, headers: { Authorization: "Bearer " + token } } },
};

function optInHome(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-agents-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const { path, before } of Object.values(formats)) {
    mkdirSync(join(home, path, ".."), { recursive: true });
    writeFileSync(join(home, path), before);
  }
  return { home, token, platform: "linux" as const, env: {} };
}

test("alternate homes cannot read, repair or remove the host's agent entries", (t) => {
  const host = optInHome(t);
  const isolated = optInHome(t);
  const selected = ["opencode", "muse"];
  applyLocalFixes({ ...host, selected });
  const old = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, APPDATA: process.env.APPDATA };
  const hostConfig = join(host.home, ".config");
  try {
    process.env.XDG_CONFIG_HOME = hostConfig;
    process.env.APPDATA = hostConfig;
    const options = { ...isolated, env: undefined };
    assert.deepEqual(assessLocal(options).correct, []);
    assert.ok(configTargets(options.home, "win32").every(item => item.path.startsWith(options.home)));
    assert.ok(agentConnections({ ...options, env: { XDG_CONFIG_HOME: hostConfig } })
      .filter(row => selected.includes(row.id)).every(row => row.state === "correct"));
    const fixes = applyLocalFixes({ ...options, selected, token: "fixture-only" });
    assert.equal(fixes.length, 2);
    assert.ok(fixes.every(fix => fix.path.startsWith(options.home)));
    for (const id of selected) assert.ok(removeLocalEntry({ home: options.home, id }).path.startsWith(options.home));
    assert.deepEqual(assessLocal(host).correct, ["OpenCode", "Muse Code"]);
  } finally {
    for (const [name, value] of Object.entries(old)) {
      if (value == null) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("new agents are never changed or reported until the member selects them", (t) => {
  const options = optInHome(t);
  assert.deepEqual(applyLocalFixes(options), []);
  assert.deepEqual(assessLocal(options).missing, []);
  for (const { path, before } of Object.values(formats)) assert.equal(readFileSync(join(options.home, path), "utf8"), before);
  const states = agentConnections(options).filter(row => row.id in formats).map(row => row.state);
  assert.deepEqual(states, ["missing", "missing", "missing", "missing"]);
});

for (const [id, { path, before, read, entry }] of Object.entries(formats)) {
  test("connecting " + id + " writes its own format and leaves the other agents alone", (t) => {
    const options = optInHome(t);
    const [result, ...others] = applyLocalFixes({ ...options, selected: [id] });
    assert.equal(others.length, 0);
    assert.equal(result.action, "updated");
    assert.equal(readFileSync(result.backup!, "utf8"), before);
    const text = readFileSync(join(options.home, path), "utf8");
    assert.deepEqual(JSON.parse(JSON.stringify(read(text))), entry);
    if (before) assert.match(text, /keep/);
    for (const [other, format] of Object.entries(formats))
      if (other !== id) assert.equal(readFileSync(join(options.home, format.path), "utf8"), format.before);
    assert.equal(assessLocal(options).status, "ok");
    assert.equal(agentConnections(options).find(row => row.id === id)!.state, "correct");
    // A later token change is now a repair of an agent the member chose.
    assert.equal(assessLocal({ ...options, token: "gld_" + "b".repeat(43) }).wrong.length, 1);
  });
}

test("OpenCode 1 settings are left for the member to change", (t) => {
  const options = optInHome(t);
  const path = join(options.home, formats.opencode.path);
  for (const source of ['{"provider":{}}', '{"mcp":{"other":{"type":"remote","url":"https://example.com"}}}']) {
    writeFileSync(path, source);
    assert.equal(applyLocalFixes({ ...options, selected: ["opencode"] })[0].action, "skipped");
    assert.equal(readFileSync(path, "utf8"), source);
  }
  writeFileSync(join(path, "..", "service.json"), "{}");
  writeFileSync(path, "{}");
  assert.equal(applyLocalFixes({ ...options, selected: ["opencode"] })[0].action, "updated");
});

const row = (options: Parameters<typeof agentConnections>[0], id: string) => agentConnections(options).find(item => item.id === id)!;

for (const [id, { path, before }] of Object.entries({
  ...formats,
  codex: { path: ".codex/config.toml", before: 'model = "keep"\n' },
  cursor: { path: ".cursor/mcp.json", before: '{"mcpServers":{"keep":{"url":"https://example.com"}}}' },
  vscode: { path: ".config/Code/User/mcp.json", before: '{"servers":{},"keep":true}' },
})) {
  test("disconnecting " + id + " restores its settings without a sign-in and keeps a backup", (t) => {
    const options = optInHome(t);
    const file = join(options.home, path);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, before);
    applyLocalFixes({ ...options, selected: [id] });
    const connected = readFileSync(file, "utf8");
    assert.equal(row(options, id).connected, true);
    const { home, platform, env } = options;
    const result = removeLocalEntry({ home, platform, env, id });
    assert.equal(result.action, "updated");
    assert.equal(readFileSync(result.backup!, "utf8"), connected);
    const after = readFileSync(file, "utf8");
    assert.ok(!after.includes(token) && !after.includes("clanksmith-guild"));
    if (path.endsWith(".toml")) assert.deepEqual(parse(after), parse(before));
    else assert.deepEqual(JSON.parse(after), before ? JSON.parse(before).mcpServers || !/antigravity|muse/.test(id) ? JSON.parse(before) : { ...JSON.parse(before), mcpServers: {} } : { mcpServers: {} });
    assert.deepEqual([row(options, id).connected, row(options, id).state], [false, "missing"]);
    assert.equal(removeLocalEntry({ home, platform, env, id }).action, "skipped");
    // The member can connect the agent again.
    assert.equal(applyLocalFixes({ ...options, selected: [id] })[0].action, "updated");
    assert.equal(row(options, id).state, "correct");
  });
}

test("disconnecting keeps other servers, comments, CRLF and disabled profiles in a TOML file", (t) => {
  const head = ["[mcp_servers.first] # one", 'url = "https://example.com"', ""];
  const guild = ['["mcp_servers" . \'clanksmith-guild\'] # managed', 'url = "old"', "enabled = false", "", '[mcp_servers."clanksmith-guild".http_headers]', auth, ""];
  const tail = ["# about my profile", "[profiles.personal] # retain", "limit = 9007199254740993", ""];
  const { options, text } = fixture(t, [...head, ...guild, ...tail].join("\r\n"));
  assert.equal(row(options, "codex").connected, true);
  assert.equal(removeLocalEntry({ ...options, id: "codex" }).action, "updated");
  assert.equal(text(), [...head, "", ...tail].join("\r\n"));
});

for (const [name, source] of [
  ["inline settings", 'mcp_servers = { clanksmith-guild = { url = "old" } }'],
  ["a lookalike inside text", ['instructions = """', section, 'url = "old"', '"""', section, 'url = "old"'].join("\n")],
] as const) {
  test("disconnecting leaves the file alone for " + name, (t) => {
    const { options, text, directory } = fixture(t, source);
    const result = removeLocalEntry({ ...options, id: "codex" });
    assert.equal(result.action, "failed");
    assert.match(result.error!, /Delete the clanksmith-guild entry/);
    assert.equal(text(), source);
    assert.deepEqual(readdirSync(directory), ["config.toml"]);
  });
}

test("disconnecting an unknown or broken agent changes nothing", (t) => {
  const { options, text } = fixture(t, "not toml");
  assert.equal(removeLocalEntry({ ...options, id: "other" }).action, "failed");
  assert.equal(removeLocalEntry({ ...options, id: "codex" }).action, "failed");
  assert.equal(row(options, "codex").connected, false);
  assert.equal(text(), "not toml");
});
