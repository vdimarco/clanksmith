import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { annotateExpectedValues, claimExpectedValue, jobExpectedValues, reviewQueueSummary } from "./ev.mjs";
import { handleGuild, guildJobs } from "../guild.mjs";
import { buildGuildOverview } from "./overview.mjs";
import { renderAdmin } from "./pages.mjs";
import { isCappedResearchId } from "./proof.mjs";
import {
  PROXIMITY_LIMITS,
  exampleProximityReceipt,
  lemmaReady,
  proximityAssignable,
  proximityOverview,
  seedProximityJobs,
  verifyProximityReceipt,
} from "./proximity.mjs";

const NOW = Date.parse("2026-12-13T03:00:00.000Z");
const TOKEN = "review-secret";

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

async function member(book, email = "prox@example.com") {
  const joined = await book.upsertJoin({
    email,
    handle: email.split("@")[0],
    skills: "research",
    agent: "claude-code",
    payout: "prox.near",
    now: NOW,
  });
  const link = await book.saveLink({ memberId: joined.member.id, tokenHash: "link-" + email, expiresAt: NOW + 60_000, now: NOW });
  assert.equal(link.ok, true);
  const entered = await book.consumeLink({
    tokenHash: "link-" + email,
    sessionHash: "session-" + email,
    sessionExpires: NOW + 86_400_000,
    agentTokenHash: "agent-" + email,
    agentToken: "gld_" + email,
    now: NOW + 1,
  });
  assert.equal(entered.ok, true);
  await book.setWorkLimit({ memberId: entered.member.id, limit: "continuous", research: true, now: NOW + 2 });
  return entered.member;
}

function jsonRequest(url, { method = "GET", token = TOKEN, body } = {}) {
  const headers = { accept: "application/json" };
  if (token) headers.authorization = "Bearer " + token;
  if (body != null) headers["content-type"] = "application/json";
  return new Request(url, { method, headers, body: body == null ? undefined : JSON.stringify(body) });
}

test("proximity ids share the research cap and the seed is not offered until enabled", async () => {
  assert.equal(isCappedResearchId("prox-upper-koala-11613"), true);
  assert.equal(isCappedResearchId("draft-prox-lemma-protocol-6977"), true);
  assert.equal(isCappedResearchId("math-proof-double-add"), true);
  assert.equal(isCappedResearchId("gh-expensify-1"), false);
  assert.equal(PROXIMITY_LIMITS.files, 1000);
  assert.equal(PROXIMITY_LIMITS.perFile, 8 * 1024 * 1024);
  assert.equal(PROXIMITY_LIMITS.total, 16 * 1024 * 1024);

  const off = await guildJobs({ GUILD: memoryKv() });
  assert.equal(off.some((job) => String(job.id).startsWith("prox-")), false);
  const on = await guildJobs({ GUILD: memoryKv(), GUILD_PROXIMITY_JOBS: "true", GUILD_PROXIMITY_EV_USD: "12" });
  const prox = on.filter((job) => String(job.id).startsWith("prox-"));
  assert.equal(prox.length, seedProximityJobs().length);
  assert.equal(prox.every((job) => job.proximityEvUsd === 12), true);
  assert.equal(prox.every((job) => job.testMode === "local"), true);
});

test("offer value stays 0 until the knob is set and does not change a paid job", () => {
  const paid = {
    id: "lead-paid",
    payLine: "$100 posted reward",
    amount: "100",
    currency: "USD",
    workBrief: "Review the patch.",
  };
  const free = seedProximityJobs(0)[0];
  const mixed = jobExpectedValues([paid, free]);
  assert.equal(mixed[1].ev, 0);
  assert.equal(mixed[1].evBasis, "unpriced");
  const alone = jobExpectedValues([paid]);
  assert.equal(mixed[0].ev, alone[0].ev);
  assert.equal(mixed[0].evBasis, alone[0].evBasis);

  const priced = seedProximityJobs(12)[0];
  assert.equal(jobExpectedValues([priced])[0].ev, 12);
  assert.equal(jobExpectedValues([priced])[0].evBasis, "proximity");
  const claims = annotateExpectedValues([
    { id: "pending", status: "pending_verification", researchKind: "proximity", sourceJobId: priced.id, grade: { score: 90 } },
    { id: "verified", status: "verified", researchKind: "proximity", sourceJobId: priced.id, grade: { score: 90 } },
    { id: "paid-claim", status: "submitted", amount: "100", currency: "USD", grade: { score: 80 } },
  ], [priced]);
  assert.equal(claims[0].ev, 0);
  assert.equal(claims[1].ev, 12);
  const solo = claimExpectedValue({ id: "paid-claim", status: "submitted", amount: "100", currency: "USD", grade: { score: 80 } });
  assert.equal(claims[2].ev, solo.ev);
  assert.equal(claims[2].evBasis, solo.evBasis);
  const queue = reviewQueueSummary(claims.filter((claim) => claim.status === "submitted"));
  assert.equal(queue.totalEv, solo.ev);
  assert.equal(queue.top.some((row) => row.id === "pending" || row.id === "verified"), false);
});

test("next_guild_work serves upper, lemma, and cleanup, and holds lower-step for a verified lemma", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const jobs = seedProximityJobs(0);
  const assigned = await book.nextWork({ memberId: person.id, workerId: "box", now: NOW + 10, jobs });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, "prox-upper-koala-11613");
  assert.match(assigned.job.workBrief, /116\.13/);
  assert.match(assigned.job.workBrief, /122369/);
  assert.match(assigned.job.workBrief, /finish_guild_work/);
  assert.equal(assigned.maxResultChars > 1024 * 1024, true);

  const lowerOnly = jobs.filter((job) => job.id === "prox-lower-koala-6977");
  const other = await member(book, "other@example.com");
  const held = await book.nextWork({ memberId: other.id, workerId: "other", now: NOW + 11, jobs: lowerOnly });
  assert.equal(held.state, "waiting");
  assert.equal(lemmaReady(book.state.claims, "koala-lower"), false);
  assert.equal(proximityAssignable(lowerOnly[0], book.state.claims), false);

  const cleanup = await book.nextWork({
    memberId: other.id,
    workerId: "other",
    now: NOW + 12,
    jobs: jobs.filter((job) => job.id === "prox-cleanup-binary-lower"),
  });
  assert.equal(cleanup.state, "assigned");
  assert.equal(cleanup.job.proximityKind, "cleanup");
  assert.match(cleanup.job.workBrief, /1000 files/);

  const lemmaPerson = await member(book, "lemma@example.com");
  const lemma = await book.nextWork({
    memberId: lemmaPerson.id,
    workerId: "lemma",
    now: NOW + 13,
    jobs: jobs.filter((job) => job.id === "prox-lemma-protocol-6977"),
  });
  assert.equal(lemma.job.proximityKind, "lean-lemma");
  assert.match(lemma.job.workBrief, /69\.77/);
  assert.match(lemma.job.workBrief, /179662/);
});

test("finish stores pending_verification and a verdict pass or fail never accepts or submits externally", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const jobs = seedProximityJobs(0);
  const assigned = await book.nextWork({ memberId: person.id, workerId: "box", now: NOW + 20, jobs });
  const claimId = assigned.claimId;
  const receipt = exampleProximityReceipt(assigned.job.id);
  const sorry = JSON.stringify({
    protocol: "clanksmith-proximity-v1",
    jobId: "prox-lemma-protocol-6977",
    kind: "lean-lemma",
    files: [{ path: "Stub.lean", content: "theorem t : True := by\n  sorry\n" }],
  });
  assert.equal(verifyProximityReceipt(sorry, "prox-lemma-protocol-6977").ok, false);

  const finished = await book.finishWork({ memberId: person.id, claimId, result: receipt, now: NOW + 21, workerId: "box" });
  assert.equal(finished.ok, true);
  assert.equal(finished.pendingVerification, true);
  assert.equal(finished.status, "pending_verification");
  assert.equal(finished.sent, false);
  const stored = book.state.claims.find((row) => row.id === claimId);
  assert.equal(stored.status, "pending_verification");
  assert.notEqual(stored.status, "accepted");
  assert.equal(book.state.ledger.length, 0);
  const replay = await book.finishWork({ memberId: person.id, claimId, result: receipt, now: NOW + 22, workerId: "box" });
  assert.equal(replay.replayed, true);

  const pending = await book.listProximityPending();
  assert.equal(pending.submissions.length, 1);
  assert.equal(pending.submissions[0].kind, "upper-family-search");
  assert.equal(pending.submissions[0].files[0].path, "family.py");
  assert.match(pending.submissions[0].files[0].content, /122369/);

  const upstream = await book.recordUpstreamLink({ memberId: person.id, claimId, url: "https://example.com/pr/1", now: NOW + 23 });
  assert.equal(upstream.ok, false);

  const failed = await book.recordProximityVerdict({
    claimId,
    now: NOW + 24,
    verdict: { pass: false, reasons: ["checker rejected the count"], axioms: ["propext"], build_seconds: 3, log_excerpt: "no", bits: 116.2 },
  });
  assert.equal(failed.ok, true);
  assert.equal(failed.sent, false);
  assert.equal(failed.status, "open");
  assert.equal(stored.status, "open");
  const again = await book.nextWork({ memberId: person.id, workerId: "box", now: NOW + 25, jobs });
  assert.equal(again.claimId, claimId);
  assert.match(again.job.workBrief, /checker rejected the count/);

  const resubmit = await book.finishWork({ memberId: person.id, claimId, result: receipt, now: NOW + 26, workerId: "box" });
  assert.equal(resubmit.status, "pending_verification");
  const passed = await book.recordProximityVerdict({
    claimId,
    now: NOW + 27,
    verdict: { pass: true, reasons: [], axioms: ["propext", "Classical.choice", "Quot.sound"], build_seconds: 8, log_excerpt: "ok", bits: 116.13 },
  });
  assert.equal(passed.status, "verified");
  assert.equal(passed.sent, false);
  assert.equal(stored.status, "verified");
  assert.notEqual(stored.status, "accepted");
  assert.equal(book.state.ledger.length, 0);
  const repeat = await book.recordProximityVerdict({
    claimId,
    now: NOW + 28,
    verdict: { pass: true, reasons: [], axioms: [] },
  });
  assert.equal(repeat.replayed, true);

  const overview = buildGuildOverview({
    members: book.state.members,
    claims: annotateExpectedValues(book.state.claims, jobs),
    jobs,
    now: NOW + 29,
  });
  assert.equal(overview.proximity.verified, 1);
  assert.equal(overview.proximity.claimEv, 0);
  assert.equal(overview.proximity.offerEv, 0);
  assert.equal(overview.reviewQueue.totalEv, 0);
  const html = renderAdmin({ state: { members: [], claims: [], ledger: [], overview }, notice: "" });
  assert.match(html, /Proximity Prize/);
  assert.match(html, /Offer total 0 USD/);

  book.state.claims.push({
    id: "lemma-verified",
    memberId: person.id,
    sourceJobId: "prox-lemma-protocol-6977",
    jobId: "draft-prox-lemma-protocol-6977",
    status: "verified",
    automatic: true,
    researchKind: "proximity",
    proximityKind: "lean-lemma",
    proximity: { kind: "lean-lemma", track: "koala-lower" },
    claimedAt: NOW,
  });
  const third = await member(book, "tree@example.com");
  const tree = await book.nextWork({
    memberId: third.id,
    workerId: "tree",
    now: NOW + 30,
    jobs: jobs.filter((job) => job.id === "prox-lower-koala-6977"),
  });
  assert.equal(tree.state, "assigned");
  assert.equal(tree.job.id, "prox-lower-koala-6977");
  assert.match(tree.job.workBrief, /6977 174 553/);
});

test("eight proximity starts fill the shared research cap", async () => {
  const book = new GuildBook();
  const person = await member(book);
  for (let i = 0; i < RESEARCH_DAILY_CAP; i += 1) {
    book.state.claims.push({
      id: "cap-" + i,
      memberId: person.id,
      automatic: true,
      status: "verified",
      sourceJobId: "prox-upper-koala-suffix",
      jobId: "draft-prox-upper-koala-suffix",
      claimedAt: NOW,
      researchKind: "proximity",
    });
  }
  const waiting = await book.nextWork({
    memberId: person.id,
    workerId: "box",
    now: NOW + 5,
    jobs: [...seedProximityJobs(0), { id: "math-3sat-6-18-1", title: "3-SAT", research: true, workBrief: "Run the trial.", payLine: "Unpaid", amount: "", currency: "" }],
  });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.reason, "research_daily_cap");
});

test("verdict and pending routes require the admin bearer and the seed flag is owner-only", async () => {
  const book = new GuildBook();
  const kv = memoryKv();
  const env = { GUILD_BOOK: book, GUILD: kv, X_REVIEW_TOKEN: TOKEN };
  const closed = { GUILD_BOOK: book, GUILD: kv };
  const pendingUrl = "https://clanksmith.com/guild/admin/proximity/pending";
  const verdictUrl = "https://clanksmith.com/guild/admin/proximity/verdict";
  const seedUrl = "https://clanksmith.com/guild/admin/proximity-seed";

  assert.equal((await handleGuild(jsonRequest(pendingUrl, { token: "" }), env)).status, 401);
  assert.equal((await handleGuild(jsonRequest(pendingUrl, { token: "nope" }), env)).status, 401);
  assert.equal((await handleGuild(jsonRequest(pendingUrl), closed)).status, 404);
  const empty = await handleGuild(jsonRequest(pendingUrl), env);
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { ok: true, sent: false, submissions: [] });

  const denied = await handleGuild(jsonRequest(verdictUrl, { method: "POST", token: "", body: { claimId: "x", pass: true, reasons: [] } }), env);
  assert.equal(denied.status, 401);
  const missing = await handleGuild(jsonRequest(verdictUrl, { method: "POST", body: { claimId: "missing", pass: true, reasons: [] } }), env);
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).sent, false);

  const unauthSeed = await handleGuild(jsonRequest(seedUrl, { method: "POST", token: "" }), env);
  assert.equal(unauthSeed.status, 401);
  assert.equal(await kv.get("guild:proximity:seeded"), null);
  const seeded = await handleGuild(jsonRequest(seedUrl, { method: "POST" }), env);
  assert.equal(seeded.status, 200);
  const seedBody = await seeded.json();
  assert.equal(seedBody.ok, true);
  assert.equal(seedBody.sent, false);
  assert.equal(seedBody.evUsd, 0);
  assert.equal(seedBody.jobs.some((job) => job.id === "prox-upper-koala-11613" && job.kind === "upper-family-search"), true);
  assert.equal(seedBody.jobs.some((job) => job.kind === "lower-step" && job.offered === false), true);
  const catalog = await guildJobs(env);
  assert.equal(catalog.some((job) => job.id === "prox-lemma-alpha-disc-6418"), true);
  const view = proximityOverview({ jobs: catalog.filter((job) => String(job.id).startsWith("prox-")), claims: [] });
  assert.equal(view.seeded, true);
  assert.equal(view.offerEv, 0);
  assert.equal(view.knobUsd, 0);
});
