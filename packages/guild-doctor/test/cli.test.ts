import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TOKEN = "gld_" + "b".repeat(43);
const bin = fileURLToPath(new URL("../bin/clanksmith-guild-doctor.js", import.meta.url));

function listen(mcpStatus = 200, calls: string[] = []) {
  const body = {
    ok: true,
    accountId: "fixture-account-id",
    accountLabel: "fixture-account-label",
    now: Date.now(),
    payoutSet: false,
    payoutSource: "",
    agent: { lastMcpRequest: 0, lastWorkPoll: 0, lastPairedWorkPoll: 0, workerPaired: false },
    work: {
      workLimit: 0,
      allowResearch: false,
      research: { cap: 8, used: 0, capped: false, freesAt: null },
      wait: { reason: "no_eligible_work", message: "Nothing is eligible right now." },
      hold: "paused",
      eligible: 0,
      reasons: {},
      reasonLines: [],
    },
  };
  const server = createServer((req, res) => {
    calls.push(req.url || "");
    if (req.url === "/guild/doctor") {
      const ok = req.headers.authorization === "Bearer " + TOKEN;
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? body : { error: "Connect with your guild agent token." }));
      return;
    }
    if (req.url === "/guild/mcp") {
      res.writeHead(req.headers.authorization === "Bearer " + TOKEN ? mcpStatus : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { serverInfo: { name: "clanksmith-guild", version: "1.2.0" } } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: "http://127.0.0.1:" + port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function run(args: string[], env: NodeJS.ProcessEnv, stdin = "") {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, GUILD_DOCTOR_TOKEN: undefined, GUILD_DOCTOR_ORIGIN: undefined, ...env } });
    child.stdin.end(stdin);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

test("the CLI prints the checks and --json", async () => {
  const server = await listen();
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-cli-"));
  try {
    const text = await run(["--origin", server.url], {
      GUILD_DOCTOR_HOME: home,
      GUILD_DOCTOR_TOKEN: TOKEN,
    });
    assert.equal(text.code, 1);
    assert.match(text.stdout, /Guild Doctor/);
    assert.match(text.stdout, /Payout wallet/);
    assert.match(text.stdout, /No payout wallet is saved/);
    assert.match(text.stdout, /failed/);
    const json = await run(["--origin", server.url, "--json"], {
      GUILD_DOCTOR_HOME: home,
      GUILD_DOCTOR_TOKEN: TOKEN,
    });
    const report = JSON.parse(json.stdout);
    assert.doesNotMatch(text.stdout + json.stdout, /fixture-account|accountId|accountLabel/);
    assert.equal(report.worst, "fail");
    assert.ok(Array.isArray(report.checks));
    assert.equal(report.checks.find((row: { id: string }) => row.id === "mcp").status, "ok");
    assert.equal(report.checks.find((row: { id: string }) => row.id === "wallet").status, "fail");
  } finally {
    await server.close();
  }
});

test("no token tells you to run connect and does not call the network", async () => {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-cli-"));
  const text = await run(["--home", home, "--origin", "https://clanksmith.com"], {
    GUILD_DOCTOR_HOME: home,
    GUILD_DOCTOR_TOKEN: "",
  });
  assert.equal(text.code, 1);
  assert.match(text.stdout + text.stderr, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(text.stdout, /Guild Doctor does not have a Guild token yet/);
  assert.doesNotMatch(text.stdout + text.stderr, /gld_/);
});

test("connect prints the page when the browser does not open and exits on timeout", async () => {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-cli-"));
  const text = await run(["connect", "--home", home, "--origin", "https://clanksmith.com"], {
    GUILD_DOCTOR_HOME: home,
    GUILD_DOCTOR_TOKEN: "",
    GUILD_DOCTOR_CONNECT_MS: "200",
    GUILD_DOCTOR_CONNECT_PORT: "0",
    GUILD_DOCTOR_CONNECT_OPEN: "0",
    GUILD_DOCTOR_CONNECT_GRACE_MS: "0",
  });
  assert.equal(text.code, 1);
  assert.match(text.stderr, /https:\/\/clanksmith\.com\/guild\/doctor\/connect/);
  assert.match(text.stderr, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.doesNotMatch(text.stdout + text.stderr, /gld_/);
});

test("a bad token exits 1 and does not print the token", async () => {
  const server = await listen();
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-cli-"));
  try {
    const text = await run(["--origin", server.url, "--token", "gld_" + "c".repeat(43)], { GUILD_DOCTOR_HOME: home });
    assert.equal(text.code, 1);
    assert.match(text.stdout, /rejected this token/);
    assert.doesNotMatch(text.stdout + text.stderr, /gld_c{10}/);
  } finally {
    await server.close();
  }
});

test("login persists only a verified token, allows pending setup, and works on the next run", async (t) => {
  const server = await listen();
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-login-"));
  t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }); });
  const env = { GUILD_DOCTOR_HOME: home };
  const login = await run(["--origin", server.url, "--login", "--token-stdin", "--json"], env, TOKEN + "\n");
  assert.equal(login.code, 0);
  assert.equal((login.stdout + login.stderr).includes(TOKEN), false);
  assert.equal(JSON.parse(login.stdout).checks.find((row: { id: string }) => row.id === "wallet").status, "fail");
  const again = await run(["--json"], env);
  assert.equal(JSON.parse(again.stdout).checks[0].status, "ok");
  assert.equal(again.code, 1);
});

for (const failure of ["sign-in", "MCP"]) {
  test("a failed " + failure + " leaves previously saved sign-in and connectors intact", async (t) => {
    const server = await listen(failure === "MCP" ? 503 : 200);
    const home = mkdtempSync(join(tmpdir(), "guild-doctor-refusal-"));
    t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }); });
    const saved = join(home, ".config", "clanksmith", "guild-doctor.json");
    const connector = join(home, ".cursor", "mcp.json");
    mkdirSync(join(home, ".config", "clanksmith"), { recursive: true });
    mkdirSync(join(home, ".cursor"));
    const original = JSON.stringify({ token: "gld_" + "x".repeat(43), origin: server.url });
    writeFileSync(saved, original);
    writeFileSync(connector, "{}");
    const token = failure === "MCP" ? TOKEN : "gld_" + "c".repeat(43);
    const result = await run(["--json", "--login", "--fix", "--token-stdin"], { GUILD_DOCTOR_HOME: home }, token);
    assert.equal(result.code, 1);
    assert.equal((result.stdout + result.stderr).includes(token), false);
    assert.deepEqual(JSON.parse(result.stdout).fixes, []);
    assert.equal(readFileSync(saved, "utf8"), original);
    assert.equal(readFileSync(connector, "utf8"), "{}");
    assert.deepEqual(readdirSync(join(home, ".cursor")), ["mcp.json"]);
  });
}

test("a targeted repair checks once, preserves other agents, and keeps environment credentials ephemeral", async (t) => {
  const calls: string[] = [];
  const server = await listen(200, calls);
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-target-"));
  t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }); });
  mkdirSync(join(home, ".cursor"));
  mkdirSync(join(home, ".codex"));
  const result = await run(["--json", "--fix", "--target", "codex", "--origin", server.url], {
    GUILD_DOCTOR_HOME: home, GUILD_DOCTOR_TOKEN: TOKEN,
  });
  const json = JSON.parse(result.stdout);
  assert.equal(json.fixes.length, 1);
  assert.equal(json.fixes[0].action, "created");
  assert.equal(json.checks.at(-1).status, "ok");
  assert.equal((result.stdout + result.stderr).includes(TOKEN), false);
  assert.equal(existsSync(join(home, ".config", "clanksmith", "guild-doctor.json")), false);
  assert.deepEqual(readdirSync(join(home, ".cursor")), []);
  assert.deepEqual(calls, ["/guild/doctor", "/guild/mcp", "/guild/doctor/heartbeat"]);
});

test("invalid flags, missing values and malformed input fail before writing files or contacting the Guild", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-args-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cases = [
    ["--max-concurrent", "1"], ["--hours-per-week"], ["--max-concurrent", "-1", "--hours-per-week", "15"],
    ["--max-concurrent", "0", "--hours-per-week", "169"], ["--max-concurrent", "0.1", "--hours-per-week", "1"],
    ["--fix", "--target", "cdoex"], ["--token-stdin"], ["--login"], ["--oops"], ["--token", "wrong"],
  ];
  for (const args of cases) {
    const result = await run(args, { GUILD_DOCTOR_HOME: home });
    assert.equal(result.code, 2, args.join(" "));
  }
  assert.deepEqual(readdirSync(home), []);
});

test("watch mode keeps running when the Guild is down at startup", { timeout: 15000 }, async t => {
  const server = createServer((_req, res) => { res.writeHead(503); res.end(); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", () => resolve()));
  const home = mkdtempSync(join(tmpdir(), "doctor-watch-"));
  const address = server.address();
  const origin = "http://127.0.0.1:" + (typeof address === "object" && address ? address.port : 0);
  const child = spawn(process.execPath, [bin, "--watch", "--origin", origin, "--home", home], {
    env: { ...process.env, GUILD_DOCTOR_TOKEN: TOKEN }, stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => { child.kill(); server.close(); rmSync(home, { recursive: true, force: true }); });
  let output = "";
  const exited = new Promise(resolve => child.once("close", () => resolve("exited")));
  const watching = new Promise(resolve => child.stdout.on("data", chunk => {
    output += chunk;
    if (/Press Ctrl\+C to stop/.test(output)) resolve("watching");
  }));
  assert.equal(await Promise.race([exited, watching]), "watching", output);
  assert.equal(child.exitCode, null);
});
