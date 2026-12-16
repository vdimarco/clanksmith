import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const TOKEN = "gld_" + "b".repeat(43);
const bin = fileURLToPath(new URL("../bin/clanksmith-guild-doctor.js", import.meta.url));

function listen() {
  const body = {
    ok: true,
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
    if (req.url === "/guild/doctor") {
      const ok = req.headers.authorization === "Bearer " + TOKEN;
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? body : { error: "Connect with your guild agent token." }));
      return;
    }
    if (req.url === "/guild/mcp") {
      res.writeHead(req.headers.authorization === "Bearer " + TOKEN ? 200 : 401, { "content-type": "application/json" });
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

function run(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env } });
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
