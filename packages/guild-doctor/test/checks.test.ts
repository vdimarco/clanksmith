import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyLocalFixes, assessLocal } from "../src/local.ts";
import { formatText, refreshLocalCheck, runChecks } from "../src/checks.ts";
import { desktopJobBoard } from "../src/index.ts";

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

function connectedOptions(home: string, extra: Record<string, unknown> = {}, calls: string[] = []) {
  const body = doctorBody(extra);
  return {
    home, token: TOKEN, origin: ORIGIN,
    fetch: fetchRoutes({
      "/guild/doctor": { status: 200, body },
      "/guild/doctor/heartbeat": { status: 200, body: { ok: true, capacity: body.capacity } },
      "/guild/mcp": { status: 200, body: { result: { serverInfo: { name: "clanksmith-guild" } } } },
    }, calls),
  };
}

test("fresh CLI setup shows one sign-in failure and hidden-input instructions without any requests", async () => {
  const calls: string[] = [];
  const report = await runChecks({ home: homeWith({ ".codex": "" }), fetch: fetchRoutes({}, calls) });
  assert.deepEqual(calls, []);
  assert.deepEqual(report.checks.filter(row => row.status === "fail").map(row => row.id), ["sign-in"]);
  assert.equal(report.checks.some(row => row.fixable), false);
  const output = formatText(report);
  assert.match(output, /npx clanksmith-guild-doctor --login/);
  assert.match(output, /hidden prompt/);
  assert.match(output, /GUILD_DOCTOR_TOKEN/);
  assert.doesNotMatch(output, /click Connect Guild Doctor/i);
});

test("a rejected sign-in or MCP probe never offers a local repair", async () => {
  const home = homeWith({ ".cursor/mcp.json": "{}" });
  for (const [status, mcp] of [[401, 200], [200, 401], [200, 503]]) {
    const options = {
      home, token: TOKEN, target: "cursor",
      fetch: fetchRoutes({
        "/guild/doctor": { status, body: status === 200 ? doctorBody() : {} },
        "/guild/mcp": { status: mcp, body: { result: { serverInfo: { name: "clanksmith-guild" } } } },
      }, []),
    };
    const report = await runChecks(options);
    assert.equal(report.worst, "fail");
    assert.equal(report.checks.some(row => row.fixable), false);
    assert.equal(refreshLocalCheck(report, options).checks.some(row => row.fixable), false);
    assert.doesNotMatch(formatText(report), /Write the Guild MCP entry/);
  }
});

test("a recent paired worker needs no extra MCP entries, but explicit client checks and mismatches still count", async () => {
  const body = doctorBody();
  const agent = { ...body.agent, workerPaired: true, lastPairedWorkPoll: body.now - 60_000, lastWorkPoll: 0, lastMcpRequest: 0 };
  const home = homeWith({ ".codex/config.toml": "model = \"test\"\n", ".cursor": "" });
  const options = connectedOptions(home, { agent });
  const report = await runChecks(options);
  assert.equal(report.worst, "ok");
  assert.match(report.checks.find(row => row.id === "local-config")!.detail, /paired worker/);
  assert.equal(report.checks.some(row => row.fixable), false);
  const targeted = await runChecks({ ...options, target: "codex" });
  const local = targeted.checks.find(row => row.id === "local-config")!;
  assert.equal(local.fixable, true);
  assert.match(local.detail, /Codex/);
  assert.doesNotMatch(local.detail, /Cursor/);
  const stale = await runChecks(connectedOptions(home, { agent: { ...agent, lastPairedWorkPoll: body.now - 86_400_000 } }));
  assert.notEqual(stale.checks.find(row => row.id === "local-config")?.status, "ok");
  writeFileSync(join(home, ".cursor", "mcp.json"), JSON.stringify({
    mcpServers: { "clanksmith-guild": { type: "http", url: ORIGIN + "/guild/mcp", headers: { Authorization: "Bearer previous" } } },
  }));
  const mismatched = await runChecks(options);
  assert.equal(mismatched.checks.find(row => row.id === "local-config")?.status, "fail");
});

test("refreshing a targeted fix rechecks only local files, including overall status", async () => {
  const calls: string[] = [];
  const home = homeWith({ ".codex": "", ".cursor/mcp.json": "{bad" });
  const options = { ...connectedOptions(home, {}, calls), target: "codex" };
  const before = await runChecks(options);
  assert.equal(before.worst, "fail");
  const expected = calls.slice();
  applyLocalFixes(options);
  const after = refreshLocalCheck(before, options);
  assert.deepEqual(calls, expected);
  assert.deepEqual(before.checks.slice(0, -1), after.checks.slice(0, -1));
  assert.equal(after.worst, "ok");
  assert.equal(after.ok, true);
  assert.equal(before.ok, false);
  assert.equal(readFileSync(join(home, ".cursor", "mcp.json"), "utf8"), "{bad");
});

test("the worker distinguishes membership eligibility from compatibility and old queue messages", async () => {
  const { work } = doctorBody();
  const home = homeWith({});
  async function worker(extra: Record<string, unknown>) {
    const report = await runChecks(connectedOptions(home, { work: { ...work, ...extra } }));
    return report.checks.find(row => row.id === "worker")!;
  }
  const incompatible = await worker({
    wait: { reason: "no_compatible_work", message: "No more work is available that this worker can complete from a brief." },
  });
  assert.equal(incompatible.status, "warn");
  assert.match(incompatible.detail, /last poll/);
  assert.match(incompatible.detail, /eligible for this membership/);
  const stale = await worker({ wait: { reason: "no_jobs", message: "No jobs are open." } });
  assert.equal(stale.status, "ok");
  assert.doesNotMatch(stale.detail, /No jobs are open/);
  const capped = await worker({ research: { ...work.research, capped: true, used: 8 } });
  assert.equal(capped.status, "ok");
  assert.match(capped.detail, /research cap is reached/);
  const paused = await worker({ workLimit: 0, wait: { reason: "no_jobs", message: "No jobs are open." } });
  assert.equal(paused.status, "warn");
  assert.match(paused.detail, /paused/);
  assert.doesNotMatch(paused.detail, /eligible for this membership|No jobs are open/);
});

test("a 429 after another client checked in refreshes an offline snapshot once, without a second heartbeat", async () => {
  const live = doctorBody();
  const offline = doctorBody({ capacity: { ...live.capacity, online: false, lastSeen: null } });
  for (const initialOnline of [false, true]) {
    const calls: string[] = [];
    let reads = 0;
    const options = connectedOptions(homeWith({}));
    const report = await runChecks({
      ...options,
      fetch: async (url, init) => {
        const path = new URL(url).pathname;
        calls.push(path);
        if (path === "/guild/doctor") return Response.json(++reads === 1 && !initialOnline ? offline : live);
        if (path === "/guild/doctor/heartbeat") return Response.json({ error: "Rate limited" }, { status: 429 });
        return options.fetch(url, init);
      },
    });
    assert.equal(reads, initialOnline ? 1 : 2);
    assert.equal(calls.filter(path => path === "/guild/doctor/heartbeat").length, 1);
    assert.equal(report.capacity?.online, true);
    const row = report.checks.find(row => row.id === "capacity")!;
    assert.equal(row.status, "ok");
    assert.match(row.detail, /Heartbeat is online/);
    assert.doesNotMatch(row.detail, /offline|No heartbeat yet/);
  }
});

test("an unconfirmed rate-limited heartbeat stays a warning rather than claiming online or offline", async () => {
  const calls: string[] = [];
  const report = await runChecks({
    home: homeWith({}), token: TOKEN,
    fetch: fetchRoutes({
      "/guild/doctor": { status: 200, body: doctorBody({ capacity: { ...doctorBody().capacity, online: false, lastSeen: null } }) },
      "/guild/doctor/heartbeat": { status: 429, body: {} },
    }, calls),
  });
  const row = report.checks.find(row => row.id === "capacity")!;
  assert.equal(row.status, "warn");
  assert.match(row.detail, /could not be confirmed/);
  assert.doesNotMatch(row.detail, /No heartbeat yet|Heartbeat is (online|offline)/);
  assert.equal(calls.filter(line => line === "GET /guild/doctor").length, 2);
});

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

test("desktop reports select worker metrics from normal checks without changing CLI JSON", async () => {
  const calls: string[] = [];
  const body = doctorBody();
  const agent = { ...body.agent, workerPaired: true, lastPairedWorkPoll: body.now - 1000 };
  const extra = { agent: { ...agent, private: "hidden" }, work: {
    ...body.work, workLimit: "continuous", research: { ...body.work.research, extra: "hidden" },
    wait: { reason: "no_jobs", message: "private" },
  } };
  const options = connectedOptions(homeWith({}), extra, calls);
  const report = await runChecks({ ...options, desktop: true });
  assert.deepEqual(report.work, {
    ...agent, workLimit: "continuous", eligible: 2, allowResearch: true, hold: "", waitReason: "no_jobs",
    research: body.work.research,
  });
  assert.deepEqual(calls.filter(value => !value.startsWith("Bearer ")), [
    "GET /guild/doctor", "POST /guild/mcp", "POST /guild/doctor/heartbeat",
  ]);
  assert.equal(report.connectionInterrupted, undefined);
  assert.equal("jobBoard" in report, false, "older servers do not report a board");
  const cliReport = await runChecks(options);
  assert.equal("work" in cliReport, false);
  assert.equal("connectionInterrupted" in cliReport, false);
});

test("only the initial desktop status requests jobs and only a verified desktop receives them", async () => {
  const { now, capacity } = doctorBody();
  const jobBoard = {
    active: [{ id: "a", title: "Current task", claimedAt: now - 1000, expiresAt: now + 1000, automatic: false, rework: false }],
    open: [{ id: "b", title: "Open task", skills: ["code"], payLine: "$15" }],
  };
  const options = connectedOptions(homeWith({}), { jobBoard, capacity: { ...capacity, online: false } });
  for (const [desktop, verified] of [[true, true], [true, false], [false, true]]) {
    const calls: string[] = [];
    const report = await runChecks({
      ...options, desktop,
      fetch: async (url, init) => {
        calls.push(url.slice(ORIGIN.length));
        if (url.endsWith("/guild/mcp") && !verified) return Response.json({}, { status: 401 });
        if (url.endsWith("/heartbeat")) return Response.json({}, { status: 429 });
        return options.fetch(url, init);
      },
    });
    assert.deepEqual(calls, [
      desktop ? "/guild/doctor?jobs=1" : "/guild/doctor", "/guild/mcp", "/guild/doctor/heartbeat", "/guild/doctor",
    ]);
    if (desktop && verified) assert.deepEqual(report.jobBoard, jobBoard);
    else assert.equal("jobBoard" in report, false);
    assert.doesNotMatch(formatText(report), /Current task|Open task/);
  }
});

test("the desktop board selects display fields, sorts unexpired claims and keeps the Guild's open job order", () => {
  const { now } = doctorBody();
  const board = desktopJobBoard({
    active: [
      null, { id: "../other" }, { id: "expired", expiresAt: now },
      { id: "legacy", title: TOKEN, claimedAt: now + 10, automatic: "false", note: "private" },
      { id: "later", title: "  Fix\nlabels\u202e ", expiresAt: now + 5000, automatic: true, workBrief: "private" },
      { id: "next", title: "Check layout", expiresAt: now + 1000, claimedAt: now - 20, rework: true },
      { id: "next", title: "Duplicate" },
    ],
    open: [
      { id: TOKEN }, { id: "bad?id" }, { id: "bad#id" }, { id: "a".repeat(129) }, 7,
      { id: "gh-2", title: "Examples", skills: ["code", "code", 42, "gwc_private", "reviews"], payLine: "  $50 ", url: "private" },
      { id: "gh-1", title: "A".repeat(200), payLine: "gwr_private", workerId: "private" },
      { id: "gh-2", title: "Duplicate" },
    ],
    workResult: "private",
  }, now);
  assert.deepEqual(board, {
    active: [
      { id: "next", title: "Check layout", expiresAt: now + 1000, claimedAt: now - 20, rework: true, automatic: null },
      { id: "later", title: "Fix labels", expiresAt: now + 5000, claimedAt: 0, rework: false, automatic: true },
      { id: "legacy", title: "Guild assignment", expiresAt: 0, claimedAt: 0, rework: false, automatic: null },
    ],
    open: [
      { id: "gh-2", title: "Examples", skills: ["code", "reviews"], payLine: "$50" },
      { id: "gh-1", title: "A".repeat(160), skills: [], payLine: "" },
    ],
  });
});

test("only explicit flags enable job starts and safe display fields stay with the selected job", () => {
  const { now } = doctorBody();
  const board = desktopJobBoard({
    active: [
      { id: "manual", mode: "manual", summary: "  Update\nlabels", workBrief: "private" },
      { id: "queued", mode: "worker", awaitingPickup: true, summary: "private" },
      { id: "other", mode: "unknown", awaitingPickup: "true", summary: "private" },
    ],
    open: [
      { id: "ready", workerReady: true, manualAllowed: true, blockedReason: "private", summary: "A".repeat(350) },
      { id: "manual", workerReady: false, manualAllowed: true, blockedReason: " Requires\na workspace.\u202e " },
      { id: "blocked", workerReady: false, manualAllowed: "true", blockedReason: TOKEN, summary: TOKEN },
      { id: "malformed", workerReady: "true", manualAllowed: true, blockedReason: "private" },
      { id: "legacy" },
      { id: "unsafe", workerReady: false, blockedReason: "Open https://example.com/private" },
    ],
  }, now)!;
  assert.equal(board.active[0].summary, "Update labels");
  assert.equal(board.active[0].mode, "manual");
  assert.equal(board.active[1].mode, "worker");
  assert.equal(board.active[1].awaitingPickup, true);
  assert.equal(board.active[2].mode, undefined);
  assert.equal(board.active[2].awaitingPickup, undefined);
  const [ready, manual, blocked, malformed, legacy, unsafe] = board.open!;
  assert.equal(ready.workerReady, true);
  assert.equal(ready.manualAllowed, true);
  assert.equal(ready.blockedReason, "");
  assert.equal(ready.summary?.length, 300);
  assert.equal(manual.workerReady, false);
  assert.equal(manual.manualAllowed, true);
  assert.equal(manual.blockedReason, "Requires a workspace.");
  assert.equal(blocked.manualAllowed, false);
  for (const row of [blocked, unsafe]) assert.match(row.blockedReason!, /did not provide a reason/);
  for (const row of [malformed, legacy]) {
    assert.equal(row.workerReady, undefined);
    assert.equal(row.manualAllowed, undefined);
  }
  assert.doesNotMatch(JSON.stringify(board), /private|gld_|workBrief/);
});

test("a missing board and an unavailable catalog are different from a confirmed empty list", () => {
  const { now } = doctorBody();
  for (const board of [undefined, null, {}, { active: "bad", open: [] }]) {
    assert.equal(desktopJobBoard(board, now), undefined);
  }
  for (const open of [null, undefined, {}]) {
    assert.deepEqual(desktopJobBoard({ active: [], open }, now), { active: [], open: null });
  }
  assert.deepEqual(desktopJobBoard({ active: [], open: [] }, now), { active: [], open: [] });
});

test("MCP polls never stand in for an absent or stale paired worker", async () => {
  const body = doctorBody();
  const home = homeWith({});
  for (const [age, expected] of [[null, "fail"], [15, "warn"], [14, "ok"]] as const) {
    const agent = { ...body.agent, workerPaired: true, railwayWorker: true, lastWorkPoll: body.now,
      lastPairedWorkPoll: age === null ? 0 : body.now - age * 60000, pairedState: "waiting", pairedReason: "" };
    const options = connectedOptions(home, {
      agent, accountLabel: "River.1",
      work: { ...body.work, wait: { reason: "draft_cooldown", message: "MCP-only wait" } },
    });
    const report = await runChecks({ ...options, desktop: true });
    const worker = report.checks.find(c => c.id === "worker")!;
    assert.equal(worker.status, expected);
    assert.match(worker.detail, /Railway worker/);
    assert.doesNotMatch(formatText(report), /MCP-only wait|River\.1|local worker is paired/);
    assert.equal(report.accountLabel, "River.1");
    assert.equal(report.work?.railwayWorker, true);
    assert.equal(report.work?.pairedState, "waiting");
    assert.equal(report.work?.waitReason, "");
  }
});

test("the CLI and desktop explain a timed paired wait instead of diagnosing a missing check-in", async () => {
  const body = doctorBody();
  const home = homeWith({});
  const until = body.now + 60000;
  for (const pairedReason of ["draft_cooldown", "paid_draft_pause"]) {
    const agent = { ...body.agent, workerPaired: true, railwayWorker: true, lastPairedWorkPoll: body.now - 3600000,
      pairedState: "waiting", pairedReason, pairedCooldownUntil: until };
    const options = connectedOptions(home, { agent, work: { ...body.work, wait: { reason: "other", message: "MCP only" } } });
    for (const desktop of [true, false]) {
      const report = await runChecks({ ...options, desktop });
      const worker = report.checks.find(c => c.id === "worker")!;
      assert.equal(worker.status, "warn");
      assert.match(worker.detail, /Railway worker/);
      assert.match(worker.detail, pairedReason === "paid_draft_pause" ? /Paid drafts are paused/ : /new drafts on hold/);
      assert.ok(worker.fix.includes(new Date(until).toISOString()));
      assert.doesNotMatch(formatText(report), /Check the Railway worker|MCP only/);
      assert.equal(report.work?.cooldownUntil, desktop ? until : undefined);
    }
  }
});

test("only a live, matching paired wait excuses an overdue poll and a zero allowance stays paused", async () => {
  const body = doctorBody();
  const home = homeWith({});
  const base = { ...body.agent, workerPaired: true, lastPairedWorkPoll: body.now - 3600000,
    pairedState: "waiting", pairedReason: "paid_draft_pause", pairedCooldownUntil: body.now + 60000 };
  for (const override of [
    { pairedCooldownUntil: undefined }, { pairedCooldownUntil: body.now }, { pairedCooldownUntil: body.now - 1 },
    { pairedCooldownUntil: String(body.now + 60000) }, { pairedCooldownUntil: Number.MAX_SAFE_INTEGER },
    { pairedReason: "no_eligible_work" }, { pairedState: "assigned" }, { lastPairedWorkPoll: 0 },
  ]) {
    const report = await runChecks({ ...connectedOptions(home, { agent: { ...base, ...override } }), desktop: true });
    assert.match(report.checks.find(c => c.id === "worker")!.fix, /Check the paired worker/);
    assert.equal(report.work?.cooldownUntil, undefined);
  }
  const paused = connectedOptions(home, { agent: base, work: { ...body.work, workLimit: 0 } });
  const report = await runChecks({ ...paused, desktop: true });
  assert.match(report.checks.find(c => c.id === "worker")!.detail, /paused until you choose/);
  assert.equal(report.work?.cooldownUntil, undefined);
});

test("desktop selects paired wait codes and keeps invalid account labels out of view", async () => {
  const body = doctorBody();
  const agent = { ...body.agent, workerPaired: true, lastPairedWorkPoll: body.now - 2000,
    pairedReason: "draft_cooldown", pairedState: "private message" };
  const options = connectedOptions(homeWith({}), { accountLabel: "private@example.test", agent });
  const report = await runChecks({ ...options, desktop: true });
  assert.equal(report.accountLabel, undefined);
  assert.equal(report.work?.pairedState, undefined);
  assert.equal(report.work?.waitReason, "draft_cooldown");
  assert.match(report.checks.find(c => c.id === "worker")!.fix, /cooldown/);
});

test("desktop distinguishes transient connectivity issues from rejected or malformed credentials", async () => {
  const home = homeWith({});
  for (const [status, mcp, interrupted] of [
    [401, 503, false], [403, 200, false], [503, 401, false], [429, 200, true],
    [200, 408, true], [200, 500, true], [502, 503, true], [200, 403, false],
  ] as const) {
    const options = { home, token: TOKEN, desktop: true, fetch: fetchRoutes({
      "/guild/doctor": { status, body: status === 200 ? doctorBody() : {} },
      "/guild/mcp": { status: mcp, body: { result: { serverInfo: { name: "clanksmith-guild" } } } },
    }, []) };
    const report = await runChecks(options);
    assert.equal(Boolean(report.connectionInterrupted), interrupted, status + "/" + mcp);
    assert.equal(report.work, undefined);
    assert.equal(report.worst, "fail");
  }
  const offline = await runChecks({ home, token: TOKEN, desktop: true, fetch: async () => { throw new TypeError("offline"); } });
  assert.equal(offline.connectionInterrupted, true);
  const malformed = await runChecks({ home, token: TOKEN, desktop: true, fetch: async () => Response.json({}) });
  assert.equal(malformed.connectionInterrupted, undefined);
});

test("a failing Guild server does not send the member to replace a working sign-in", async () => {
  const run = (status: number) => runChecks({ home: homeWith({}), token: TOKEN, fetch: fetchRoutes({
    "/guild/doctor": { status, body: {} }, "/guild/mcp": { status, body: {} },
  }, []) });
  const down = await run(503);
  for (const id of ["sign-in", "mcp"]) {
    const row = down.checks.find(c => c.id === id)!;
    assert.equal(row.status, "fail");
    assert.match(row.fix, /Guild server is failing/);
    assert.doesNotMatch(row.fix, /sign in again|Authorization header/);
  }
  for (const row of down.checks.slice(2)) assert.match(row.fix, /do not need to change your setup/);
  const missing = await run(404);
  assert.match(missing.checks.find(c => c.id === "sign-in")!.fix, /sign in again/);
  assert.match(missing.checks.find(c => c.id === "mcp")!.fix, /Authorization header/);
});

test("a job's reason is never offered as the member's next step", async () => {
  const body = doctorBody();
  const work = { ...body.work, hold: "", workLimit: 2, wait: null, eligible: 0, reasons: { closed: 4 },
    reasonLines: [{ reason: "closed", count: 4, text: "That job is closed." }] };
  const report = await runChecks(connectedOptions(homeWith({}), { work }));
  const row = report.checks.find(c => c.id === "worker")!;
  assert.match(row.detail, /4 jobs: That job is closed/);
  assert.match(row.fix, /No action needed/);
});

test("only a rejected sign-in is reported as rejected to the desktop", async () => {
  const run = (status: number) => runChecks({ home: homeWith({}), token: TOKEN, desktop: true, fetch: fetchRoutes({
    "/guild/doctor": { status, body: {} }, "/guild/mcp": { status, body: {} },
  }, []) });
  assert.equal((await run(401)).signInRejected, true);
  assert.equal((await run(503)).signInRejected, undefined);
});
