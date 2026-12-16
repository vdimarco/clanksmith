import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyLocalFixes, assessLocal } from "../src/local.ts";
import { formatText, runChecks } from "../src/checks.ts";

const TOKEN = "gld_" + "a".repeat(43);
const ORIGIN = "https://clanksmith.com";

function homeWith(files: Record<string, string>) {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-"));
  for (const [name, body] of Object.entries(files)) {
    const path = join(home, name);
    mkdirSync(join(path, ".."), { recursive: true });
    if (body !== "") writeFileSync(path, body);
    else mkdirSync(path, { recursive: true });
  }
  return home;
}

function doctorBody(extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    now: 1_700_000_000_000,
    payoutSet: true,
    payoutSource: "external",
    agent: {
      lastMcpRequest: 1_700_000_000_000 - 60_000,
      lastWorkPoll: 1_700_000_000_000 - 120_000,
      lastPairedWorkPoll: 0,
      workerPaired: false,
    },
    work: {
      workLimit: 3,
      allowResearch: true,
      research: { cap: 8, used: 1, capped: false, freesAt: null },
      wait: null,
      hold: "",
      eligible: 2,
      reasons: {},
      reasonLines: [],
    },
    capacity: {
      maxConcurrent: 2,
      hoursPerWeek: 10,
      openSlots: 2,
      activeClaims: 0,
      set: true,
      lastSeen: 1_700_000_000_000 - 60_000,
      online: true,
      stale: false,
      agentState: "idle",
      version: "0.1.0",
    },
    ...extra,
  };
}

function fetchRoutes(routes: Record<string, { status: number; body: unknown }>, calls: string[]) {
  return async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push((init?.method || "GET") + " " + path);
    calls.push(String((init?.headers as Record<string, string> | undefined)?.authorization || ""));
    const hit = routes[path];
    if (!hit) return new Response("missing", { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: hit.status, headers: { "content-type": "application/json" } });
  };
}

test("a missing token points at the connect command", async () => {
  const report = await runChecks({ origin: ORIGIN, home: homeWith({}) });
  const signIn = report.checks.find((row) => row.id === "sign-in");
  assert.equal(signIn?.status, "fail");
  assert.match(signIn?.fix || "", /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(signIn?.fix || "", /https:\/\/clanksmith\.com\/guild\/doctor\/connect/);
  assert.equal((signIn?.fix || "").includes("\u2014") || (signIn?.fix || "").includes("\u2013"), false);
});

test("a signed-in member with a recent agent and a correct Cursor config is ok", async () => {
  const home = homeWith({
    ".cursor/mcp.json": JSON.stringify({
      mcpServers: {
        "clanksmith-guild": {
          type: "http",
          url: ORIGIN + "/guild/mcp",
          headers: { Authorization: "Bearer " + TOKEN },
        },
      },
    }),
  });
  const calls: string[] = [];
  const report = await runChecks({
    token: TOKEN,
    origin: ORIGIN,
    home,
    now: 1_700_000_000_000,
    fetch: fetchRoutes({
      "/guild/doctor": { status: 200, body: doctorBody() },
      "/guild/doctor/heartbeat": { status: 200, body: { ok: true, state: "idle", version: "0.1.0", online: true, capacity: doctorBody().capacity } },
      "/guild/mcp": { status: 200, body: { result: { serverInfo: { name: "clanksmith-guild" } } } },
    }, calls),
  });
  assert.equal(report.worst, "ok");
  assert.deepEqual(report.checks.map((row) => row.status), ["ok", "ok", "ok", "ok", "ok", "ok", "ok"]);
  assert.equal(report.checks.find((row) => row.id === "capacity")?.status, "ok");
  assert.match(report.checks.find((row) => row.id === "capacity")?.detail || "", /Open slots 2/);
  assert.match(report.checks.find((row) => row.id === "capacity")?.detail || "", /Heartbeat is online/);
  assert.equal(report.capacity?.maxConcurrent, 2);
  assert.equal(calls.includes("POST /guild/doctor/heartbeat"), true);
  assert.equal(calls.includes("POST /guild/work/next"), false);
  assert.match(calls.join("\n"), /Bearer gld_/);
  assert.doesNotMatch(formatText(report), /next_guild_work call was never/);
});

test("a rejected token fails sign-in and MCP without calling next_guild_work", async () => {
  const home = homeWith({});
  const calls: string[] = [];
  const report = await runChecks({
    token: TOKEN,
    origin: ORIGIN,
    home,
    fetch: fetchRoutes({
      "/guild/doctor": { status: 401, body: { error: "Connect with your guild agent token." } },
      "/guild/mcp": { status: 401, body: { error: "Connect with your guild agent token." } },
    }, calls),
  });
  assert.equal(report.checks.find((row) => row.id === "sign-in")?.status, "fail");
  assert.match(report.checks.find((row) => row.id === "sign-in")?.fix || "", /sign-in/i);
  assert.equal(report.checks.find((row) => row.id === "mcp")?.status, "fail");
  assert.equal(calls.some((line) => line.includes("next_guild_work")), false);
  assert.equal(calls.includes("POST /guild/doctor/heartbeat"), false);
  assert.equal(report.worst, "fail");
});

test("a missing wallet and a reached research cap explain what to do", async () => {
  const home = homeWith({});
  const report = await runChecks({
    token: TOKEN,
    origin: ORIGIN,
    home,
    fetch: fetchRoutes({
      "/guild/doctor": {
        status: 200,
        body: doctorBody({
          payoutSet: false,
          payoutSource: "",
          work: {
            workLimit: 3,
            allowResearch: true,
            research: { cap: 8, used: 8, capped: true, freesAt: 1_700_000_000_000 },
            wait: { reason: "research_daily_cap", message: "The daily research cap of 8 is reached. New research starts at midnight UTC." },
            hold: "",
            eligible: 0,
            reasons: { research_cap: 4 },
            reasonLines: [{ reason: "research_cap", count: 4, text: "The daily research cap of 8 is reached. New research starts at midnight UTC." }],
          },
        }),
      },
      "/guild/mcp": { status: 200, body: { result: { serverInfo: { name: "clanksmith-guild" } } } },
    }, []),
  });
  const worker = report.checks.find((row) => row.id === "worker");
  const wallet = report.checks.find((row) => row.id === "wallet");
  assert.equal(worker?.status, "warn");
  assert.match(worker?.detail || "", /8 of 8/);
  assert.match(worker?.detail || "", /4 jobs/);
  assert.match(worker?.fix || "", /midnight UTC/);
  assert.equal(wallet?.status, "fail");
  assert.match(wallet?.fix || "", /payout wallet/i);
});

test("no local agent config is a warning, and a wrong Cursor file is a one-click fix with a backup", () => {
  const empty = assessLocal({ home: homeWith({}), origin: ORIGIN, token: TOKEN });
  assert.equal(empty.status, "warn");
  assert.match(empty.fix, /remote/i);

  const home = homeWith({
    ".cursor/mcp.json": JSON.stringify({ mcpServers: { other: { url: "https://example.com" } } }),
    ".codex/config.toml": "model = \"gpt\"\n",
  });
  const before = readFileSync(join(home, ".cursor", "mcp.json"), "utf8");
  const broken = assessLocal({ home, origin: ORIGIN, token: TOKEN });
  assert.equal(broken.status, "fail");
  assert.equal(broken.fixable, true);
  const fixed = applyLocalFixes({ home, token: TOKEN, origin: ORIGIN, now: new Date("2026-12-15T18:00:00.000Z") });
  const cursor = fixed.find((row) => row.path.endsWith("mcp.json"));
  const codex = fixed.find((row) => row.path.endsWith("config.toml"));
  assert.equal(cursor?.action, "updated");
  assert.ok(cursor?.backup);
  assert.equal(readFileSync(cursor!.backup!, "utf8"), before);
  const written = JSON.parse(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"));
  assert.equal(written.mcpServers.other.url, "https://example.com");
  assert.equal(written.mcpServers["clanksmith-guild"].url, ORIGIN + "/guild/mcp");
  assert.equal(written.mcpServers["clanksmith-guild"].headers.Authorization, "Bearer " + TOKEN);
  assert.equal(codex?.action, "updated");
  const toml = readFileSync(join(home, ".codex", "config.toml"), "utf8");
  assert.match(toml, /model = "gpt"/);
  assert.match(toml, /\[mcp_servers\.clanksmith-guild\]/);
  assert.match(toml, new RegExp("Bearer " + TOKEN));
  assert.equal(assessLocal({ home, origin: ORIGIN, token: TOKEN }).status, "ok");
});

test("invalid JSON is not overwritten", () => {
  const home = homeWith({ ".cursor/mcp.json": "{not json" });
  const results = applyLocalFixes({ home, token: TOKEN, origin: ORIGIN });
  assert.equal(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"), "{not json");
  assert.ok(results.every((row) => row.action !== "updated" && row.action !== "created"));
});

test("an http origin that is not local is rejected", async () => {
  await assert.rejects(() => runChecks({ token: TOKEN, origin: "http://evil.example", home: homeWith({}) }));
});
