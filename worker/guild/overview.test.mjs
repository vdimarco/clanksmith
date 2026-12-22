import assert from "node:assert/strict";
import test from "node:test";
import { eligibilityReason, GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { RESEARCH_CAP_REVIEW_HOLD_MS } from "./research-cap.mjs";
import { handleGuild } from "../guild.mjs";
import { renderAdmin } from "./pages.mjs";
import { RESEARCH_CAP, buildGuildOverview } from "./overview.mjs";
import { renderMarkdown } from "./markdown.mjs";
import { performGuildTool } from "./tools.mjs";

const NOW = Date.parse("2026-12-10T18:00:00Z");
const TOKEN = "review-secret";

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

test("the overview names a stuck hold, the busy worker, money, and lead jobs", () => {
  assert.equal(RESEARCH_CAP, RESEARCH_DAILY_CAP);
  const claimedAt = NOW - (8 * 60 * 60 * 1000);
  const overview = buildGuildOverview({
    now: NOW,
    members: [{
      id: "m1",
      handle: "ada",
      status: "active",
      workLimit: 0,
      lastWorkPoll: NOW - 60 * 60 * 1000,
      lastWait: { reason: "all_claimed", message: "Every eligible job is already taken or already submitted." },
    }],
    claims: [
      {
        id: "c-held",
        status: "open",
        automatic: true,
        workerId: "hourly",
        memberId: "m1",
        handle: "ada",
        title: "Paraloom draft",
        jobId: "draft-lead-paraloom",
        sourceJobId: "lead-paraloom",
        claimedAt,
        expiresAt: NOW + 60 * 60 * 1000,
        workResult: "",
      },
      {
        id: "c-sub",
        status: "submitted",
        memberId: "m1",
        handle: "ada",
        title: "Reviewed note",
        submittedAt: NOW - 1000,
        grade: { score: 81, source: "heuristic" },
      },
      {
        id: "c-ok",
        status: "accepted",
        memberId: "m1",
        handle: "ada",
        title: "Accepted note",
        submittedAt: NOW - 5000,
        grade: { score: 90, source: "model" },
      },
      {
        id: "c-research",
        status: "open",
        automatic: true,
        memberId: "m1",
        sourceJobId: "math-3sat-6-18-1",
        claimedAt: NOW - 1000,
        title: "Research",
      },
    ],
    ledger: [
      { status: "owed", memberAmount: "1.6", currency: "ETH" },
      { status: "owed", memberAmount: "0.4", currency: "ETH" },
      { status: "paid", memberAmount: "2", currency: "ETH" },
    ],
    jobs: [
      { id: "lead-paraloom", title: "Paraloom", workBrief: "yes", validUntil: NOW + 1000, createdAt: NOW - 1000 },
      { id: "lead-closed", title: "Closed lead", workBrief: "yes", validUntil: NOW + 1000, createdAt: NOW },
      { id: "gh-1", title: "Expensify", workBrief: "yes", validUntil: NOW + 1000 },
      { id: "math-3sat-6-18-1", title: "Research", workBrief: "yes", validUntil: NOW + 1000, research: true },
    ],
    closedIds: ["lead-closed"],
  });
  assert.equal(overview.inProgress[0].title, "Paraloom draft");
  assert.equal(overview.inProgress[0].worker, "hourly");
  assert.equal(overview.inProgress[0].handle, "ada");
  assert.equal(overview.inProgress[0].heldLabel, "8h");
  assert.equal(overview.inProgress[0].stale, true);
  assert.equal(overview.inProgress[0].busy, true);
  assert.match(overview.inProgress[0].claimedLabel, / ET$/);
  assert.equal(overview.counts.board, 2);
  assert.equal(overview.counts.leads, 1);
  assert.equal(overview.counts.other, 1);
  assert.equal(overview.counts.submitted, 1);
  assert.equal(overview.counts.graded, 1);
  assert.equal(overview.action.regrade, 1);
  assert.equal(overview.people[0].paused, true);
  assert.equal(overview.people[0].researchToday, 1);
  assert.equal(overview.people[0].researchCap, RESEARCH_DAILY_CAP);
  assert.deepEqual(overview.people[0].researchCounted, [{
    id: "c-research",
    jobId: "math-3sat-6-18-1",
    status: "open",
    claimedAt: NOW - 1000,
  }]);
  assert.equal(overview.people[0].researchFreesAt, Date.parse("2026-12-11T00:00:00.000Z"));
  assert.match(overview.people[0].waiting, /taken/);
  assert.equal(overview.recent[0].score, 81);
  assert.equal(overview.recent[0].source, "heuristic");
  assert.deepEqual(overview.money.owed, [{ currency: "ETH", amount: "2" }]);
  assert.deepEqual(overview.money.paid, [{ currency: "ETH", amount: "2" }]);
  assert.equal(overview.recentLeads[0].id, "lead-closed");

  const shared = {
    state: {
      settings: { memberBps: 8000 },
      members: [{ id: "m1", handle: "ada", email: "ada@example.com", status: "active", createdAt: "2026-12-10T17:30:00.000Z" }],
      claims: [],
      ledger: [],
      commissions: [],
      closedJobs: [],
      overview,
    },
    notice: "",
    now: NOW,
  };
  const claims = renderAdmin({ ...shared, view: "progress", page: "claims" });
  assert.match(claims, /In progress/);
  assert.match(claims, /Paraloom draft/);
  assert.match(claims, /worker hourly/);
  assert.match(claims, /Stuck/);
  assert.match(claims, /Busy for other workers/);
  assert.match(claims, /next_guild_work/);
  assert.match(claims, /id="queue"/);
  assert.match(claims, /Open the review queue/);
  const ledger = renderAdmin({ ...shared, page: "ledger" });
  assert.match(ledger, /Unpaid member shares · 2 ETH/);
  assert.match(ledger, /Sponsor receipts and forecasts are separate/);
  assert.doesNotMatch(ledger, /\bOwed\b/i);
  const members = renderAdmin({ ...shared, page: "members" });
  assert.match(members, /Research 1 of 24/);
  assert.match(members, /frees 2026-12-11 00:00 UTC/);
  assert.match(members, /Paused/);
  assert.match(members, /New/);
  const leads = renderAdmin({ ...shared, page: "leads" });
  assert.match(leads, /Imported leads: 1/);
  const home = renderAdmin({ ...shared, page: "overview" });
  assert.match(home, /href="\/guild\/admin\/members"/);
  assert.match(home, /New in 24 hours/);
  const html = claims + ledger + members + leads + home;
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("GET /guild/admin includes the held claim that blocks other workers", async () => {
  const book = new GuildBook();
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  book.state.members.push({
    id: "m1",
    email: "ada@example.com",
    handle: "ada",
    status: "active",
    skills: "code",
    workLimit: "continuous",
    lastWorkPoll: NOW - 30 * 60 * 1000,
    allowResearch: true,
  });
  book.state.claims.push({
    id: "c-held",
    status: "open",
    automatic: true,
    workerId: "hourly",
    memberId: "m1",
    handle: "ada",
    title: "Held by the hourly worker",
    jobId: "draft-lead-demo",
    sourceJobId: "lead-demo",
    claimedAt: Date.now() - (8 * 60 * 60 * 1000),
    expiresAt: Date.now() + 60 * 60 * 1000,
    workResult: "",
  });
  const home = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const homeHtml = await home.text();
  assert.equal(home.status, 200);
  assert.match(homeHtml, /href="\/guild\/admin\/members"/);
  assert.match(homeHtml, /Open the review queue/);
  assert.doesNotMatch(homeHtml, /Held by the hourly worker/);
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /Held by the hourly worker/);
  assert.match(html, /Stuck/);
  assert.match(html, /Busy for other workers/);
  assert.match(html, /Open the review queue/);
  assert.equal(html.includes(TOKEN), false);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  const legacy = await handleGuild(new Request("https://clanksmith.com/guild/admin?view=progress", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.equal(legacy.status, 303);
  assert.match(legacy.headers.get("location"), /\/guild\/admin\/claims\?view=progress$/);
  const filtered = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims?view=progress", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.match(await filtered.text(), /Filtered claims/);
  const json = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json" },
  }), env);
  const body = await json.json();
  assert.equal(body.overview.inProgress[0].worker, "hourly");
  assert.equal(body.overview.inProgress[0].busy, true);
  assert.equal(body.overview.inProgress[0].stale, true);
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
});

test("a claim review shows the write-up, grade, split, and next submission", async () => {
  const unsafe = renderMarkdown("# Title\n\n<script>alert(1)</script>\n\nSee https://github.com/acme/wallet/pull/4");
  assert.match(unsafe, /<h2>Title<\/h2>/);
  assert.match(unsafe, /&lt;script&gt;/);
  assert.doesNotMatch(unsafe, /<script>/);
  assert.match(unsafe, /href="https:\/\/github.com\/acme\/wallet\/pull\/4"/);

  const book = new GuildBook();
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  book.state.members.push({ id: "m1", email: "ada@example.com", handle: "ada", status: "active", skills: "code" });
  book.state.settings = { memberBps: 8000 };
  const writeup = "# Finding\n\nNo issue found after reviewing worker/guild/grade.mjs at commit abc1234.\n\nI ran npm test. 4 passed. Expected the gate to hold. Actual: it held.\n\nSee https://github.com/acme/wallet/pull/4";
  book.state.claims.push({
    id: "c-now",
    status: "submitted",
    memberId: "m1",
    handle: "ada",
    title: "Paraloom write-up",
    jobId: "draft-lead-paraloom",
    sourceJobId: "lead-paraloom",
    amount: "2",
    currency: "ETH",
    payLine: "2 ETH",
    claimedAt: Date.now() - 3600000,
    submittedAt: Date.now() - 600000,
    workerId: "hourly",
    workResult: writeup,
    reviewBrief: "Test on a local fork only. Submit with finish_guild_work.",
    grade: { score: 81, source: "model", rationale: "The note names a file, a commit, and test output.", flags: ["no repro"], model: "@cf/openai/gpt-oss-120b" },
    gradeHistory: [{ score: 40, source: "heuristic", rationale: "Thin notes.", at: Date.now() - 500000 }],
    versions: [{ result: "First draft was shorter.", feedback: "Add the command output.", source: "Guild owner" }],
  });
  book.state.claims.push({
    id: "c-next",
    status: "submitted",
    memberId: "m1",
    handle: "ada",
    title: "Next submission",
    submittedAt: Date.now(),
    grade: { score: 10, source: "heuristic", rationale: "Short." },
    workResult: "Reviewed worker/guild/book.mjs at commit abc1234. npm test. 1 passed. Expected x. Actual y.",
  });
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/claim?id=c-now"), env);
  const deniedHtml = await denied.text();
  assert.equal(denied.status, 200);
  assert.match(deniedHtml, /Review token/);
  assert.doesNotMatch(deniedHtml, /Paraloom write-up/);
  const missing = await handleGuild(new Request("https://clanksmith.com/guild/admin/claim?id=missing", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.equal(missing.status, 404);
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/claim?id=c-now", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /Paraloom write-up/);
  assert.match(html, /local fork only/);
  assert.match(html, /Score 81 of 100/);
  assert.match(html, /The note names a file/);
  assert.match(html, /@cf\/openai\/gpt-oss-120b/);
  assert.match(html, /40 heuristic to 81 model/);
  assert.match(html, /Current quality gate: pass/);
  assert.match(html, /Add the command output/);
  assert.match(html, /github.com\/acme\/wallet\/pull\/4/);
  assert.match(html, /member share would be 1\.6/);
  assert.match(html, /guild share 0\.4/);
  assert.match(html, /0 accepted/);
  assert.match(html, /href="\/guild\/admin\/claim\?id=c-next"/);
  assert.match(html, /name="decision" value="reject"/);
  assert.match(html, /Return for rework/);
  assert.match(html, /Regrade/);
  assert.equal(html.includes(TOKEN), false);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  const rejected = await handleGuild(new Request("https://clanksmith.com/guild/admin/review", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      claim_id: "c-now",
      decision: "reject",
      note: "Add the fork command.",
      next: "/guild/admin/claim?id=c-next",
    }).toString(),
  }), env);
  assert.equal(rejected.status, 303);
  assert.match(rejected.headers.get("location"), /\/guild\/admin\/claim\?id=c-next/);
  assert.match(rejected.headers.get("location"), /notice=rejected/);
  assert.equal(book.state.claims.find((row) => row.id === "c-now").note, "Add the fork command.");
  assert.equal(book.state.claims.find((row) => row.id === "c-now").status, "rejected");
  const saved = await book.saveGrade({
    claimId: "c-next",
    grade: { score: 77, rationale: "Workers AI graded the resubmission.", flags: [], source: "model", model: "@cf/openai/gpt-oss-120b" },
    keepHistory: true,
    now: Date.now(),
  });
  assert.equal(saved.grade.model, "@cf/openai/gpt-oss-120b");
  assert.equal(saved.previous.source, "heuristic");
});

const BASE_GATES = new Set(["no_work_brief", "unresolved", "live", "closed", "research_opt_out", "expired"]);

function legacyEligible(job, { liveIds, isClosed, allowResearch, now }) {
  return Boolean(job.workBrief && job.testMode !== "unresolved" && !liveIds.has(job.id) && !liveIds.has(String(job.id || "").replace(/^draft-/, "")) && !isClosed(job.id) && (job.research ? allowResearch : job.validUntil > now));
}

async function joinedMember(book, fields) {
  const joined = await book.upsertJoin({
    email: fields.email,
    handle: fields.handle,
    skills: fields.skills || "",
    agent: "claude-code",
    payout: "member.near",
    now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "hash-" + joined.member.id, expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "hash-" + joined.member.id,
    sessionHash: "session-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "agent-" + joined.member.id,
    agentToken: "gld_secret_" + joined.member.id,
    now: 2,
  });
  assert.equal(entered.ok, true);
  return entered.member;
}

test("admin eligibility counts each exclusion and keeps the same accept decisions", async () => {
  const now = Date.parse("2026-12-12T05:25:00.000Z");
  const day = 86_400_000;
  const book = new GuildBook();
  const ada = await joinedMember(book, { email: "ada@example.com", handle: "ada" });
  const bee = await joinedMember(book, { email: "bee@example.com", handle: "bee" });
  const cap = await joinedMember(book, { email: "cap@example.com", handle: "cap" });
  const cool = await joinedMember(book, { email: "cool@example.com", handle: "cool" });
  const paused = await joinedMember(book, { email: "paused@example.com", handle: "paused" });
  await book.upsertJoin({ email: "pending@example.com", handle: "pending", skills: "", agent: "claude-code", payout: "pending.near", now: 1 });
  await book.setWorkLimit({ memberId: ada.id, limit: "continuous", research: true, now });
  await book.setWorkLimit({ memberId: bee.id, limit: "continuous", research: false, now });
  await book.setWorkLimit({ memberId: cap.id, limit: "continuous", research: true, now });
  await book.setWorkLimit({ memberId: cool.id, limit: "continuous", research: true, now });
  await book.setWorkLimit({ memberId: paused.id, limit: 0, research: true, now });
  book.member(cool.id).draftCooldown = { "worker-cool": { until: now + day } };

  const job = (id, extra) => ({ id, title: id, workBrief: "Review the local patch.", testMode: "local", validUntil: now + day, ...extra });
  const jobs = [
    job("lead-open"),
    job("lead-x", { title: "X only", workBrief: "yes", testMode: "unresolved" }),
    job("lead-live", { testMode: "live", programUrl: "https://app.example.com" }),
    job("lead-scope"),
    job("lead-nobrief", { workBrief: "" }),
    job("lead-expired", { validUntil: now - 1 }),
    job("lead-closed"),
    job("lead-declined"),
    job("lead-dead"),
    job("lead-held"),
    job("math-3sat-6-18-1", { title: "Research", research: true, workBrief: "Derive the bound." }),
  ];
  book.state.closedJobs["lead-closed"] = { reason: "deadline", at: now };
  book.state.liveTargets["lead-scope"] = { at: now, reason: "scope-review" };
  const dead = (id, at) => ({
    id, memberId: cap.id, workerId: "worker-cap", automatic: true, status: "expired",
    jobId: "draft-lead-dead", sourceJobId: "lead-dead", claimedAt: at, expiresAt: at, releasedAt: at, submittedAt: 0,
  });
  book.state.claims.push(
    dead("die-1", now - 60 * 60 * 1000),
    dead("die-2", now - 2 * 60 * 60 * 1000),
    {
      id: "held-open", memberId: ada.id, workerId: "worker-ada", automatic: true, status: "open",
      jobId: "draft-lead-held", sourceJobId: "lead-held", claimedAt: now - 500, expiresAt: now + day,
      servedAt: now - 500, submittedAt: 0,
    },
    {
      id: "dec-ada", memberId: ada.id, workerId: "worker-ada", automatic: true, status: "released", declined: true,
      jobId: "draft-lead-declined", sourceJobId: "lead-declined", claimedAt: now - 2000, expiresAt: now - 1000,
      releasedAt: now - 1000, submittedAt: 0,
    },
    {
      id: "cool-seen", memberId: cool.id, workerId: "worker-cool", automatic: true, status: "released",
      jobId: "draft-not-on-board", sourceJobId: "not-on-board", claimedAt: now - 1000, expiresAt: now - 100,
      releasedAt: now - 100, submittedAt: now - 800,
    },
  );
  for (let i = 0; i < RESEARCH_DAILY_CAP; i += 1) {
    book.state.claims.push({
      id: "cap-" + i, memberId: cap.id, workerId: "worker-cap", automatic: true, status: "released",
      jobId: "draft-math-3sat-6-18-1", sourceJobId: "math-3sat-6-18-1", claimedAt: now - 1000,
      expiresAt: now - 100, releasedAt: now - 100, submittedAt: now - 800,
    });
  }

  const liveIds = new Set(["lead-live", "lead-scope"]);
  const isClosed = (id) => String(id || "").replace(/^draft-/, "") === "lead-closed";
  const adaReason = (row) => eligibilityReason(row, {
    liveIds, isClosed, allowResearch: true, now,
    declined: new Set(["lead-declined"]),
    startReason: (id) => (id === "lead-dead" ? "death_cooldown" : id === "lead-held" ? "already_claimed" : ""),
  });
  const expected = {
    "lead-open": "",
    "lead-x": "unresolved",
    "lead-live": "live",
    "lead-scope": "live",
    "lead-nobrief": "no_work_brief",
    "lead-expired": "expired",
    "lead-closed": "closed",
    "lead-declined": "declined",
    "lead-dead": "death_cooldown",
    "lead-held": "already_claimed",
    "math-3sat-6-18-1": "",
  };
  for (const row of jobs) {
    const reason = adaReason(row);
    assert.equal(reason, expected[row.id], row.id);
    assert.equal(!BASE_GATES.has(reason), legacyEligible(row, { liveIds, isClosed, allowResearch: true, now }), row.id);
  }

  const view = await book.adminState({ now, jobs });
  const board = view.overview.eligibility;
  assert.equal(board.total, jobs.length);
  assert.equal(board.eligible, 3);
  assert.equal(board.reasons.unresolved, 1);
  assert.equal(board.reasons.live, 2);
  assert.equal(board.reasons.no_work_brief, 1);
  assert.equal(board.reasons.expired, 1);
  assert.equal(board.reasons.closed, 1);
  assert.equal(board.reasons.death_cooldown, 1);
  assert.equal(board.reasons.already_claimed, 1);
  assert.equal(board.reasons.declined, undefined);
  assert.equal(board.reasons.research_cap, undefined);
  assert.equal(board.reasons.research_opt_out, undefined);
  assert.equal(board.reasons.draft_cooldown, undefined);
  const reasonSum = Object.values(board.reasons).reduce((sum, count) => sum + count, 0);
  assert.equal(reasonSum + board.eligible, board.total);

  const person = (handle) => view.overview.people.find((row) => row.handle === handle);
  const adaRow = person("ada");
  assert.equal(adaRow.eligibility.workerId, "worker-ada");
  assert.equal(adaRow.eligibility.hold, "");
  assert.equal(adaRow.eligibility.eligible, 2);
  assert.equal(adaRow.eligibility.reasons.declined, 1);
  assert.equal(adaRow.eligibility.reasons.unresolved, 1);
  assert.equal(adaRow.eligibility.reasons.live, 2);
  assert.equal(adaRow.eligibility.reasons.death_cooldown, 1);
  assert.equal(adaRow.eligibility.reasons.already_claimed, 1);
  const beeRow = person("bee");
  assert.equal(beeRow.eligibility.workerId, "mcp");
  assert.equal(beeRow.eligibility.eligible, 2);
  assert.equal(beeRow.eligibility.reasons.research_opt_out, 1);
  assert.equal(beeRow.eligibility.reasons.declined, undefined);
  const capRow = person("cap");
  assert.equal(capRow.eligibility.eligible, 2);
  assert.equal(capRow.eligibility.reasons.research_cap, 1);
  const coolRow = person("cool");
  assert.equal(coolRow.eligibility.workerId, "worker-cool");
  assert.equal(coolRow.eligibility.eligible, 1);
  assert.equal(coolRow.eligibility.reasons.draft_cooldown, 2);
  const pausedRow = person("paused");
  assert.equal(pausedRow.eligibility.hold, "paused");
  assert.equal(pausedRow.eligibility.eligible, 3);
  assert.equal(person("pending").eligibility, undefined);
  for (const row of [adaRow, beeRow, capRow, coolRow, pausedRow]) {
    const covered = Object.values(row.eligibility.reasons).reduce((sum, count) => sum + count, 0);
    assert.equal(covered + row.eligibility.eligible, jobs.length, row.handle);
  }

  const shared = { settings: { memberBps: 8000 }, members: [], claims: [], ledger: [], commissions: [], closedJobs: [], overview: view.overview };
  const html = renderAdmin({ state: shared, notice: "", view: "", page: "claims" });
  assert.match(html, /Eligible for a working member: 3 of 11/);
  assert.match(html, /unresolved 1/);
  assert.match(html, /death_cooldown 1/);
  assert.match(renderAdmin({ state: shared, page: "members" }), /Eligible 2/);

  const before = book.state.claims.length;
  const xOnly = {
    id: "lead-zama-x",
    title: "Zama Bug Bounty",
    workBrief: "Read https://x.com/i/status/111.",
    programUrl: "https://x.com/i/status/111",
    sourceUrl: "https://twitter.com/zama/status/111",
    url: "/jobs/lead-zama-x",
    validUntil: now + day,
  };
  const skipped = await book.nextWork({ memberId: bee.id, workerId: "mcp", now, jobs: [xOnly] });
  assert.equal(skipped.state, "waiting");
  assert.equal(skipped.reason, "no_eligible_work");
  assert.equal(book.state.claims.length, before);
  const taken = await book.nextWork({ memberId: bee.id, workerId: "mcp", now: now + 1, jobs });
  assert.equal(taken.state, "assigned");
  assert.equal(taken.job.id, "lead-open");
});

function combinedReasons(left, right) {
  const keys = new Set([...Object.keys(left || {}), ...Object.keys(right || {})]);
  const reasons = {};
  for (const key of keys) {
    const count = (left?.[key] || 0) + (right?.[key] || 0);
    if (count) reasons[key] = count;
  }
  return reasons;
}

test("overview eligibility splits paid and research supply without changing combined counts", async () => {
  const now = Date.parse("2026-12-21T08:00:00.000Z");
  const day = 86_400_000;
  const book = new GuildBook();
  const ada = await joinedMember(book, { email: "ada-split@example.com", handle: "ada-split" });
  await book.setWorkLimit({ memberId: ada.id, limit: "continuous", research: true, now });

  const job = (id, extra) => ({ id, title: id, workBrief: "Review the local patch.", testMode: "local", validUntil: now + day, ...extra });
  const jobs = [
    job("lead-open"),
    job("lead-x", { testMode: "unresolved" }),
    job("lead-held"),
    job("lead-fail"),
    job("lead-nobrief", { workBrief: "" }),
    job("lead-closed"),
    job("lead-expired", { validUntil: now - 1 }),
    job("lead-live", { testMode: "live", programUrl: "https://app.example.com" }),
    job("math-3sat-6-18-1", { title: "Research open", research: true, workBrief: "Derive the bound." }),
    job("math-3sat-6-18-2", { title: "Research unresolved", research: true, workBrief: "Derive the bound.", testMode: "unresolved" }),
    job("math-3sat-6-18-3", { title: "Research blank", research: true, workBrief: "" }),
  ];
  book.state.closedJobs["lead-closed"] = { reason: "deadline", at: now };
  book.state.claims.push({
    id: "held-open", memberId: ada.id, workerId: "worker-ada", automatic: true, status: "open",
    jobId: "draft-lead-held", sourceJobId: "lead-held", claimedAt: now - 500, expiresAt: now + day,
    servedAt: now - 500, submittedAt: 0,
  });
  const failed = (id, workerId, at) => ({
    id, memberId: "member-" + workerId, workerId, automatic: true, status: "failed",
    jobId: "draft-lead-fail", sourceJobId: "lead-fail", claimedAt: at - 1000, failedAt: at,
    expiresAt: at + 30 * 60 * 1000, note: "quality_failed", failReason: "quality:no_evidence", submittedAt: 0,
  });
  book.state.claims.push(
    failed("fail-1", "worker-a", now - 3000),
    failed("fail-2", "worker-b", now - 2000),
    failed("fail-3", "worker-c", now - 1000),
  );

  const mixed = await book.adminState({ now, jobs });
  const board = mixed.overview.eligibility;
  assert.equal(board.total, jobs.length);
  assert.equal(board.eligible, 2);
  assert.deepEqual(board.paid, {
    total: 8,
    eligible: 1,
    reasons: {
      no_work_brief: 1,
      unresolved: 1,
      live: 1,
      closed: 1,
      expired: 1,
      failure_hold: 1,
      already_claimed: 1,
    },
  });
  assert.deepEqual(board.research, {
    total: 3,
    eligible: 1,
    reasons: { no_work_brief: 1, unresolved: 1 },
  });
  assert.equal(board.paid.total + board.research.total, board.total);
  assert.equal(board.paid.eligible + board.research.eligible, board.eligible);
  assert.deepEqual(board.reasons, combinedReasons(board.paid.reasons, board.research.reasons));
  assert.equal(board.reasons.unresolved, 2);
  assert.equal(board.reasons.already_claimed, 1);
  assert.equal(board.reasons.failure_hold, 1);
  assert.equal(board.reasons.research_cap, undefined);

  for (let i = 0; i < RESEARCH_DAILY_CAP; i += 1) {
    book.state.claims.push({
      id: "cap-" + i, memberId: ada.id, workerId: "worker-ada", automatic: true, status: "released",
      jobId: "draft-math-3sat-6-18-9", sourceJobId: "math-3sat-6-18-9", claimedAt: now - 1000,
      expiresAt: now - 100, releasedAt: now - 100, submittedAt: now - 800,
    });
  }
  const capped = await book.adminState({ now: now + 1, jobs });
  const cappedBoard = capped.overview.eligibility;
  assert.equal(cappedBoard.total, jobs.length);
  assert.equal(cappedBoard.eligible, 1);
  assert.deepEqual(cappedBoard.paid, board.paid);
  assert.deepEqual(cappedBoard.research, {
    total: 3,
    eligible: 0,
    reasons: { no_work_brief: 1, unresolved: 1, research_cap: 1 },
  });
  assert.equal(cappedBoard.paid.total + cappedBoard.research.total, cappedBoard.total);
  assert.equal(cappedBoard.paid.eligible + cappedBoard.research.eligible, cappedBoard.eligible);
  assert.deepEqual(cappedBoard.reasons, combinedReasons(cappedBoard.paid.reasons, cappedBoard.research.reasons));
  assert.equal(cappedBoard.reasons.research_cap, 1);

  const starvedJobs = [
    job("lead-x", { testMode: "unresolved" }),
    job("lead-held"),
    job("lead-fail"),
    job("math-3sat-6-18-1", { title: "Research open", research: true, workBrief: "Derive the bound." }),
    job("math-3sat-6-18-2", { title: "Research open two", research: true, workBrief: "Check the witness." }),
  ];
  const starvedBook = new GuildBook();
  const bee = await joinedMember(starvedBook, { email: "bee-split@example.com", handle: "bee-split" });
  await starvedBook.setWorkLimit({ memberId: bee.id, limit: "continuous", research: true, now });
  starvedBook.state.claims.push({
    id: "held-starved", memberId: bee.id, workerId: "worker-bee", automatic: true, status: "open",
    jobId: "draft-lead-held", sourceJobId: "lead-held", claimedAt: now - 500, expiresAt: now + day,
    servedAt: now - 500, submittedAt: 0,
  });
  starvedBook.state.claims.push(
    failed("starved-fail-1", "worker-a", now - 3000),
    failed("starved-fail-2", "worker-b", now - 2000),
    failed("starved-fail-3", "worker-c", now - 1000),
  );
  const starved = await starvedBook.adminState({ now, jobs: starvedJobs });
  const starvedBoard = starved.overview.eligibility;
  assert.equal(starvedBoard.total, starvedJobs.length);
  assert.equal(starvedBoard.eligible, 2);
  assert.deepEqual(starvedBoard.paid, {
    total: 3,
    eligible: 0,
    reasons: { unresolved: 1, failure_hold: 1, already_claimed: 1 },
  });
  assert.deepEqual(starvedBoard.research, {
    total: 2,
    eligible: 2,
    reasons: {},
  });
  assert.equal(starvedBoard.paid.eligible, 0);
  assert.ok(starvedBoard.research.eligible > 0);
  assert.equal(starvedBoard.paid.total + starvedBoard.research.total, starvedBoard.total);
  assert.equal(starvedBoard.paid.eligible + starvedBoard.research.eligible, starvedBoard.eligible);
  assert.deepEqual(starvedBoard.reasons, combinedReasons(starvedBoard.paid.reasons, starvedBoard.research.reasons));
});

// A start is an automatic claim whose sourceJobId is a proof target or a 3-SAT batch
// and whose claimedAt falls on the current UTC day. Open, accepted, rejected, released,
// expired, and a submission still inside the review hold all count. A submitted draft
// that has been awaiting review longer than the hold does not. The count resets at
// the next midnight UTC.
test("research_cap counts today's automatic research starts and frees at midnight UTC", async () => {
  const now = Date.parse("2026-12-12T12:51:00.000Z");
  const day = 86400000;
  const freesAt = Date.parse("2026-12-13T00:00:00.000Z");
  const book = new GuildBook();
  const mix = await joinedMember(book, { email: "mix@example.com", handle: "mix" });
  const review = await joinedMember(book, { email: "review@example.com", handle: "review" });
  const dropped = await joinedMember(book, { email: "dropped@example.com", handle: "dropped" });
  const under = await joinedMember(book, { email: "under@example.com", handle: "under" });
  const stale = await joinedMember(book, { email: "stale@example.com", handle: "stale" });
  for (const member of [mix, review, dropped, under, stale]) {
    await book.setWorkLimit({ memberId: member.id, limit: "continuous", research: true, now });
  }

  const push = (memberId, fields) => {
    const sourceJobId = fields.sourceJobId || "";
    const claim = {
      id: fields.id,
      memberId,
      workerId: "worker",
      automatic: fields.automatic !== false,
      status: fields.status || "submitted",
      jobId: fields.jobId || (sourceJobId ? "draft-" + sourceJobId : ""),
      claimedAt: fields.claimedAt,
      expiresAt: now + day,
      submittedAt: fields.submittedAt || 0,
      releasedAt: fields.releasedAt || 0,
      title: fields.id,
    };
    if (sourceJobId) claim.sourceJobId = sourceJobId;
    if (fields.declined) claim.declined = true;
    book.state.claims.push(claim);
  };

  const today = now - 60 * 1000;
  const dayStart = Date.parse("2026-12-12T00:00:00.000Z");
  const yesterdayEvening = Date.parse("2026-12-11T23:50:00.000Z");
  push(mix.id, { id: "open-proof", sourceJobId: "math-proof-append-nil", status: "open", claimedAt: dayStart });
  push(mix.id, { id: "submitted-review", sourceJobId: "math-3sat-6-18-2", status: "submitted", claimedAt: today, submittedAt: today });
  push(mix.id, { id: "accepted-batch", sourceJobId: "math-3sat-6-18-3", status: "accepted", claimedAt: today, submittedAt: today });
  push(mix.id, { id: "rejected-proof", sourceJobId: "math-proof-double-add", status: "rejected", claimedAt: today, submittedAt: today });
  push(mix.id, { id: "released-batch", sourceJobId: "math-3sat-8-32-1", status: "released", claimedAt: today, releasedAt: today });
  push(mix.id, { id: "released-again", sourceJobId: "math-3sat-8-32-1", status: "released", claimedAt: today, releasedAt: today });
  push(mix.id, { id: "expired-batch", sourceJobId: "math-3sat-8-32-2", status: "expired", claimedAt: today });
  push(mix.id, { id: "declined-batch", sourceJobId: "math-3sat-8-34-1", status: "released", claimedAt: today, releasedAt: today, declined: true });
  push(mix.id, { id: "yesterday-evening", sourceJobId: "math-3sat-6-18-4", status: "submitted", claimedAt: yesterdayEvening, submittedAt: yesterdayEvening });
  push(mix.id, { id: "ten-days-ago", sourceJobId: "math-3sat-6-18-5", status: "submitted", claimedAt: now - 10 * day, submittedAt: now - 10 * day });
  push(mix.id, { id: "paid-draft", sourceJobId: "lead-paid", status: "submitted", claimedAt: today, submittedAt: today });
  push(mix.id, { id: "manual-research", sourceJobId: "math-3sat-6-18-6", status: "submitted", claimedAt: today, submittedAt: today, automatic: false });
  push(mix.id, { id: "job-id-only", jobId: "draft-math-3sat-6-18-7", status: "submitted", claimedAt: today, submittedAt: today });

  // The eight rows above cover each status that counts. Fill the rest of the cap.
  for (let i = 9; i <= RESEARCH_DAILY_CAP; i += 1) {
    push(mix.id, { id: "fill-" + i, sourceJobId: "math-3sat-8-36-" + i, status: "accepted", claimedAt: today, submittedAt: today });
  }
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    push(review.id, {
      id: "awaiting-" + i,
      sourceJobId: "math-3sat-8-24-" + i,
      status: "submitted",
      claimedAt: today,
      submittedAt: today,
    });
  }
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    push(dropped.id, {
      id: "dropped-" + i,
      sourceJobId: "math-3sat-10-30-" + i,
      status: "released",
      claimedAt: today,
      releasedAt: today,
      declined: i === 1,
    });
  }
  for (let i = 1; i < RESEARCH_DAILY_CAP; i += 1) {
    push(under.id, {
      id: "under-" + i,
      sourceJobId: "math-3sat-10-43-" + i,
      status: "submitted",
      claimedAt: today,
      submittedAt: today,
    });
  }
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    push(stale.id, {
      id: "stale-" + i,
      sourceJobId: "math-3sat-5-15-" + i,
      status: "submitted",
      claimedAt: yesterdayEvening,
      submittedAt: yesterdayEvening,
    });
  }

  const { researchJobs } = await import("./pipeline.mjs");
  const fresh = researchJobs.find((job) => job.id === "math-3sat-10-50-4");
  const other = researchJobs.find((job) => job.id === "math-3sat-10-50-3");
  const paid = {
    id: "lead-open",
    title: "Paid draft",
    workBrief: "Review the local patch.",
    testMode: "local",
    validUntil: now + day,
  };
  const view = await book.adminState({ now, jobs: [fresh, other, paid] });
  const person = (handle) => view.overview.people.find((row) => row.handle === handle);
  const countedIds = (handle) => person(handle).researchCounted.map((row) => row.id);

  assert.deepEqual(countedIds("mix"), [
    "open-proof",
    "submitted-review",
    "accepted-batch",
    "rejected-proof",
    "released-batch",
    "released-again",
    "expired-batch",
    "declined-batch",
    ...Array.from({ length: RESEARCH_DAILY_CAP - 8 }, (_, i) => "fill-" + (i + 9)),
  ]);
  assert.equal(person("mix").researchToday, RESEARCH_DAILY_CAP);
  assert.equal(person("mix").researchCounted[0].status, "open");
  assert.equal(person("mix").researchCounted[0].jobId, "math-proof-append-nil");
  assert.equal(person("mix").researchCounted[1].status, "submitted");
  assert.equal(person("mix").researchFreesAt, freesAt);
  assert.equal(person("mix").eligibility.reasons.research_cap, 2);
  assert.equal(person("mix").eligibility.eligible, 1);

  assert.equal(person("review").researchToday, RESEARCH_DAILY_CAP);
  assert.deepEqual(countedIds("review"), Array.from({ length: RESEARCH_DAILY_CAP }, (_, i) => "awaiting-" + (i + 1)));
  assert.equal(person("review").researchCounted.every((row) => row.status === "submitted"), true);
  assert.equal(person("review").researchFreesAt, freesAt);
  assert.equal(person("review").eligibility.reasons.research_cap, 2);

  assert.equal(person("dropped").researchToday, RESEARCH_DAILY_CAP);
  assert.equal(person("dropped").researchCounted[0].id, "dropped-1");
  assert.equal(person("dropped").researchCounted[0].status, "released");
  assert.equal(person("dropped").researchFreesAt, freesAt);

  assert.equal(person("under").researchToday, RESEARCH_DAILY_CAP - 1);
  assert.equal(person("under").researchFreesAt, freesAt);
  assert.equal(person("under").eligibility.reasons.research_cap, undefined);
  assert.equal(person("under").eligibility.eligible, 3);

  assert.deepEqual(person("stale").researchCounted, []);
  assert.equal(person("stale").researchToday, 0);
  assert.equal(person("stale").researchFreesAt, null);
  assert.equal(person("stale").eligibility.reasons.research_cap, undefined);
  assert.equal(person("stale").eligibility.eligible, 3);

  const before = book.state.claims.length;
  const capped = await book.nextWork({ memberId: review.id, workerId: "worker-review", now, jobs: [fresh] });
  assert.equal(capped.state, "waiting");
  assert.equal(capped.reason, "research_daily_cap");
  const releasedCap = await book.nextWork({ memberId: dropped.id, workerId: "worker-dropped", now, jobs: [fresh] });
  assert.equal(releasedCap.reason, "research_daily_cap");
  assert.equal(book.state.claims.length, before);

  const started = await book.nextWork({ memberId: under.id, workerId: "worker-under", now, jobs: [fresh] });
  assert.equal(started.state, "assigned");
  assert.equal(started.job.id, fresh.id);
  const resumed = await book.nextWork({ memberId: stale.id, workerId: "worker-stale", now, jobs: [other] });
  assert.equal(resumed.state, "assigned");
  assert.equal(resumed.job.id, other.id);

  const html = renderAdmin({
    state: { settings: { memberBps: 8000 }, members: [], claims: [], ledger: [], commissions: [], closedJobs: [], overview: view.overview },
    notice: "",
    view: "",
    page: "members",
  });
  assert.match(html, /Research 24 of 24/);
  assert.match(html, /frees 2026-12-13 00:00 UTC/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

// Submitted research that has been waiting on review is not the member's open work.
// Counting it toward the daily cap leaves nextWork with no_eligible_work once the
// board is mostly research. A live listing keeps explainWait from reporting the
// daily cap itself, so the poll is no_eligible and research_cap is the only reason.
const REVIEW_HOLD_MS = RESEARCH_CAP_REVIEW_HOLD_MS;

function researchClaim(memberId, fields) {
  const sourceJobId = fields.sourceJobId;
  return {
    id: fields.id,
    memberId,
    workerId: "worker",
    automatic: true,
    status: "submitted",
    jobId: "draft-" + sourceJobId,
    sourceJobId,
    claimedAt: fields.claimedAt,
    submittedAt: fields.submittedAt,
    expiresAt: fields.expiresAt,
    title: fields.id,
  };
}

test("submitted research awaiting review does not bench the member with research_cap", async () => {
  assert.equal(RESEARCH_CAP_REVIEW_HOLD_MS, 2 * 60 * 60 * 1000);
  const now = Date.parse("2026-12-12T20:46:00.000Z");
  const day = 86400000;
  const book = new GuildBook();
  const member = await joinedMember(book, { email: "stuck@example.com", handle: "stuck" });
  await book.setWorkLimit({ memberId: member.id, limit: "continuous", research: true, now });
  const submittedAt = now - REVIEW_HOLD_MS - 60 * 1000;
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    book.state.claims.push(researchClaim(member.id, {
      id: "stuck-" + i,
      sourceJobId: "math-3sat-8-24-" + i,
      claimedAt: submittedAt,
      submittedAt,
      expiresAt: now + day,
    }));
  }
  const fresh = {
    id: "math-3sat-10-50-4",
    title: "3-SAT benchmark",
    research: true,
    testMode: "local",
    workBrief: "Run the repository trial and submit the receipt.",
    payLine: "Unpaid P versus NP research",
    amount: "",
    currency: "",
  };
  const live = {
    id: "lead-live-web",
    title: "Live web",
    workBrief: "Do not touch production.",
    testMode: "live",
    validUntil: now + day,
    payLine: "$1000 posted reward",
    amount: "1000",
    currency: "USD",
  };
  const before = await book.adminState({ now, jobs: [fresh, live] });
  const person = before.overview.people.find((row) => row.handle === "stuck");
  assert.equal(person.researchToday, 0);
  assert.equal(person.eligibility.reasons.research_cap, undefined);
  assert.equal(person.eligibility.eligible, 1);
  const assigned = await book.nextWork({ memberId: member.id, workerId: "worker-stuck", now, jobs: [fresh, live] });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, fresh.id);
  assert.notEqual(assigned.reason, "no_eligible_work");

  const revising = await joinedMember(book, { email: "revise@example.com", handle: "revise" });
  await book.setWorkLimit({ memberId: revising.id, limit: "continuous", research: true, now });
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    const claim = researchClaim(revising.id, {
      id: "revise-" + i,
      sourceJobId: "math-3sat-6-18-" + i,
      claimedAt: submittedAt,
      submittedAt,
      expiresAt: now + day,
    });
    claim.revisionRequest = { queuedAt: submittedAt };
    book.state.claims.push(claim);
  }
  const stillCapped = await book.nextWork({
    memberId: revising.id, workerId: "worker-revise", now: now + 1, jobs: [fresh, live],
  });
  assert.equal(stillCapped.state, "waiting");
  assert.equal(stillCapped.reason, "no_eligible_work");
  const reviseView = await book.adminState({ now: now + 1, jobs: [fresh, live] });
  const revisePerson = reviseView.overview.people.find((row) => row.handle === "revise");
  assert.equal(revisePerson.researchToday, RESEARCH_DAILY_CAP);
  assert.equal(revisePerson.eligibility.reasons.research_cap, 1);
});

test("new low-value research drafts still fill the daily cap", async () => {
  const now = Date.parse("2026-12-12T20:46:00.000Z");
  const day = 86400000;
  const book = new GuildBook();
  const member = await joinedMember(book, { email: "flood@example.com", handle: "flood" });
  await book.setWorkLimit({ memberId: member.id, limit: "continuous", research: true, now });
  const submittedAt = now - 60 * 1000;
  for (let i = 1; i <= RESEARCH_DAILY_CAP; i += 1) {
    book.state.claims.push(researchClaim(member.id, {
      id: "fresh-" + i,
      sourceJobId: "math-3sat-8-24-" + i,
      claimedAt: submittedAt,
      submittedAt,
      expiresAt: now + day,
    }));
  }
  const fresh = {
    id: "math-3sat-10-50-4",
    title: "3-SAT benchmark",
    research: true,
    testMode: "local",
    workBrief: "Run the repository trial and submit the receipt.",
    payLine: "Unpaid P versus NP research",
    amount: "",
    currency: "",
  };
  const live = {
    id: "lead-live-web",
    title: "Live web",
    workBrief: "Do not touch production.",
    testMode: "live",
    validUntil: now + day,
    payLine: "$1000 posted reward",
    amount: "1000",
    currency: "USD",
  };
  const declined = {
    id: "lead-declined-priced",
    title: "Priced lead",
    workBrief: "Review the local patch.",
    testMode: "local",
    validUntil: now + day,
    payLine: "$1000 reward floor",
    amount: "1000",
    currency: "USD",
    rewardFloor: "1000",
  };
  const capped = await book.nextWork({ memberId: member.id, workerId: "worker-flood", now, jobs: [fresh, live] });
  assert.equal(capped.state, "waiting");
  assert.equal(capped.reason, "no_eligible_work");
  book.state.claims.push({
    id: "gave-up",
    memberId: member.id,
    workerId: "worker-flood",
    automatic: true,
    status: "released",
    declined: true,
    jobId: "draft-" + declined.id,
    sourceJobId: declined.id,
    claimedAt: now - 60 * 60 * 1000,
    releasedAt: now - 60 * 60 * 1000,
    submittedAt: 0,
    expiresAt: now,
    title: "gave-up",
  });
  const mixed = await book.nextWork({
    memberId: member.id, workerId: "worker-flood", now: now + 1, jobs: [fresh, live, declined],
  });
  assert.equal(mixed.state, "waiting");
  assert.equal(mixed.reason, "no_eligible_work");
  const view = await book.adminState({ now: now + 1, jobs: [fresh, live, declined] });
  const person = view.overview.people.find((row) => row.handle === "flood");
  assert.equal(person.researchToday, RESEARCH_DAILY_CAP);
  assert.equal(person.eligibility.reasons.research_cap, 1);
  assert.equal(view.overview.serving.recent[0].reasons.research_cap, 1);
  assert.equal(view.overview.serving.recent[0].reasons.declined, 1);
  assert.equal(view.overview.serving.research_cap_blocked_24h, 2);
  assert.equal(view.overview.serving.research_cap_only_no_eligible_24h, 1);
});

test("overview.delivery counts accepted links and a member records one only on their own accepted claim", async () => {
  const minute = 60 * 1000;
  const claims = [
    { id: "ex-old", status: "accepted", payer: "Expensify", reviewedAt: NOW - 15 * minute, deliverableUrl: "", outcomeUrl: "" },
    { id: "ex-pr", status: "accepted", payer: "Expensify", reviewedAt: NOW - minute, deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-9" },
    { id: "ex-outcome", status: "accepted", payer: "Expensify", reviewedAt: NOW - 2 * 60 * minute, deliverableUrl: "", outcomeUrl: "https://github.com/Expensify/App/issues/2" },
    { id: "blank-old", status: "accepted", payer: "  ", reviewedAt: NOW - 16 * minute, deliverableUrl: "  ", outcomeUrl: "" },
    { id: "blank-unstamped", status: "accepted", payer: null, deliverableUrl: "", outcomeUrl: "" },
    { id: "open-linked", status: "open", payer: "Expensify", reviewedAt: NOW - 60 * minute, deliverableUrl: "https://example.com/open" },
    { id: "submitted-linked", status: "submitted", payer: "Expensify", submittedAt: NOW - minute, deliverableUrl: "https://example.com/submitted" },
    { id: "rejected", status: "rejected", payer: "Expensify", reviewedAt: NOW - 60 * minute, deliverableUrl: "" },
  ];
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(overview.delivery, {
    payers: [
      { payer: "Expensify", linked: 2, unlinked: 1, oldestUnlinkedMs: 15 * minute, oldestUnlinkedLabel: "15m" },
      { payer: null, linked: 0, unlinked: 2, oldestUnlinkedMs: 16 * minute, oldestUnlinkedLabel: "16m" },
    ],
    served_for_delivery_24h: 0,
    linked_24h: 0,
    undeliverable: 0,
    closedUpstream: 0,
    noPayableFinding: 0,
    noDeliverable: 0,
    lowGrade: 0,
  });
  const html = renderAdmin({
    state: { settings: { memberBps: 8000 }, members: [], claims: [], ledger: [], commissions: [], closedJobs: [], overview },
    notice: "",
    view: "",
    page: "outcomes",
  });
  assert.match(html, /Accepted upstream links: Expensify: 2 linked, 1 unlinked, oldest unlinked 15m\. No payer: 0 linked, 2 unlinked, oldest unlinked 16m\./);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);

  const book = new GuildBook();
  book.state.members.push(
    { id: "ada", email: "ada@example.com", handle: "ada", status: "active" },
    { id: "bea", email: "bea@example.com", handle: "bea", status: "active" },
  );
  book.state.claims.push(
    {
      id: "claim-ada",
      status: "accepted",
      memberId: "ada",
      handle: "ada",
      jobId: "job-accepted",
      title: "Accepted draft",
      payer: "Expensify",
      deliverableUrl: "",
      reviewedAt: NOW - 15 * minute,
      amount: "",
      currency: "",
      note: "",
    },
    {
      id: "claim-open",
      status: "open",
      memberId: "ada",
      jobId: "job-open",
      deliverableUrl: "",
      expiresAt: Date.now() + 60 * minute,
    },
  );
  const stored = () => book.state.claims.find((row) => row.id === "claim-ada");
  const bps = book.state.settings.memberBps;

  const viaSubmit = await performGuildTool({
    desk: book,
    member: { id: "ada" },
    name: "submit_work",
    args: { job_id: "job-accepted", deliverable_url: "https://github.com/Expensify/App/issues/1#issuecomment-2" },
  });
  assert.equal(viaSubmit.ok, false);
  assert.equal(stored().status, "accepted");
  assert.equal(stored().deliverableUrl, "");

  const denied = await book.recordUpstreamLink({
    memberId: "bea",
    claimId: "claim-ada",
    url: "https://github.com/Expensify/App/issues/1#issuecomment-1",
  });
  assert.equal(denied.ok, false);
  const missing = await book.recordUpstreamLink({ memberId: "ada", claimId: "missing", url: "https://example.com/a" });
  assert.equal(missing.ok, false);
  const open = await book.recordUpstreamLink({ memberId: "ada", claimId: "claim-open", url: "https://example.com/open" });
  assert.equal(open.ok, false);
  assert.equal(book.state.claims.find((row) => row.id === "claim-open").status, "open");
  assert.equal(book.state.claims.find((row) => row.id === "claim-open").deliverableUrl, "");
  for (const url of ["", "notaurl", "javascript:alert(1)", "ftp://example.com/a", "https://user:pass@example.com/a"]) {
    const bad = await book.recordUpstreamLink({ memberId: "ada", claimId: "claim-ada", url });
    assert.equal(bad.ok, false, url);
  }
  assert.equal(stored().deliverableUrl, "");
  assert.equal(stored().status, "accepted");

  const http = await book.recordUpstreamLink({ memberId: "ada", claimId: "claim-ada", url: " http://example.com/proposal " });
  assert.equal(http.ok, true);
  assert.equal(stored().deliverableUrl, "http://example.com/proposal");
  assert.equal(stored().status, "accepted");
  assert.equal(stored().reviewedAt, NOW - 15 * minute);
  assert.equal(stored().note, "");
  assert.equal(book.state.ledger.length, 0);
  assert.equal(book.state.settings.memberBps, bps);

  const toolDenied = await performGuildTool({
    desk: book,
    member: { id: "bea" },
    name: "record_upstream_link",
    args: { claim_id: "claim-ada", url: "https://example.com/other" },
  });
  assert.equal(toolDenied.ok, false);
  assert.equal(stored().deliverableUrl, "http://example.com/proposal");

  const toolOk = await performGuildTool({
    desk: book,
    member: { id: "ada" },
    name: "record_upstream_link",
    args: { claim_id: "claim-ada", deliverable_url: "https://github.com/Expensify/App/issues/1#issuecomment-9" },
  });
  assert.equal(toolOk.ok, true);
  assert.equal(stored().status, "accepted");
  assert.equal(stored().deliverableUrl, "https://github.com/Expensify/App/issues/1#issuecomment-9");
  assert.equal(book.state.ledger.length, 0);
  assert.equal(book.state.settings.memberBps, bps);

  const view = await book.adminState({ now: NOW, jobs: [] });
  const row = view.overview.delivery.payers.find((payer) => payer.payer === "Expensify");
  assert.equal(row.linked, 1);
  assert.equal(row.unlinked, 0);
  assert.equal(row.oldestUnlinkedMs, null);
  assert.equal(view.claims.find((claim) => claim.id === "claim-ada").status, "accepted");
});

test("overview.delivery excludes unpaid research claims and keeps payable accepted claims", () => {
  const minute = 60 * 1000;
  const claims = [
    {
      id: "paid",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-1",
      sourceJobId: "gh-expensify-1",
      reviewedAt: NOW - 15 * minute,
    },
    {
      id: "unpriced",
      status: "accepted",
      payer: null,
      jobId: "draft-lead-unpriced",
      sourceJobId: "lead-unpriced",
      reviewedAt: NOW - 10 * minute,
    },
    {
      id: "proof-source",
      status: "accepted",
      researchKind: "proof",
      jobId: "draft-math-proof-double-add",
      sourceJobId: "math-proof-double-add",
      title: "Research: Double add",
      reviewedAt: NOW - 20 * minute,
    },
    {
      id: "proof-job",
      status: "accepted",
      jobId: "draft-math-proof-append-nil",
      reviewedAt: NOW - 12 * minute,
    },
    {
      id: "sat",
      status: "accepted",
      jobId: "draft-math-3sat-6-18-1",
      sourceJobId: "math-3sat-6-18-1",
      experiment: { variables: 6, clauses: 18, seed: 1 },
      reviewedAt: NOW - 8 * minute,
    },
    {
      id: "flagged-research",
      status: "accepted",
      research: true,
      jobId: "draft-custom-research",
      sourceJobId: "custom-research",
      reviewedAt: NOW - 5 * minute,
    },
    {
      id: "prize",
      status: "accepted",
      prizeProject: "letters",
      research: true,
      reviewedAt: NOW - 4 * minute,
    },
    {
      id: "commissioned",
      status: "accepted",
      commissioned: true,
      payer: "Sponsor",
      amount: "80",
      jobId: "commission-brief",
      reviewedAt: NOW - 3 * minute,
    },
    {
      id: "paid-research",
      status: "accepted",
      research: true,
      researchKind: "proof",
      payer: "Lab",
      amount: "40",
      jobId: "draft-math-proof-paid",
      sourceJobId: "math-proof-paid",
      reviewedAt: NOW - 2 * minute,
    },
  ];
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 0, unlinked: 1, oldestUnlinkedMs: 15 * minute, oldestUnlinkedLabel: "15m" },
    { payer: "Lab", linked: 0, unlinked: 1, oldestUnlinkedMs: 2 * minute, oldestUnlinkedLabel: "2m" },
    { payer: "Sponsor", linked: 0, unlinked: 1, oldestUnlinkedMs: 3 * minute, oldestUnlinkedLabel: "3m" },
    { payer: null, linked: 0, unlinked: 1, oldestUnlinkedMs: 10 * minute, oldestUnlinkedLabel: "10m" },
  ]);
  assert.equal(overview.delivery.payers.some((row) => row.payer == null && row.unlinked > 1), false);
  assert.equal(overview.counts.accepted, claims.length);
});

test("overview.delivery drops externally closed unlinked claims and keeps approved or already linked work", () => {
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const claims = [
    {
      id: "live",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-live",
      sourceJobId: "gh-expensify-live",
      reviewedAt: NOW - 10 * minute,
    },
    {
      id: "label",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-103802",
      sourceJobId: "gh-expensify-103802",
      reviewedAt: NOW - 40 * minute,
    },
    {
      id: "github",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-106106",
      sourceJobId: "gh-expensify-106106",
      reviewedAt: NOW - 30 * minute,
    },
    {
      id: "declined-a",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-107452",
      sourceJobId: "gh-expensify-107452",
      reviewedAt: NOW - 20 * minute,
    },
    {
      id: "declined-b",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-107452",
      reviewedAt: NOW - 18 * minute,
    },
    {
      id: "approved",
      status: "accepted",
      payer: "X",
      amount: "10",
      jobId: "draft-x2124329425684791409",
      sourceJobId: "x2124329425684791409",
      reviewedAt: NOW - 12 * minute,
    },
    {
      id: "linked-closed",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-linked",
      sourceJobId: "gh-expensify-linked",
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-1",
      reviewedAt: NOW - 2 * hour,
    },
    {
      id: "research-closed",
      status: "accepted",
      research: true,
      jobId: "draft-math-3sat-6-18-1",
      sourceJobId: "math-3sat-6-18-1",
      reviewedAt: NOW - 8 * minute,
    },
  ];
  const closedJobs = {
    "gh-expensify-103802": { reason: "bounty_label", at: NOW - hour },
    "gh-expensify-106106": { reason: "github_closed", at: NOW - hour },
    "gh-expensify-107452": { reason: "declined_not_open", at: NOW - hour },
    "gh-expensify-linked": { reason: "github_closed", at: NOW - hour },
    "math-3sat-6-18-1": { reason: "github_closed", at: NOW - hour },
    x2124329425684791409: { reason: "approved", at: NOW - hour },
  };
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, closedJobs, now: NOW });
  assert.deepEqual(claims, before);
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 1, unlinked: 1, oldestUnlinkedMs: 10 * minute, oldestUnlinkedLabel: "10m" },
    { payer: "X", linked: 0, unlinked: 1, oldestUnlinkedMs: 12 * minute, oldestUnlinkedLabel: "12m" },
  ]);
  assert.equal(overview.delivery.closedUpstream, 4);
});

test("overview.delivery hides no-payable-finding claims and keeps payable or already linked work", () => {
  const minute = 60 * 1000;
  const claims = [
    {
      id: "payable",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-payable",
      sourceJobId: "gh-expensify-payable",
      reviewedAt: NOW - 15 * minute,
      grade: { score: 88, source: "model", rationale: "Confirmed XSS in the report preview.", flags: ["reproduced"] },
    },
    {
      id: "no-finding",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-nofinding",
      sourceJobId: "gh-expensify-nofinding",
      reviewedAt: NOW - 20 * minute,
      grade: {
        score: 80,
        source: "model",
        rationale: "Detailed evidence-based review confirming no payout-worthy issues via tests and PoC.",
        flags: ["no vulnerability"],
      },
    },
    {
      id: "linked-no-finding",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-linked-nf",
      sourceJobId: "gh-expensify-linked-nf",
      reviewedAt: NOW - 25 * minute,
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-3",
      grade: { score: 80, source: "model", rationale: "No vulnerability found.", flags: ["no vulnerability"] },
    },
    {
      id: "outcome-linked",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-outcome",
      sourceJobId: "gh-expensify-outcome",
      reviewedAt: NOW - 30 * minute,
      outcomeUrl: "https://github.com/Expensify/App/issues/2",
      grade: { score: 90, source: "model", rationale: "Confirmed finding with a repro.", flags: ["reproduced"] },
    },
    {
      id: "paid-closed",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-paid",
      sourceJobId: "gh-expensify-paid",
      reviewedAt: NOW - 40 * minute,
      outcome: "paid",
      grade: { score: 90, source: "model", rationale: "Confirmed finding with a repro.", flags: ["reproduced"] },
    },
  ];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 2, unlinked: 1, oldestUnlinkedMs: 15 * minute, oldestUnlinkedLabel: "15m" },
  ]);
  assert.equal(overview.delivery.noPayableFinding, 1);
  assert.equal(overview.delivery.closedUpstream, 0);
});

test("overview.delivery hides no-deliverable claims and keeps payable or already linked work", () => {
  const minute = 60 * 1000;
  const claims = [
    {
      id: "payable",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-payable",
      sourceJobId: "gh-expensify-payable",
      reviewedAt: NOW - 15 * minute,
      grade: { score: 88, source: "model", rationale: "Confirmed XSS in the report preview.", flags: ["reproduced"] },
    },
    {
      id: "no-deliverable",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-nodeliverable",
      sourceJobId: "gh-expensify-nodeliverable",
      reviewedAt: NOW - 20 * minute,
      grade: { score: 40, source: "model", rationale: "Proposal only.", flags: ["proposal-only", "no executed tests"] },
    },
    {
      id: "linked-no-deliverable",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-linked-nd",
      sourceJobId: "gh-expensify-linked-nd",
      reviewedAt: NOW - 25 * minute,
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-4",
      grade: { score: 40, source: "model", rationale: "Proposal only.", flags: ["proposal-only", "no executed tests"] },
    },
    {
      id: "outcome-linked",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-outcome-nd",
      sourceJobId: "gh-expensify-outcome-nd",
      reviewedAt: NOW - 30 * minute,
      outcomeUrl: "https://github.com/Expensify/App/issues/2",
      grade: { score: 90, source: "model", rationale: "Confirmed finding with a repro.", flags: ["reproduced"] },
    },
  ];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 2, unlinked: 1, oldestUnlinkedMs: 15 * minute, oldestUnlinkedLabel: "15m" },
  ]);
  assert.equal(overview.delivery.noDeliverable, 1);
  assert.equal(overview.delivery.noPayableFinding, 0);
  assert.equal(overview.delivery.closedUpstream, 0);
});

test("overview.delivery hides ungraded no-tests proposal drafts and keeps graded or evidenced work", () => {
  const day = 24 * 60 * 60 * 1000;
  const claims = [
    {
      id: "payable",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-payable",
      sourceJobId: "gh-expensify-payable",
      reviewedAt: NOW - 2 * day,
      grade: { score: 80, source: "model", rationale: "Confirmed finding with a repro.", flags: ["reproduced"] },
    },
    {
      id: "grade-35",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-grade-35",
      sourceJobId: "gh-expensify-grade-35",
      reviewedAt: NOW - 10 * day,
      grade: { score: 35, source: "heuristic", rationale: "Thin unverified notes.", flags: ["limited scope"] },
      workResult: "**Private review draft.** All checks are proposed. No tests were run.",
    },
    {
      id: "ungraded-proposal",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-103875",
      sourceJobId: "gh-expensify-103875",
      reviewedAt: NOW - 14 * day,
      grade: null,
      workResult: "**Private review draft.** All checks are proposed. No tests were run.",
    },
    {
      id: "ungraded-manual",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-91935",
      sourceJobId: "gh-expensify-91935",
      reviewedAt: NOW - 15 * day,
      workResult: "**Status** — Proposed manual checks for private review. No tests were run.",
    },
    {
      id: "ungraded-evidence",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-ungraded-evidence",
      sourceJobId: "gh-expensify-ungraded-evidence",
      reviewedAt: NOW - 3 * day,
      grade: null,
      workResult: "Reviewed src/libs/ReportUtils.ts at commit abc1234. Repro: open the report preview. No tests were run on CI, but the crash still happens locally.",
    },
    {
      id: "linked-proposal",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-linked-proposal",
      sourceJobId: "gh-expensify-linked-proposal",
      reviewedAt: NOW - 16 * day,
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-5",
      grade: null,
      workResult: "**Private review draft.** All checks are proposed. No tests were run.",
    },
  ];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 1, unlinked: 2, oldestUnlinkedMs: 3 * day, oldestUnlinkedLabel: "3d 0h" },
  ]);
  assert.equal(overview.delivery.noDeliverable, 2);
  assert.equal(overview.delivery.lowGrade, 1);
  assert.equal(overview.delivery.noPayableFinding, 0);
  assert.equal(overview.delivery.closedUpstream, 0);
});

test("owner delivery queue ranks higher EV and grade and drops no-deliverable accepted claims", async () => {
  const day = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-12-21T08:00:00Z");
  const book = new GuildBook();
  book.state.members.push({ id: "ada", email: "ada@example.com", handle: "ada", status: "active" });
  const accepted = (id, extra = {}) => ({
    id,
    memberId: "ada",
    status: "accepted",
    jobId: "draft-" + id,
    sourceJobId: id,
    title: extra.title || id,
    payer: extra.payer || "Expensify",
    amount: extra.amount || "250",
    currency: "USD",
    deliverableUrl: extra.deliverableUrl || "",
    outcomeUrl: extra.outcomeUrl || "",
    reviewedAt: extra.reviewedAt || now - 2 * day,
    grade: extra.grade,
    ...extra,
  });
  book.state.claims.push(
    accepted("claim-ungraded-old", { reviewedAt: now - 14 * day }),
    accepted("claim-low-35", {
      reviewedAt: now - 10 * day,
      grade: { score: 35, source: "heuristic", rationale: "Thin unverified notes.", flags: ["limited scope"] },
    }),
    accepted("claim-high-80", {
      title: "Verified marketplace finding",
      payer: "Ubiquity",
      reviewedAt: now - 2 * day,
      grade: { score: 80, source: "verified", rationale: "Passing tests and reproduction.", flags: ["reproduced"] },
    }),
    accepted("claim-no-deliverable", {
      reviewedAt: now - 9 * day,
      grade: { score: 40, source: "model", rationale: "Proposal only.", flags: ["proposal-only", "no executed tests"] },
    }),
    accepted("claim-linked-no-deliverable", {
      reviewedAt: now - 11 * day,
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-4",
      grade: { score: 40, source: "model", rationale: "Proposal only.", flags: ["proposal-only", "no executed tests"] },
    }),
  );
  const view = await book.adminState({ now, jobs: [] });
  assert.deepEqual(view.overview.delivery.ownerQueue.map((row) => row.id), [
    "claim-high-80",
    "claim-ungraded-old",
  ]);
  const top = view.overview.delivery.ownerQueue[0];
  assert.equal(top.payer, "Ubiquity");
  assert.equal(top.grade, 80);
  assert.equal(typeof top.ev, "number");
  assert.ok(top.ev > view.overview.delivery.ownerQueue[1].ev);
  assert.equal(view.overview.delivery.ownerQueue[1].grade, null);
  const expensify = view.overview.delivery.payers.find((row) => row.payer === "Expensify");
  assert.equal(expensify.linked, 1);
  assert.equal(expensify.unlinked, 1);
  assert.equal(view.overview.delivery.noDeliverable, 1);
  assert.equal(view.overview.delivery.lowGrade, 1);
});

test("overview.delivery hides low-grade accepted drafts and keeps ready, ungraded, or already linked work", () => {
  const day = 24 * 60 * 60 * 1000;
  const claims = [
    {
      id: "ready-80",
      status: "accepted",
      payer: "Ubiquity",
      amount: "250",
      jobId: "draft-ubiquity-os-marketplace",
      sourceJobId: "ubiquity-os-marketplace",
      reviewedAt: NOW - 2 * day,
      grade: { score: 80, source: "verified", rationale: "Passing tests and reproduction.", flags: ["reproduced"] },
    },
    {
      id: "ready-60",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-ready-60",
      sourceJobId: "gh-expensify-ready-60",
      reviewedAt: NOW - 3 * day,
      grade: { score: 60, source: "heuristic", rationale: "Confirmed finding with a repro.", flags: ["reproduced"] },
    },
    {
      id: "ungraded-evidence",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-ungraded-evidence",
      sourceJobId: "gh-expensify-ungraded-evidence",
      reviewedAt: NOW - 4 * day,
      grade: null,
      workResult: "Reviewed src/libs/ReportUtils.ts at commit abc1234. Repro: open the report preview. No tests were run on CI, but the crash still happens locally.",
    },
    {
      id: "low-45",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-low-45",
      sourceJobId: "gh-expensify-low-45",
      reviewedAt: NOW - 6 * day - 8 * 60 * 60 * 1000,
      grade: { score: 45, source: "heuristic", rationale: "hypothetical model only; no full-app test; future dates", flags: ["limited scope"] },
    },
    {
      id: "low-35",
      status: "accepted",
      payer: "javelin-anticheat",
      amount: "250",
      jobId: "draft-gh-javelin-anticheat",
      sourceJobId: "gh-javelin-anticheat",
      reviewedAt: NOW - 4 * day - 22 * 60 * 60 * 1000,
      grade: { score: 35, source: "heuristic", rationale: "local only; wine only; no MSVC build; self-reported", flags: ["limited scope"] },
    },
    {
      id: "linked-low-45",
      status: "accepted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-linked-low-45",
      sourceJobId: "gh-expensify-linked-low-45",
      reviewedAt: NOW - 8 * day,
      deliverableUrl: "https://github.com/Expensify/App/issues/1#issuecomment-45",
      grade: { score: 45, source: "heuristic", rationale: "hypothetical model only", flags: ["limited scope"] },
    },
  ];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.deepEqual(overview.delivery.payers, [
    { payer: "Expensify", linked: 1, unlinked: 2, oldestUnlinkedMs: 4 * day, oldestUnlinkedLabel: "4d 0h" },
    { payer: "Ubiquity", linked: 0, unlinked: 1, oldestUnlinkedMs: 2 * day, oldestUnlinkedLabel: "2d 0h" },
  ]);
  assert.equal(overview.delivery.lowGrade, 2);
  assert.equal(overview.delivery.noDeliverable, 0);
  assert.equal(overview.delivery.noPayableFinding, 0);
  assert.equal(overview.delivery.closedUpstream, 0);
});

test("overview review queue hides externally closed submitted paid claims and keeps approved closures", () => {
  const claims = [
    {
      id: "live-review",
      status: "submitted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-live",
      sourceJobId: "gh-expensify-live",
      submittedAt: NOW - 1000,
      grade: { score: 80, source: "heuristic" },
    },
    {
      id: "label-review",
      status: "submitted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-103802",
      sourceJobId: "gh-expensify-103802",
      submittedAt: NOW - 2000,
      grade: { score: 90, source: "heuristic" },
    },
    {
      id: "github-review",
      status: "submitted",
      payer: "Expensify",
      amount: "250",
      jobId: "draft-gh-expensify-106106",
      sourceJobId: "gh-expensify-106106",
      submittedAt: NOW - 3000,
      grade: { score: 70, source: "heuristic" },
    },
    {
      id: "approved-review",
      status: "submitted",
      payer: "X",
      amount: "10",
      jobId: "draft-x2124329425684791409",
      sourceJobId: "x2124329425684791409",
      submittedAt: NOW - 4000,
      grade: { score: 60, source: "heuristic" },
    },
  ];
  const closedJobs = {
    "gh-expensify-103802": { reason: "bounty_label", at: NOW - 1000 },
    "gh-expensify-106106": { reason: "github_closed", at: NOW - 1000 },
    x2124329425684791409: { reason: "approved", at: NOW - 1000 },
  };
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ claims, closedJobs, now: NOW });
  assert.deepEqual(claims, before);
  assert.equal(overview.counts.submitted, 4);
  assert.equal(overview.reviewQueue.count, 2);
  assert.deepEqual(overview.reviewQueue.top.map((row) => row.id).sort(), ["approved-review", "live-review"]);
  assert.equal(overview.counts.needsVaughn, 2);
  assert.equal(overview.action.review, 2);
  assert.equal(overview.reviewQueue.closedUpstream, 2);
});

test("overview review queue hides no-finding and no-deliverable drafts and keeps counts.submitted", () => {
  const claims = [
    {
      id: "payable-review",
      status: "submitted",
      memberId: "real",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      jobId: "draft-gh-expensify-live",
      sourceJobId: "gh-expensify-live",
      submittedAt: NOW - 1000,
      grade: { score: 80, source: "model", rationale: "Confirmed a reentrancy bug in withdraw().", flags: ["reentrancy"] },
    },
    {
      id: "f75c97cf",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 2000,
      grade: { score: 80, source: "model", rationale: "Audit complete. No bugs found.", flags: ["no bugs found"] },
    },
    {
      id: "bd3664ef",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 3000,
      grade: { score: 88, source: "model", rationale: "No bugs confirmed.", flags: ["reviewed"] },
    },
    {
      id: "243ce235",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 4000,
      grade: { score: 80, source: "model", rationale: "No finding.", flags: ["no finding"] },
    },
    {
      id: "3099991c",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 5000,
      grade: { score: 85, source: "model", rationale: "Known issue only.", flags: ["known issue only"] },
    },
    {
      id: "94ba2c3a",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 6000,
      grade: { score: 10, source: "model", rationale: "The worker did not deliver.", flags: ["submission failed", "no external work"] },
    },
    {
      id: "test-no-finding",
      status: "submitted",
      memberId: "qa",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 7000,
      ev: 0,
      evBasis: "priced",
      evNote: "test_work",
      grade: { score: 80, source: "model", rationale: "No valid findings.", flags: ["no valid findings"] },
    },
  ];
  const members = [
    { id: "real", handle: "ada", status: "active" },
    { id: "qa", handle: "clanksmith_qa", status: "active" },
  ];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ members, claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.equal(overview.counts.submitted, 7);
  assert.equal(overview.reviewQueue.count, 1);
  assert.deepEqual(overview.reviewQueue.top.map((row) => row.id), ["payable-review"]);
  assert.equal(overview.counts.needsVaughn, 1);
  assert.equal(overview.action.review, 1);
  assert.equal(overview.reviewQueue.closedUpstream, 0);
  assert.equal(overview.reviewQueue.noPayableFinding, 5);
  assert.equal(overview.reviewQueue.noDeliverable, 1);
  assert.equal(claims.find((claim) => claim.id === "f75c97cf").status, "submitted");
  assert.equal(claims.find((claim) => claim.id === "94ba2c3a").status, "submitted");
  assert.equal(claims.find((claim) => claim.id === "test-no-finding").evNote, "test_work");
});

test("overview review queue hides unexecuted proposal-only drafts and keeps real work", () => {
  const claims = [
    {
      id: "genuine-review",
      status: "submitted",
      memberId: "real",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 1000,
      grade: { score: 92, source: "model", rationale: "Decision state is integrated.", flags: ["decision state integrated rather than separately labeled"] },
    },
    {
      id: "ungraded-review",
      status: "submitted",
      memberId: "real",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 2000,
    },
    {
      id: "proposal-only-review",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 3000,
      grade: { score: 40, source: "model", rationale: "Proposal only.", flags: ["proposal-only deliverable", "repository not cloned", "no tests executed"] },
    },
    {
      id: "hold-memo-review",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 4000,
      grade: { score: 15, source: "model", rationale: "Hold memo.", flags: ["Hold memo, not a submission draft", "No technical evidence supplied"] },
    },
    {
      id: "commissioned-review",
      status: "submitted",
      memberId: "real",
      commissioned: true,
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 5000,
      grade: { score: 40, source: "model", flags: ["proposal-only", "no executed tests"] },
    },
    {
      id: "hyphen-finding-review",
      status: "submitted",
      memberId: "real",
      payer: "Immunefi",
      amount: "250",
      currency: "USD",
      submittedAt: NOW - 6000,
      grade: { score: 40, source: "model", rationale: "Closed as a no-finding disposition.", flags: ["reviewed"] },
    },
  ];
  const members = [{ id: "real", handle: "ada", status: "active" }];
  const before = structuredClone(claims);
  const overview = buildGuildOverview({ members, claims, now: NOW });
  assert.deepEqual(claims, before);
  assert.equal(overview.counts.submitted, 6);
  assert.equal(overview.reviewQueue.count, 3);
  assert.deepEqual(overview.reviewQueue.top.map((row) => row.id).sort(), ["commissioned-review", "genuine-review", "ungraded-review"]);
  assert.equal(overview.counts.needsVaughn, 3);
  assert.equal(overview.action.review, 3);
  assert.equal(overview.reviewQueue.noDeliverable, 2);
  assert.equal(overview.reviewQueue.noPayableFinding, 1);
});

test("overview.liveTargets ranks live-blocked paid leads by stated reward and keeps source URLs", () => {
  const jobs = [
    {
      id: "lead-small",
      title: "Small live bounty",
      workBrief: "Read the live program page.",
      testMode: "live",
      amount: "1000",
      currency: "USD",
      payLine: "$1,000",
      programUrl: "https://hackenproof.com/programs/small",
      sourceUrl: "https://hackenproof.com/programs/small",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-unpriced",
      title: "Unpriced live site",
      workBrief: "Read the live website.",
      testMode: "live",
      sourceUrl: "https://app.example.com",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-high",
      title: "High live bounty",
      workBrief: "Read the live program page.",
      testMode: "live",
      amount: "200000",
      currency: "USD",
      payLine: "up to $200,000",
      programUrl: "https://immunefi.com/bug-bounty/high/information",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-tie-b",
      title: "Tied live bounty B",
      workBrief: "Read the live program page.",
      testMode: "live",
      amount: "50000",
      currency: "USD",
      payLine: "$50,000",
      sourceUrl: "https://bugcrowd.com/engagements/tied-b",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-tie-a",
      title: "Tied live bounty A",
      workBrief: "Read the live program page.",
      testMode: "live",
      amount: "50000",
      currency: "USD",
      payLine: "$50,000",
      programUrl: "https://immunefi.com/bug-bounty/tied-a/information",
      sourceUrl: "https://bugcrowd.com/engagements/tied-a",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-closed-live",
      title: "Closed live bounty",
      workBrief: "Read the live program page.",
      testMode: "live",
      amount: "999999",
      currency: "USD",
      programUrl: "https://immunefi.com/bug-bounty/closed/information",
      validUntil: NOW + 1000,
    },
    {
      id: "lead-local",
      title: "Local repo bounty",
      workBrief: "Fix the public repository.",
      testMode: "local",
      amount: "250",
      currency: "USD",
      sourceUrl: "https://github.com/Expensify/App/issues/1",
      validUntil: NOW + 1000,
    },
  ];
  const overview = buildGuildOverview({
    now: NOW,
    jobs,
    closedIds: ["lead-closed-live"],
  });
  assert.deepEqual(overview.liveTargets.map((row) => row.id), [
    "lead-high",
    "lead-tie-a",
    "lead-tie-b",
    "lead-small",
    "lead-unpriced",
  ]);
  const byId = Object.fromEntries(overview.liveTargets.map((row) => [row.id, row]));
  assert.equal(byId["lead-high"].url, "https://immunefi.com/bug-bounty/high/information");
  assert.equal(byId["lead-high"].amount, "200000");
  assert.equal(byId["lead-tie-a"].url, "https://immunefi.com/bug-bounty/tied-a/information");
  assert.equal(byId["lead-tie-b"].url, "https://bugcrowd.com/engagements/tied-b");
  assert.equal(byId["lead-small"].url, "https://hackenproof.com/programs/small");
  assert.equal(byId["lead-unpriced"].url, "https://app.example.com");
  assert.equal(byId["lead-unpriced"].amount, undefined);
  assert.equal(overview.counts.live, 5);
});
