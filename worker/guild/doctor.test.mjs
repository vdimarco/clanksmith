import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { LEAD_RULES } from "./leads.mjs";
import { doctorDownloadUrls, linuxArchiveUrl } from "./doctor.mjs";
import { handleGuild } from "../guild.mjs";

const TOKEN = "review-secret";
const TOP_KEYS = [
  "adsReportingConfigured",
  "attribution",
  "claims",
  "closedJobs",
  "commissions",
  "ledger",
  "members",
  "outcomes",
  "overview",
  "settings",
];

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list({ prefix } = {}) {
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix || "")).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function world() {
  const book = new GuildBook();
  return {
    book,
    env: {
      GUILD: memoryKv(),
      GUILD_BOOK: book,
      X_REVIEW_TOKEN: TOKEN,
      GUILD_DEV_LINKS: "true",
      GUILD_ONBOARDING_PREVIEW: "true",
      GUILD_ONBOARDING_ORGANIC: "true",
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    },
  };
}

function cookieFrom(response) {
  const raw = response.headers.get("set-cookie") || "";
  const match = raw.match(/guild_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function signIn(env, url = "https://clanksmith.com/guild") {
  const response = await handleGuild(new Request(url, {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "ada@example.com" }),
  }), env);
  assert.equal(response.status, 200);
  const entered = await handleGuild(new Request((await response.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.status, 303);
  return cookieFrom(entered);
}

test("GET /guild/doctor is read-only, member scoped, and rejects a bad token", async () => {
  const { env, book } = world();
  const anon = await handleGuild(new Request("https://clanksmith.com/guild/doctor"), env);
  assert.equal(anon.status, 401);
  const bad = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer gld_not-a-member" },
  }), env);
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).error, "Connect with your guild agent token.");
  const mcp = await handleGuild(new Request("https://clanksmith.com/guild/mcp", {
    method: "POST",
    headers: { authorization: "Bearer gld_not-a-member", accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  }), env);
  assert.equal(mcp.status, 401);

  const cookie = await signIn(env);
  const member = book.state.members.find((row) => row.email === "ada@example.com");
  const token = member.revealToken;
  assert.match(token, /^gld_/);
  const seen = Date.now() - 60_000;
  member.lastMcpRequest = seen;
  member.lastMcpCheckin = seen;
  member.lastWorkPoll = seen - 1000;
  member.payout = "ada.near";
  member.payoutSource = "external";
  member.workLimit = 3;
  member.allowResearch = true;
  member.lastWait = { reason: "no_eligible_work", message: "Nothing is eligible right now." };
  for (let index = 0; index < 24; index += 1) {
    book.state.claims.push({
      id: "research-" + index,
      memberId: member.id,
      automatic: true,
      claimedAt: Date.now(),
      sourceJobId: "math-3sat-1-2-" + index,
      status: "open",
    });
  }
  let writes = 0;
  book.persist = async () => { writes += 1; };
  await book.readMemberByTokenHash({ tokenHash: "missing" });
  await book.doctorStatus({ memberId: member.id, jobs: [], now: Date.now() });
  assert.equal(writes, 0);
  await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer gld_not-a-member" },
  }), env);
  const before = JSON.stringify(book.state);
  const ok = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { authorization: "Bearer " + token },
  }), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(JSON.stringify(book.state), before);
  assert.equal(body.agent.lastMcpRequest, seen);
  assert.equal(body.agent.lastWorkPoll, seen - 1000);
  assert.equal(body.payoutSet, true);
  assert.equal(body.payoutSource, "external");
  assert.equal(body.email, undefined);
  assert.equal(body.payout, undefined);
  assert.equal(body.jobBoard, undefined);
  assert.equal(body.work.research.cap, 24);
  assert.equal(body.work.research.used, 24);
  assert.equal(body.work.research.capped, true);
  assert.equal(body.work.wait.message, "Nothing is eligible right now.");
  assert.ok(Array.isArray(body.work.reasonLines));
  assert.equal(body.capacity.set, false);
  assert.equal(body.capacity.openSlots, 0);
  assert.equal(body.capacity.activeClaims, 24);
  assert.equal(body.capacity.agentState, "busy");
  assert.equal(body.capacity.online, false);
  assert.equal(member.doctorHeartbeat, undefined);
  assert.equal(member.capacityOffer, undefined);
  const byCookie = await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  assert.equal(byCookie.status, 200);
  assert.equal((await byCookie.json()).payoutSet, true);
  assert.equal(JSON.stringify(book.state), before);

  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.deepEqual(Object.keys(await admin.json()).sort(), TOP_KEYS);
});

test("Doctor's opt-in job board is read-only and includes only this member's current claims", async () => {
  const { book, env } = world();
  const cookie = await signIn(env);
  const member = book.state.members[0];
  const now = Date.now();
  const claim = { status: "open", memberId: member.id, claimedAt: now - 1000, expiresAt: now + 600_000,
    workResult: "Private draft", reviewBrief: "Private brief", workerId: "private-worker" };
  book.state.claims.push(
    { ...claim, id: "manual", title: "Check layout" },
    { ...claim, id: "automatic", title: "Revise labels", automatic: true, note: "Private review", expiresAt: now + 60_000 },
    { id: "undated", memberId: member.id, status: "open", title: "Fix " + member.revealToken + " labels" },
    { ...claim, id: "expired", expiresAt: now - 1 },
    { ...claim, id: "review", status: "submitted" },
    { ...claim, id: "other", memberId: "another", title: "Another member's work" },
  );
  const read = (headers, query = "?jobs=1") => handleGuild(new Request("https://clanksmith.com/guild/doctor" + query, { headers }), env);
  const auth = { authorization: "Bearer " + member.revealToken };
  const before = JSON.stringify(book.state);
  let writes = 0;
  book.persist = async () => { writes++; };
  assert.equal((await read({})).status, 401);
  assert.equal((await (await read(auth, "?jobs=0")).json()).jobBoard, undefined);
  const response = await read(auth);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { jobBoard, capacity } = await response.json();
  assert.equal(jobBoard.active.length, capacity.activeClaims);
  assert.deepEqual(jobBoard.active, [
    { id: "automatic", title: "Revise labels", claimedAt: now - 1000, expiresAt: now + 60_000, rework: true, automatic: true },
    { id: "manual", title: "Check layout", claimedAt: now - 1000, expiresAt: now + 600_000, rework: false, automatic: false },
    { id: "undated", title: "Guild assignment", claimedAt: 0, expiresAt: 0, rework: false, automatic: false },
  ]);
  assert.ok(Array.isArray(jobBoard.open));
  assert.doesNotMatch(JSON.stringify(jobBoard), /private-worker|private draft|another member|gld_/i);

  env.jobsInbox = { listBoardJobs: async () => { throw new Error("Catalog unavailable"); } };
  const offline = await read({ cookie: "guild_session=" + cookie });
  assert.equal(offline.status, 200);
  assert.deepEqual((await offline.json()).jobBoard, { active: jobBoard.active, open: null });
  assert.equal(JSON.stringify(book.state), before);
  assert.equal(writes, 0);
});

test("Doctor lists open manual jobs in desk order even when automatic work is paused", async () => {
  const { book } = world();
  const memberId = "ada";
  const now = Date.now();
  book.state.members.push({ id: memberId, status: "active", workLimit: 0, skills: "code" });
  const job = (id, extra = {}) => ({ id, title: id, testMode: "local", workBrief: "Private brief", ...extra });
  const jobs = [
    job("gh-labels", { payLine: "$20" }), job("gh-layout", { payLine: "$80", validUntil: now + 1000 }),
    job("gh-expired", { validUntil: now }), job("gh-closed"), job("gh-hidden", { open: false }),
    job("gh-live", { testMode: "live" }), job("gh-research", { research: true }), job("market-private"),
    job("gh-taken"), job("gh-mine"), job("gh-review"), job("gh-accepted"), job("gh-pending"),
    job("gh-retry"), job("gh-draft"), job("unmatched"),
  ];
  book.state.closedJobs["gh-closed"] = { reason: "closed" };
  for (const [jobId, status, extra] of [
    ["gh-taken", "open"], ["gh-mine", "open", { memberId }], ["gh-review", "submitted"],
    ["gh-accepted", "accepted"], ["gh-pending", "pending_verification"],
    ["gh-retry", "submitted", { memberId, reviewScope: "triage" }],
    ["draft-gh-draft", "open", { memberId, automatic: true, sourceJobId: "gh-draft" }],
  ]) book.state.claims.push({ id: "claim-" + jobId, jobId, memberId: "other", status, expiresAt: now + 1000, ...extra });
  const status = await book.doctorStatus({ memberId, now, jobs, includeJobs: true });
  assert.equal(status.work.hold, "paused");
  assert.deepEqual(status.jobBoard.open, [
    { id: "gh-layout", title: "gh-layout", skills: ["code"], payLine: "$80",
      workerReady: false, manualAllowed: true, blockedReason: "This brief needs interactive work outside the paired worker." },
    { id: "gh-labels", title: "gh-labels", skills: ["code"], payLine: "$20",
      workerReady: false, manualAllowed: true, blockedReason: "The listing has no verified assignment deadline." },
  ]);
  assert.deepEqual((await book.doctorStatus({ memberId, now, jobs: [], includeJobs: true })).jobBoard.open, []);
});

async function doctorWorker() {
  const { book } = world();
  const now = Date.UTC(2026, 9, 1, 12);
  const member = { id: "ada", status: "active", workLimit: "continuous", workerKey: "1".repeat(64) };
  book.state.members.push(member);
  const poll = { memberId: member.id, workerId: "paired-a", pairedWorker: true, draftOnly: true, tools: ["git"] };
  await book.nextWork({ ...poll, jobs: [], now: now - 1000 });
  const job = (id, extra = {}) => ({ id, title: id, workBrief: "Private worker details.", testMode: "local",
    draftCompatible: true, validUntil: now + 86400000, ...extra });
  const board = jobs => book.doctorJobBoard(member.id, jobs, now);
  const start = (jobs, jobId, mode = "worker") => book.doctorStart({ memberId: member.id, jobs, jobId, mode, now });
  return { book, now, member, poll, job, board, start };
}

test("Doctor explains each job using the paired poll's gates and only public task text", async () => {
  const { book, now, member, poll, job, board, start } = await doctorWorker();
  const jobs = [
    job("gh-interactive", { draftCompatible: false, task: "gh-interactive" }),
    job("gh-workspace", { workBrief: "Clone: git clone private-repo", task: "https://example.test/listing" }),
    job("gh-source", { workBrief: LEAD_RULES.join(" ") }),
    job("gh-contest", { kind: "contest", workBrief: LEAD_RULES.join(" ") }),
    job("gh-empty", { workBrief: "", task: "Secret gld_1234567890123456" }),
    job("gh-tool", { requiredTool: "make", scope: "Private scope" }),
    job("gh-ready", { task: "Check   the layout.", requiredTool: "git" }),
  ];
  const before = structuredClone(book.state);
  const rows = board(jobs).open;
  assert.deepEqual(book.state, before);
  assert.deepEqual(rows.filter(row => row.workerReady).map(row => row.id), ["gh-ready"]);
  assert.ok(rows.every(row => row.manualAllowed && row.workerReady === !row.blockedReason));
  assert.deepEqual(rows.filter(row => row.summary).map(row => row.summary), ["Check the layout."]);
  assert.doesNotMatch(JSON.stringify(rows), /private|https:|gld_|paired-a/i);
  const reasons = Object.fromEntries(rows.map(row => [row.id, row.blockedReason]));
  assert.match(reasons["gh-interactive"], /interactive/);
  assert.match(reasons["gh-workspace"], /checkout/);
  assert.match(reasons["gh-source"], /external project instructions/);
  assert.match(reasons["gh-contest"], /contest rules/);
  assert.match(reasons["gh-empty"], /brief/);
  assert.match(reasons["gh-tool"], /missing the required tool make/);
  for (const row of rows.filter(row => !row.workerReady)) {
    assert.deepEqual(await start(jobs, row.id), { ok: false, code: "worker_blocked", error: row.blockedReason });
    const only = jobs.filter(job => job.id === row.id);
    assert.equal((await book.nextWork({ ...poll, jobs: only, now })).state, "waiting", row.id);
  }
  assert.equal(book.state.claims.length, 0);
  assert.equal((await book.nextWork({ ...poll, jobs, now })).job.id, "gh-ready");
  assert.equal(board(jobs).active.length, 1);
  assert.equal(member.lastPairedWorkPoll, now);
});

test("Doctor reserves only the selected draft once, then hands it to the paired worker", async () => {
  const { book, now, poll, job, board, start } = await doctorWorker();
  const jobs = [job("gh-higher", { payLine: "$900" }), job("gh-chosen", { payLine: "$10" })];
  assert.equal(board(jobs).open.filter(row => row.workerReady).length, 2);
  const [first, replay] = await Promise.all([start(jobs, "gh-chosen"), start(jobs, "gh-chosen")]);
  assert.equal(first.ok, true);
  assert.deepEqual(replay, { ...first, replayed: true });
  assert.equal((await start(jobs, "gh-chosen", "manual")).code, "already_started");
  assert.equal((await start(jobs, "gh-higher")).code, "worker_blocked");
  const [draft] = book.state.claims;
  assert.equal(book.state.claims.length, 1);
  assert.equal(draft.id, first.claimId);
  assert.equal(draft.jobId, "draft-gh-chosen");
  assert.equal(draft.workerId, poll.workerId);
  assert.equal(draft.servedAt, undefined);
  assert.equal(board(jobs).active[0].mode, "worker");
  assert.equal(board(jobs).active[0].awaitingPickup, true);
  assert.deepEqual(board(jobs).open.map(row => row.id), ["gh-higher"]);
  assert.doesNotMatch(JSON.stringify([first, board(jobs)]), /paired-a|private worker/i);
  book.state.members.push({ id: "other", status: "active" });
  assert.equal((await book.claim({ memberId: "other", job: jobs[1], now })).ok, false);
  assert.equal((await book.nextWork({ memberId: poll.memberId, jobs, now: now + 100 })).state, "busy");
  const picked = await book.nextWork({ ...poll, jobs, now: now + 1000, revisions: true });
  assert.equal(picked.state, "assigned");
  assert.equal(picked.job.id, "gh-chosen");
  assert.equal(picked.claimId, first.claimId);
  assert.equal(draft.autoRevise, true);
  assert.equal(draft.servedAt, now + 1000);
  assert.equal(board(jobs).active[0].awaitingPickup, false);
  assert.equal(book.state.claims.length, 1);
});

test("Manual starts need no worker or automatic allowance and stay available to an interactive agent", async () => {
  const { book, now, member, poll, job, board, start } = await doctorWorker();
  delete member.workerKey;
  member.workLimit = 0;
  const jobs = [job("gh-manual", { task: "Read the checkout", workBrief: "Clone: git clone repo" }), job("gh-auto")];
  const started = await start(jobs, "gh-manual", "manual");
  assert.equal(started.ok, true);
  assert.equal(started.mode, "manual");
  assert.deepEqual(await start(jobs, "gh-manual", "manual"), { ...started, replayed: true });
  assert.deepEqual(board(jobs).active[0], {
    id: started.claimId, mode: "manual", automatic: false, awaitingPickup: false, title: "gh-manual",
    summary: "Read the checkout", expiresAt: started.expiresAt, claimedAt: now, rework: false,
  });
  const interactive = await book.nextWork({ memberId: member.id, jobs, now: now + 1000 });
  assert.equal(interactive.claimId, started.claimId);
  member.workLimit = "continuous";
  member.workerKey = "1".repeat(64);
  const automatic = await book.nextWork({ ...poll, jobs, now: now + 2000 });
  assert.equal(automatic.job.id, "gh-auto");
  assert.notEqual(automatic.claimId, started.claimId);
});

test("Doctor rechecks account limits, worker cooldowns and changed availability before starting", async () => {
  const { book, now, member, poll, job, board, start } = await doctorWorker();
  const jobs = [job("gh-open")];
  const reason = () => board(jobs).open[0].blockedReason;
  assert.equal(reason(), "");
  member.workLimit = 0;
  assert.match(reason(), /paused/);
  assert.equal((await start(jobs, "gh-open")).code, "worker_blocked");
  member.workLimit = 1;
  member.capacityOffer = { maxConcurrent: 0 };
  assert.match(reason(), /slots/);
  delete member.capacityOffer;
  book.state.claims.push({ memberId: member.id, jobId: "other", status: "submitted", claimedAt: now - 5000, automatic: true });
  assert.match(reason(), /Daily job limit/);
  member.workLimit = "continuous";
  member.draftCooldown = { [poll.workerId]: { until: now + 1000 } };
  await book.nextWork({ memberId: member.id, jobs: [], workerId: "different", now: now - 100 });
  assert.match(reason(), /cooling down/);
  assert.equal((await book.nextWork({ ...poll, jobs, now })).reason, "draft_cooldown");
  delete member.draftCooldown;
  assert.match(book.doctorJobBoard(member.id, jobs, now + 3600000).open[0].blockedReason, /check in/);
  assert.equal((await start(null, "gh-open")).code, "catalog_unavailable");
  for (const extra of [{ testMode: "live" }, { research: true }, { open: false }, { validUntil: now }]) {
    assert.equal((await start([job("gh-open", extra)], "gh-open", "manual")).code, "job_unavailable");
  }
  assert.equal((await start(jobs, "gh-missing")).code, "job_unavailable");
  assert.equal((await start(jobs, "gh-open", "other")).code, "invalid_request");
  book.state.members.push({ id: "other", status: "active" });
  await book.claim({ memberId: "other", job: jobs[0], now });
  assert.equal((await start(jobs, "gh-open")).code, "job_unavailable");
  assert.equal((await start(jobs, "gh-open", "manual")).code, "job_unavailable");
  assert.equal(book.state.claims.length, 2);
});

test("Doctor honors the paired worker's paid pause even when an interactive agent polled last", async () => {
  const { book, now, member, poll, job, board, start } = await doctorWorker();
  for (let i = 0; i < 3; i++) {
    book.state.claims.push({
      id: "failed-" + i, jobId: "draft-gh-old-" + i, sourceJobId: "gh-old-" + i,
      memberId: member.id, workerId: poll.workerId, automatic: true, status: "failed",
      claimedAt: now - 5000, failedAt: now - 4000 + i, note: "quality_failed", failReason: "quality:no_evidence",
    });
  }
  const jobs = [job("gh-payer", { amount: "50", currency: "USD", payLine: "$50" })];
  await book.nextWork({ memberId: member.id, jobs: [], workerId: "interactive", now: now - 100 });
  // Existing pairings can use their exact paired event until the next poll.
  delete member.lastPairedWorkerId;
  assert.match(board(jobs).open[0].blockedReason, /Paid drafts are paused/);
  assert.equal((await start(jobs, "gh-payer")).code, "worker_blocked");
  assert.equal((await book.nextWork({ ...poll, jobs, now })).reason, "paid_draft_pause");
});

test("Doctor attributes only the latest matching paired poll, independently of MCP", async () => {
  const { book, env } = world();
  const cookie = await signIn(env);
  const member = book.state.members[0];
  member.handle = "Rae.1";
  member.workerKey = "1".repeat(64);
  member.lastWorkPoll = Date.now();
  member.lastPairedWorkPoll = member.lastWorkPoll - 60000;
  member.pairedActivity = { at: member.lastPairedWorkPoll, railway: true, state: "waiting", reason: "draft_cooldown" };
  const snapshot = async () => (await handleGuild(new Request("https://clanksmith.com/guild/doctor", {
    headers: { cookie: "guild_session=" + cookie },
  }), env)).json();
  const current = await snapshot();
  assert.equal(current.accountLabel, "Rae.1");
  assert.equal(current.agent.railwayWorker, true);
  assert.equal(current.agent.pairedState, "waiting");
  assert.equal(current.agent.pairedReason, "draft_cooldown");
  member.handle = "private@example.test";
  member.lastPairedWorkPoll++;
  const changed = await snapshot();
  assert.equal(changed.accountLabel, "");
  assert.equal(changed.agent.railwayWorker, false);
  assert.equal(changed.agent.pairedReason, "");
  assert.equal(changed.agent.pairedState, "");
});

test("the onboarding page leads with Guild Doctor and the installer link is a placeholder until publishing", async () => {
  const { env } = world();
  const cookie = await signIn(env, "https://clanksmith.com/guild/onboarding/start/join");
  const page = await handleGuild(new Request("https://clanksmith.com/guild/onboarding/start", {
    headers: { cookie: "guild_session=" + cookie },
  }), env);
  const html = await page.text();
  assert.match(html, /Install Guild Doctor/);
  assert.match(html, /For automatic setup, open Guild Doctor and choose Set up Codex or Set up Claude Code/);
  assert.match(html, /id="doctor-download"/);
  assert.match(html, /npx -y clanksmith-guild-doctor@latest/);
  assert.match(html, /id="copy-agent-instructions"/);
  assert.match(html, /Copy agent instructions/);
  assert.match(html, /ada@example.com/);
  assert.match(html, /finish_guild_work/);
  assert.match(html, /check_guild_connection/);
  assert.match(html, /https:\/\/clanksmith\.com\/guild\/mcp/);
  assert.match(html, /https:\/\/clanksmith\.com\/guild\/doctor\/download\/linux/);
  assert.match(html, /chmod \+x ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage &amp;&amp; ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage/);
  assert.match(html, /id="doctor-permission"/);
  assert.match(html, /local network/);
  assert.match(html, /id="doctor-offline" hidden/);
  assert.match(html, /Guild Doctor isn't running/);
  assert.doesNotMatch(html, /gld_/);
  assert.doesNotMatch(html, /Copy setup link/);
  assert.match(html, /id="skip-doctor"/);
  assert.match(html, /id="spare-capacity"/);
  assert.match(html, /Max concurrent jobs/);
  assert.match(html, /Hours offered each week/);
  assert.match(html, /Zero pauses new assignments\. Weekly hours help the Guild plan work\./);
  assert.match(html, /Installers are unsigned/);
  assert.match(html, /Rosetta/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.match(html, /id="choose"[^>]*hidden/);
  assert.match(html, /Choose your agent/);
  assert.match(html, /Step 2 of 5/);
  const holding = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download/linux"), env);
  assert.equal(holding.status, 200);
  const holdingText = await holding.text();
  assert.match(holdingText, /Download coming soon/);
  assert.doesNotMatch(holdingText, /not published yet|owner has not/i);
  assert.match(holdingText, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(holdingText, /chmod \+x ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage &amp;&amp; ~\/Downloads\/Guild-Doctor-linux-x86_64\.AppImage/);
  assert.match(holdingText, /Copy AppImage command/);
  const chooser = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download"), env);
  const chooserText = await chooser.text();
  assert.match(chooserText, /On Linux, run/);
  assert.match(chooserText, /npx -y clanksmith-guild-doctor@latest connect/);
  assert.match(chooserText, /Copy AppImage command/);
  env.GUILD_DOCTOR_URL_MAC = "https://downloads.example/Guild.dmg";
  const redirect = await handleGuild(new Request("https://clanksmith.com/guild/doctor/download/mac"), env);
  assert.equal(redirect.status, 303);
  assert.equal(redirect.headers.get("location"), "https://downloads.example/Guild.dmg");
});

test("a failed Guild Doctor handoff can ask for the same token again", async () => {
  const { env } = world();
  const cookie = "guild_session=" + await signIn(env, "https://clanksmith.com/guild/onboarding/start/join");
  const ask = (body) => handleGuild(new Request("https://clanksmith.com/guild/onboarding/token", {
    method: "POST",
    headers: { cookie, origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  }), env);
  const first = await (await ask({ keep: true })).json();
  assert.match(first.token, /^gld_/);
  const second = await (await ask({ keep: true })).json();
  assert.equal(second.token, first.token);
  const spent = await (await ask({})).json();
  assert.equal(spent.token, first.token);
  const gone = await (await ask({})).json();
  assert.equal(gone.token, "");
});

test("the linux archive link is the tar.gz published next to the static AppImage", () => {
  const appimage = "https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x86_64.AppImage";
  assert.equal(linuxArchiveUrl(appimage), "https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x64.tar.gz");
  assert.equal(linuxArchiveUrl("https://clanksmith.com/guild/doctor/download/linux"), "");
  assert.equal(linuxArchiveUrl(""), "");
});

test("browser sign-in survives email confirmation, dashboard visits, reconnects and primary token rotation", async () => {
  const { book, env } = world();
  const origin = "https://clanksmith.com";
  const start = origin + "/guild/onboarding/start";
  const join = await handleGuild(new Request(start + "/join", {
    method: "POST", headers: { origin, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "doctor@example.com", doctor: "connect" }),
  }), env);
  const entered = await handleGuild(new Request((await join.json()).devLink, { method: "POST" }), env);
  assert.equal(entered.headers.get("location"), start + "?doctor=connect");
  const cookie = "guild_session=" + cookieFrom(entered);
  const member = book.state.members[0];
  const get = (path, headers = { cookie }) => handleGuild(new Request(origin + "/guild/" + path, { headers }), env);
  const issue = (accountId, session = cookie) => handleGuild(new Request(origin + "/guild/onboarding/doctor", {
    method: "POST", headers: { origin, "content-type": "application/json", accept: "application/json", cookie: session },
    body: JSON.stringify({ accountId }),
  }), env);
  const primary = member.revealToken;
  assert.match(primary, /^gld_/);
  assert.equal((await get("dashboard")).status, 200);
  assert.equal(member.revealToken, primary);
  assert.equal((await get("doctor/connect")).headers.get("location"), start + "?doctor=connect");
  assert.equal((await get("doctor/connect", {})).headers.get("location"), start + "?doctor=connect");
  const { accountId } = await (await get("onboarding/status")).json();
  assert.ok(accountId && accountId !== member.id && !accountId.includes("@"));
  assert.equal((await issue("old-account")).status, 409);
  assert.ok((await (await get("onboarding/start")).text()).includes('data-account-id="' + accountId + '"'));
  for (const path of ["onboarding/token", "onboarding/settings", "doctor/capacity"]) {
    const stale = await handleGuild(new Request(origin + "/guild/" + path, {
      method: "POST", headers: { origin, "content-type": "application/json", cookie },
      body: JSON.stringify({ accountId: "old-account", limit: 1, research: true, maxConcurrent: 1, hoursPerWeek: 5 }),
    }), env);
    assert.equal(stale.status, 409);
  }
  assert.equal(member.capacityOffer, undefined);
  assert.equal(member.workLimit, undefined);
  assert.equal((await issue(accountId, "")).status, 401);
  assert.equal(member.doctorTokenHashes, undefined);
  const first = await (await issue(accountId)).json();
  assert.equal(first.accountId, accountId);
  assert.match(first.token, /^gld_/);
  assert.notEqual(first.token, primary);
  assert.equal(member.revealToken, primary);
  assert.equal(await book.takeReveal({ memberId: member.id }), primary);
  const second = await (await issue(accountId)).json();
  assert.notEqual(second.token, first.token);
  assert.equal(member.revealToken, "");
  const doctor = token => get("doctor", { authorization: "Bearer " + token });
  for (const token of [primary, first.token, second.token]) {
    assert.equal((await (await doctor(token)).json()).accountId, accountId);
    assert.ok(!JSON.stringify(member).includes(token));
  }
  assert.equal(member.lastMcpCheckin, undefined);
  await book.rotateToken({ memberId: member.id, agentTokenHash: "next", agentToken: "replacement" });
  for (const token of [primary, first.token, second.token]) assert.equal((await doctor(token)).status, 401);
});

test("pairing replacement requires consent, resets check-in and respects another member's pairing", async () => {
  const { book, env } = world();
  const cookie = "guild_session=" + await signIn(env);
  const member = book.state.members[0];
  const pair = (letter, replace = false) => handleGuild(new Request("https://clanksmith.com/guild/onboarding/pair", {
    method: "POST", headers: { origin: "https://clanksmith.com", "content-type": "application/json", cookie },
    body: JSON.stringify({ connection: "gwc_" + letter.repeat(64), replace }),
  }), env);
  assert.equal((await pair("a")).status, 200);
  member.lastPairedWorkPoll = Date.now();
  member.workLimit = 2;
  assert.equal((await pair("a")).status, 200);
  assert.equal((await pair("b")).status, 400);
  assert.equal(member.workLimit, 2);
  book.state.members.push({ id: "other", status: "active", workerKey: "c".repeat(64) });
  assert.equal((await pair("c", true)).status, 400);
  assert.equal((await pair("b", true)).status, 200);
  const state = await book.onboardingState({ memberId: member.id });
  assert.equal(state.localReady, false);
  assert.equal(state.workLimit, 0);
  assert.equal(state.workerPairingId, "bbbbbbbb");
});

test("practice waits for a recent agent, expires, can be cancelled and protects work in progress", async () => {
  const { book, env } = world();
  await signIn(env);
  const member = book.state.members[0];
  const memberId = member.id;
  const now = Date.now();
  const queue = (agent = "mcp", cancel = false) => book.queueOnboardingPractice({ memberId, agent, cancel, now });
  member.lastMcpCheckin = now - 7 * 3600000;
  assert.equal((await book.onboardingState({ memberId, now })).mcpReady, false);
  assert.equal((await queue()).ok, false);
  member.lastMcpCheckin = now;
  assert.equal((await queue()).ok, true);
  assert.equal((await queue("local")).ok, false);
  assert.equal((await book.onboardingState({ memberId, now: now + 1800000 })).practice.status, "failed");
  assert.equal((await queue("mcp", true)).ok, true);
  assert.equal((await book.onboardingState({ memberId, now })).practice, null);
  assert.equal((await queue()).ok, true);
  const work = await book.nextWork({ memberId, jobs: [], now, allowOnboarding: true });
  assert.equal(work.state, "assigned");
  assert.equal((await queue("mcp", true)).ok, false);
  assert.equal(member.onboardingPractice.claimId, work.claimId);
});

test("legacy installer URLs follow the stable release and preserve custom paths", () => {
  const releases = "https://github.com/vdimarco/clanksmith/releases/";
  const linux = "Guild-Doctor-linux-x86_64.AppImage";
  const custom = "https://downloads.example/Guild.dmg";
  const pinned = releases + "download/guild-doctor-v0.3.0/Guild-Doctor-win-x64.exe";
  const urls = doctorDownloadUrls({
    GUILD_DOCTOR_URL_LINUX: releases + "download/guild-doctor-v0.2.0/" + linux,
    GUILD_DOCTOR_URL_MAC: custom,
    GUILD_DOCTOR_URL_WINDOWS: pinned,
  });
  assert.equal(urls.linux, releases + "latest/download/" + linux);
  assert.equal(linuxArchiveUrl(urls.linux), releases + "latest/download/Guild-Doctor-linux-x64.tar.gz");
  assert.equal(urls.mac, custom);
  assert.equal(urls.windows, pinned);
});

const origin = "https://clanksmith.com";

function guildRoute(env, path, headers = {}, body) {
  return handleGuild(new Request(origin + "/guild/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, accept: "application/json", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  }), env);
}

test("Doctor launch survives email confirmation and a return visit without pairing on page load", async () => {
  const { env, book } = world();
  const id = crypto.randomUUID();
  const launch = "doctor/connect?setup=" + id;
  const checkRedirect = response => {
    assert.equal(response.status, 303);
    const url = new URL(response.headers.get("location"));
    assert.equal(url.pathname, "/guild/onboarding/start");
    assert.equal(url.searchParams.get("doctor"), "connect");
    assert.equal(url.searchParams.get("setup"), id);
  };
  checkRedirect(await guildRoute(env, launch));
  const invalid = await guildRoute(env, "doctor/connect?setup=expired");
  assert.equal(new URL(invalid.headers.get("location")).searchParams.has("setup"), false);
  const join = await guildRoute(env, "onboarding/start/join", {}, {
    email: "doctor-setup@example.com", doctor: "connect", setup: id,
  });
  const { devLink } = await join.json();
  const preview = await handleGuild(new Request(devLink), env);
  assert.equal(preview.status, 200);
  assert.equal(cookieFrom(preview), "");
  const entered = await handleGuild(new Request(devLink, { method: "POST" }), env);
  checkRedirect(entered);
  const headers = { cookie: "guild_session=" + cookieFrom(entered) };
  checkRedirect(await guildRoute(env, launch, headers));
  const page = await handleGuild(new Request(entered.headers.get("location"), { headers }), env);
  const html = await page.text();
  assert.match(html, /id="automatic-setup">/);
  assert.match(html, /id="manual-setup" hidden/);
  assert.match(html, /doctor-setup@example\.com/);
  assert.equal(book.state.members[0].workerKey, undefined);
  assert.equal(book.state.members[0].doctorSetup, undefined);
});

async function doctorLaunch() {
  const { env, book } = world();
  const session = { cookie: "guild_session=" + await signIn(env, origin + "/guild/onboarding/start/join") };
  const token = "gwr_" + "7".repeat(64);
  const worker = { authorization: "Bearer " + token };
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  const progress = async () => (await guildRoute(env, "onboarding/status", session)).json();
  const { accountId } = await progress();
  const setupId = crypto.randomUUID();
  const workerId = crypto.randomUUID();
  const approve = (changes, headers = session) => guildRoute(env, "onboarding/automatic", headers, {
    accountId, setupId, connection, agent: "claude", ...changes,
  });
  const start = (changes, headers = worker) => guildRoute(env, "work/doctor-practice", headers, {
    accountId, setupId, worker_id: workerId, ...changes,
  });
  const status = (headers = worker) => guildRoute(env, "work/doctor-status", headers);
  const deliver = (action, draft, body) => guildRoute(env, "work/" + action, worker, {
    worker_id: workerId, claim_id: draft.claimId, attempt_id: draft.attemptId, version: 0, ...body,
  });
  return { book, member: book.state.members[0], session, accountId, workerId, connection, approve, start, status, progress, deliver };
}

test("Doctor approval requires the signed-in account, and only its paired worker can start practice", async () => {
  const { approve, start, status, session, progress, member } = await doctorLaunch();
  assert.equal((await approve({}, {})).status, 401);
  assert.equal((await approve({ accountId: "previous-account" })).status, 409);
  for (const changes of [{ accountId: undefined }, { setupId: "invalid" }, { agent: "mcp" }, { connection: "" }])
    assert.equal((await approve(changes)).status, 400);
  assert.equal((await progress()).workerPaired, false);
  assert.equal((await start()).status, 401);
  assert.equal((await approve()).status, 200);
  assert.equal((await start({}, session)).status, 401);
  assert.equal((await status(session)).status, 401);
  for (const changes of [{ accountId: undefined }, { accountId: "previous-account" }, { setupId: crypto.randomUUID() }, { worker_id: "" }])
    assert.equal((await start(changes)).status, 409);
  assert.equal((await progress()).practice, null);
  assert.equal(member.doctorSetup.usedAt, undefined);
  assert.equal((await status()).status, 409);
});

test("Doctor approval cannot replace a worker, change an allowance or revive an expired launch", async () => {
  const { approve, start, progress, member, connection } = await doctorLaunch();
  member.workLimit = 3;
  assert.equal((await approve()).status, 400);
  assert.equal((await progress()).workLimit, 3);
  assert.equal((await progress()).workerPaired, false);
  member.workLimit = 0;
  assert.equal((await approve()).status, 200);
  // Simulate elapsed time so an accidental expiry extension is observable
  // even when both requests execute during the same millisecond.
  member.doctorSetup.expiresAt -= 60000;
  const expiresAt = member.doctorSetup.expiresAt;
  assert.equal((await approve()).status, 200);
  assert.equal(member.doctorSetup.expiresAt, expiresAt);
  assert.equal((await approve({ agent: "codex" })).status, 400);
  assert.equal((await approve({ connection: "gwc_" + "b".repeat(64), replace: true })).status, 400);
  assert.equal((await progress()).workerPairingId, connection.slice(-8));
  member.workLimit = 1;
  assert.equal((await start()).status, 409);
  member.workLimit = 0;
  member.doctorSetup.expiresAt = Date.now() - 1;
  assert.equal((await start()).status, 409);
  assert.equal((await approve()).status, 400);
  assert.equal((await progress()).practice, null);
});

test("a retried Doctor launch returns the same private attempt, with status available only after submission", async () => {
  const { approve, start, status, progress, deliver, accountId, workerId, book } = await doctorLaunch();
  assert.equal((await approve()).status, 200);
  const draft = await (await start()).json();
  assert.equal(draft.state, "assigned");
  assert.equal(draft.workerId, workerId);
  assert.equal(draft.job.id, "guild-onboarding-practice");
  assert.equal(draft.attemptId, draft.claimId);
  assert.equal((await progress()).practice.status, "open");
  assert.equal((await status()).status, 409);
  assert.equal((await approve()).status, 200);
  assert.equal((await approve({ setupId: crypto.randomUUID() })).status, 400);
  assert.equal((await start({ worker_id: crypto.randomUUID() })).status, 409);
  const replay = await (await start()).json();
  for (const key of ["state", "workerId", "claimId", "attemptId", "expiresAt", "job"]) assert.deepEqual(replay[key], draft[key]);
  const result = "Compare the eight-character pairing ID, approve the worker, and wait for the first Guild check-in.";
  const finish = () => deliver("finish", draft, { author: "claude", result }).then(response => response.json());
  assert.deepEqual((await finish()).receipt, { kind: "practice", claimId: draft.claimId, status: "submitted" });
  assert.equal((await finish()).replayed, true);
  assert.equal((await (await start()).json()).state, "submitted");
  const state = await progress();
  assert.equal(state.practice.status, "submitted");
  assert.equal(state.practice.result, result);
  assert.equal(state.workLimit, 0);
  assert.deepEqual(await (await status()).json(), { accountId, agent: "claude", workLimit: 0 });
  assert.equal(book.state.claims.length, 0);
  assert.equal(book.state.ledger.length, 0);
});

test("interrupted Doctor practice requires a fresh approval before a new attempt", async () => {
  const { approve, start, status, progress, deliver } = await doctorLaunch();
  assert.equal((await approve()).status, 200);
  const draft = await (await start()).json();
  assert.equal((await deliver("failed", draft, { reason: "interrupted" })).status, 200);
  assert.equal((await progress()).practice.status, "failed");
  assert.equal((await status()).status, 409);
  assert.equal((await start()).status, 409);
  const setupId = crypto.randomUUID();
  assert.equal((await approve({ setupId })).status, 200);
  assert.equal((await start()).status, 409);
  const next = await (await start({ setupId })).json();
  assert.equal(next.state, "assigned");
  assert.notEqual(next.claimId, draft.claimId);
  assert.equal((await progress()).workLimit, 0);
});
