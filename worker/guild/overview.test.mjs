import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { renderAdmin } from "./pages.mjs";
import { RESEARCH_CAP, buildGuildOverview } from "./overview.mjs";
import { renderMarkdown } from "./markdown.mjs";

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
  assert.equal(overview.people[0].researchCap, 8);
  assert.match(overview.people[0].waiting, /taken/);
  assert.equal(overview.recent[0].score, 81);
  assert.equal(overview.recent[0].source, "heuristic");
  assert.deepEqual(overview.money.owed, [{ currency: "ETH", amount: "2" }]);
  assert.deepEqual(overview.money.paid, [{ currency: "ETH", amount: "2" }]);
  assert.equal(overview.recentLeads[0].id, "lead-closed");

  const html = renderAdmin({
    state: {
      settings: { memberBps: 8000 },
      members: [{ id: "m1", handle: "ada", email: "ada@example.com", status: "active" }],
      claims: [],
      ledger: [],
      commissions: [],
      closedJobs: [],
      overview,
    },
    notice: "",
    view: "progress",
  });
  assert.match(html, /In progress/);
  assert.match(html, /Paraloom draft/);
  assert.match(html, /worker hourly/);
  assert.match(html, /Stuck/);
  assert.match(html, /Busy for other workers/);
  assert.match(html, /next_guild_work/);
  assert.match(html, /Owed: 2 ETH/);
  assert.match(html, /Research 1 of 8/);
  assert.match(html, /Paused/);
  assert.match(html, /Imported leads: 1/);
  assert.match(html, /id="queue"/);
  assert.match(html, /Regrade all submitted|Open the review queue/);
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
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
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
  const filtered = await handleGuild(new Request("https://clanksmith.com/guild/admin?view=progress", {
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
