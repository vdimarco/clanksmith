import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { renderAdmin } from "./pages.mjs";
import { RESEARCH_CAP, buildGuildOverview } from "./overview.mjs";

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
