import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { guildJobs, handleGuild } from "../guild.mjs";
import { emptyBook, GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { buildGuildOverview } from "./overview.mjs";
import { renderAdmin, renderClaimReview, renderDashboard } from "./pages.mjs";
import { researchCapStarts } from "./research-cap.mjs";

const origin = "https://clanksmith.com";
const rule = "rule30-periodicity";
const letters = "first-letters";
const audit = "skunkworks-audit";
const now = Date.UTC(2026, 11, 16, 12);
const workerId = crypto.randomUUID();
const paired = "gwr_" + "d".repeat(64);
const digest = text => createHash("sha256").update(text).digest("hex");
const ordinary = { id: "math-3sat-10-4-2", title: "Research batch", research: true,
  testMode: "local", workBrief: "General research", draftCompatible: true };

function fixture() {
  const state = emptyBook();
  for (const id of ["ada", "bob"]) {
    state.members.push({ id, email: id + "@example.com", handle: id, status: "active", skills: "research",
      workLimit: "continuous", allowResearch: false, workerKey: digest(id === "ada" ? paired : "other"),
      nudgeOptIn: true, payout: id + ".near", agentTokenHash: digest("agent-" + id) });
    state.sessions.push({ memberId: id, tokenHash: digest(id), expiresAt: Date.now() + 60_000 });
  }
  const desk = new GuildBook(state);
  const env = { GUILD_BOOK: desk, GUILD_FETCH: () => assert.fail("No provider calls expected") };
  const enable = (project = rule, enabled = "on", memberId = "ada") => desk.setPrizeProject({ memberId, project, enabled });
  const poll = (changes = {}) => desk.nextWork({ jobs: [], now, workerId, pairedWorker: true,
    requireWorkerId: true, draftOnly: true, memberId: "ada", ...changes });
  const form = (values, overrides = {}) => handleGuild(new Request(origin + "/guild/prize-project", {
    method: "POST", body: new URLSearchParams(values), headers: { origin, cookie: "guild_session=ada", ...overrides },
  }), env);
  const dash = (memberId = "ada") => desk.dashboard({ memberId, now, jobs: [], revealAgent: false });
  return { desk, env, enable, poll, form, dash };
}

test("a same-origin member form changes one valid project and leaves work, payment and pairing preferences alone", async () => {
  const { desk, env, form, dash } = fixture();
  const choice = { project: rule, enabled: "on" };
  const previous = structuredClone(desk.member("ada"));
  assert.deepEqual((await dash()).prizeProjects, []);
  assert.equal((await handleGuild(new Request(origin + "/guild/prize-project"), env)).status, 405);
  assert.equal((await form(choice, { cookie: "" })).status, 401);
  assert.equal((await form(choice, { origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await form(choice, { origin: "" })).status, 403);
  for (const invalid of [{}, { project: rule }, { ...choice, enabled: "yes" }, { ...choice, project: "custom" },
    { ...choice, project: "__proto__" }]) assert.equal((await form(invalid)).status, 400);
  assert.equal((await desk.setPrizeProject({ memberId: "missing", ...choice })).ok, false);
  assert.deepEqual((await dash()).prizeProjects, []);
  const response = await form({ ...choice, memberId: "bob", connection: "wrong", nudges: "off", research: "on", limit: "0" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), origin + "/guild/dashboard?notice=prize-saved#prizes");
  await Promise.all([form(choice), form({ project: letters, enabled: "on" })]);
  assert.deepEqual((await dash()).prizeProjects, [rule, letters]);
  await form({ project: rule, enabled: "off" });
  assert.deepEqual((await dash()).prizeProjects, [letters]);
  assert.deepEqual((await dash("bob")).prizeProjects, []);
  assert.deepEqual(desk.member("ada"), { ...previous, prizeProjects: [letters] });
  assert.deepEqual(desk.state.claims, []);
});

test("ordinary research consent cannot enroll a member and each project works with ordinary research off", async () => {
  const { desk, enable, poll } = fixture();
  desk.member("ada").allowResearch = true;
  assert.notEqual((await poll()).state, "assigned");
  desk.member("ada").allowResearch = false;
  for (const project of [rule, letters, audit]) {
    await enable(project);
    const next = await poll({ jobs: [ordinary] });
    assert.equal(next.state, "assigned");
    assert.ok(next.job.id.startsWith("prize-plan-" + project + "-"));
    assert.equal(next.job.research, true);
    assert.equal(next.job.experiment, undefined);
    assert.match(next.job.workBrief, { [rule]: /first mismatch/, [letters]: /blank negative controls/, [audit]: /random seeds/ }[project]);
    assert.match(next.job.workBrief, /unpaid private text plan/);
    assert.doesNotMatch(next.job.workBrief, /https?:|@example\.com|\/home\/|localhost|127\.0\.0\.1/i);
    const claim = desk.state.claims.find(c => c.id === next.claimId);
    assert.equal(claim.prizeProject, project);
    assert.equal(claim.amount, null);
    assert.equal(claim.currency, null);
    const send = { claimId: next.claimId, attemptId: next.attemptId, memberId: "ada", pairedWorker: true,
      workerId, requireIdentity: true, now: now + 1 };
    assert.equal((await desk.finishWork({ ...send, result: "short" })).code, "quality_gate");
    assert.equal((await desk.finishWork({ ...send, result: project === rule
      ? "Steps to reproduce\n1. Compare every pair at offsets 1 to 20.\n2. Stop at 1000 bits and keep the first mismatch per offset."
      : "Steps to reproduce\n1. Blind both readers to negative patches.\n2. Flag any stroke seen by only one reader for independent review." })).passedGate, true);
    await enable(project, "off");
    await enable(project);
    assert.notEqual((await poll({ now: now + 2 })).state, "assigned");
  }
  assert.equal(desk.member("ada").allowResearch, false);
  assert.equal(researchCapStarts(desk.state.claims, "ada", now + 2).length, 3);
  assert.equal((await desk.doctorStatus({ memberId: "ada", now: now + 2, jobs: [] })).work.research.used, 3);
  assert.equal(desk.state.claims.length, 3);
  assert.deepEqual(desk.state.ledger, []);
});

test("plans are member-scoped, deduplicated, and opting out stops handoffs without discarding a draft in progress", async () => {
  const { desk, enable, poll, dash } = fixture();
  await enable();
  const restarted = new GuildBook(structuredClone(desk.state));
  assert.deepEqual((await restarted.dashboard({ memberId: "ada", jobs: [], now })).prizeProjects, [rule]);
  assert.equal((await desk.doctorStatus({ memberId: "ada", jobs: [], now })).work.eligible, 1);
  assert.equal((await desk.doctorStatus({ memberId: "bob", jobs: [], now })).work.eligible, 0);
  assert.equal(desk.buildEligibility([], now).summary.total, 0);
  const [first, repeat] = await Promise.all([poll(), poll()]);
  assert.equal(first.claimId, repeat.claimId);
  assert.equal(desk.state.claims.length, 1);
  assert.deepEqual((await dash("bob")).claims, []);
  assert.deepEqual((await desk.agentView({ memberId: "bob", jobs: [], now })).jobs, []);
  assert.notEqual((await poll({ memberId: "bob" })).state, "assigned");
  await enable(rule, "on", "bob");
  const other = await poll({ memberId: "bob", workerId: "mcp", draftOnly: false, pairedWorker: false, requireWorkerId: false });
  assert.equal(other.state, "assigned");
  assert.notEqual(other.job.id, first.job.id);
  assert.equal(other.job.workBrief, first.job.workBrief);
  const send = { memberId: "ada", workerId, claimId: first.claimId, attemptId: first.attemptId, now: now + 2,
    requireIdentity: true, result: "Steps to reproduce\n1. Compare a finite prefix with a shifted copy.\n2. Record the first difference for each offset." };
  assert.equal((await desk.finishWork({ ...send, memberId: "bob" })).ok, false);
  await enable(rule, "off");
  assert.notEqual((await poll({ now: now + 1 })).state, "assigned");
  assert.equal((await desk.finishWork(send)).passedGate, true);
  assert.deepEqual((await dash("bob")).claims.map(c => c.id), [other.claimId]);
  assert.equal(desk.state.claims.length, 2);
});

test("the normal work limit, capacity, research cap, quality holds and paying jobs take precedence", async () => {
  const { desk, enable, poll } = fixture();
  const member = desk.member("ada");
  await enable();
  member.workLimit = 0;
  assert.equal((await poll()).state, "paused");
  member.workLimit = 1;
  await desk.setMemberCapacity({ memberId: "ada", maxConcurrent: 0, hoursPerWeek: 10 });
  assert.equal((await poll()).reason, "capacity_full");
  await desk.setMemberCapacity({ memberId: "ada", maxConcurrent: 1, hoursPerWeek: 10 });
  assert.equal((await poll({ catalogAvailable: false })).reason, "catalog_unavailable");
  member.draftCooldown = { [workerId]: { until: now + 1000 } };
  assert.notEqual((await poll()).state, "assigned");
  delete member.draftCooldown;
  for (let n = 0; n < RESEARCH_DAILY_CAP; n++) {
    desk.state.claims.push({ id: crypto.randomUUID(), memberId: "ada", workerId, automatic: true, claimedAt: now - 1,
      sourceJobId: "math-3sat-3-4-" + n, status: "released" });
  }
  assert.equal((await poll()).state, "daily_limit");
  member.workLimit = "continuous";
  assert.equal((await poll()).reason, "research_daily_cap");
  desk.state.claims.length = 0;
  for (let n = 0; n < 3; n++) {
    desk.state.claims.push({ id: crypto.randomUUID(), memberId: "ada", workerId, automatic: true, claimedAt: now - 1,
      sourceJobId: "lead-retry-" + n, status: "failed", failReason: "quality:no_evidence", failedAt: now - 1 });
  }
  assert.notEqual((await poll()).state, "assigned");
  desk.state.claims.length = 0;
  const paid = { id: "lead-paid", title: "Export a report", amount: "50", currency: "USD", payer: "Example",
    validUntil: now + 10000, draftCompatible: true, workBrief: "Plan a report export.", testMode: "local" };
  assert.equal((await poll({ jobs: [ordinary, paid] })).job.id, paid.id);
});

test("a paired worker can deliver a plan through the real Guild routes for unpaid owner review only", async () => {
  const { desk, env, form } = fixture();
  await form({ project: letters, enabled: "on" });
  for (const job of await guildJobs(env)) {
    assert.ok(!job.id.startsWith("prize-plan-"));
    if (!job.research) desk.state.closedJobs[job.id] = { reason: "closed", at: now };
  }
  let providerCalls = 0;
  env.GUILD_FETCH = async () => { providerCalls++; throw new Error("No provider call permitted."); };
  const call = async (action, params = {}) => {
    const response = await handleGuild(new Request(origin + "/guild/work/" + action, {
      method: "POST", headers: { authorization: "Bearer " + paired, "content-type": "application/json" },
      body: JSON.stringify({ worker_id: workerId, draft_only: true, ...params }),
    }), env);
    assert.equal(response.status, 200);
    return response.json();
  };
  const first = await call("next");
  assert.equal(first.state, "assigned");
  assert.match(first.job.id, /^prize-plan-first-letters-/);
  const { claimId } = first;
  const result = await call("finish", { claim_id: claimId, attempt_id: first.attemptId, author: "codex",
    result: "Steps to reproduce\n1. Have each reader mark strokes on the same set of synthetic patches.\n2. Compare masks before revealing controls." });
  assert.equal(result.receipt.status, "submitted");
  assert.equal(result.ownerReviewOnly, true);
  assert.equal(desk.state.claims[0].grade, undefined);
  assert.equal(providerCalls, 0);
  assert.deepEqual(await desk.autoReviewQueue(), []);
  assert.deepEqual((await desk.claimsToRegrade({})).claims, []);
  assert.equal((await desk.returnToRework({ claimId, note: "Another attempt", now: Date.now() })).ok, false);
  assert.equal((await desk.review({ claimId, decision: "accept", gross: 100, currency: "USD", now: Date.now() })).ok, false);
  assert.equal((await desk.review({ claimId, decision: "accept", now: Date.now() })).ok, true);
  assert.deepEqual(desk.state.ledger, []);
});

test("the owner queue and claim page offer only unpaid accept or reject for a volunteer plan", async () => {
  const { desk, env, enable, poll } = fixture();
  await enable();
  const { claimId, attemptId } = await poll({ revisions: true });
  const result = "Steps to reproduce\n1. Compare the first 100 bits.\n2. Mark the first mismatch for each period.";
  await desk.finishWork({ memberId: "ada", workerId, claimId, attemptId, now: now + 1,
    author: "codex", pairedWorker: true, result, requireIdentity: true });
  const state = await desk.adminState({ jobs: [], now: now + 2 });
  const [claim] = state.claims;
  const overview = buildGuildOverview({ claims: [claim, { ...claim, id: "accepted", status: "accepted" }], now: now + 2 });
  assert.equal(overview.action.review, 1);
  assert.equal(overview.action.regrade, 0);
  assert.deepEqual(overview.delivery.payers, []);
  const dash = await desk.dashboard({ memberId: "ada", jobs: [], now: now + 2, revealAgent: false });
  const memberPage = renderDashboard({ origin, dash });
  assert.equal(memberPage.split('href="/guild/dashboard#claim-' + claim.id + '"').length, 3);
  const queue = renderAdmin({ state, page: "claims" }).split('<section id="queue">')[1];
  const detail = renderClaimReview({ state, claim });
  for (const html of [queue, detail]) {
    assert.match(html, /private, unpaid plan/);
    assert.match(html, /Compare the first 100 bits/);
    assert.match(html, /name="note"/);
    assert.match(html, /name="decision" value="accept"/);
    assert.match(html, /name="decision" value="reject"/);
    assert.doesNotMatch(html, /href=""|name="(?:gross|currency)"|value="revise"|admin\/(?:regrade|rework|reopen)/);
  }
  const form = detail.split('action="/guild/admin/review">')[1].split("</form>")[0];
  const fields = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)];
  const body = new URLSearchParams(fields.map(([, key, value]) => [key, value]));
  body.set("decision", "reject");
  body.set("note", "Please include a stopping rule in future plans.");
  const response = await handleGuild(new Request(origin + "/guild/admin/review", {
    method: "POST", headers: { origin, authorization: "Bearer test-owner" }, body,
  }), { ...env, X_REVIEW_TOKEN: "test-owner" });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), origin + "/guild/admin/claims?notice=rejected");
  assert.equal(desk.state.claims[0].status, "rejected");
  assert.equal(desk.state.claims[0].note, body.get("note"));
  assert.deepEqual(desk.state.ledger, []);
});
