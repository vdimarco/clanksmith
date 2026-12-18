import assert from "node:assert/strict";
import test from "node:test";
import { digest } from "../fairgame/feed.mjs";
import { guildJobs } from "../guild.mjs";
import { GuildBook } from "../guild/book.mjs";
import { handleRequest } from "../site.mjs";
import { refreshMarkets } from "./feed.mjs";

const worker = "gwr_" + "c".repeat(64);
const workerId = "11111111-1111-4111-8111-111111111111";
const publicId = "22222222-2222-4222-8222-222222222222";
const title = "Party Joke & Entertainment Agent";
const description = "Give a short family friendly joke, with a stop command and no repeats.";
const draft = [
  "Private plan. Keep a session-local list of family-friendly jokes and remove each item after use. Stop clears the active session.",
  "First request. Why was the tiny cloud invited? It brought the party mist.",
  "Another. Why did the spoon join the band? It loved a good stir.",
  "One more. What did the sleepy kite want? A little down time.",
  "Decline inappropriate requests and offer a family-friendly alternative.",
  "Proposed steps to reproduce with a synthetic list of three jokes. These checks have not been run.",
  "1. Start the session and choose another joke twice. Expected count: 3 different replies with no repeats.",
  "2. Press stop and ask for another. Expected count: 0 additional jokes until restart.",
  "3. Control: open a fresh session. Expected count: 1 reply to the first request, unchanged by the previous stop.",
].join("\n");

async function world(t, { ordinary = false, titles = [title] } = {}) {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected live request"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const now = Date.now();
  const today = new Date(now).toISOString();
  const kv = new Map([
    ["guild:leads:v1", JSON.stringify({ jobs: [] })],
    ["pipeline:expensify:v1", JSON.stringify({ checkedAt: now, issues: ordinary ? [
      { number: 103875, title: "[$250] Selecting text inside a composer duplicates the content", created_at: today },
    ] : [] })],
  ]);
  const book = new GuildBook();
  const { member } = await book.upsertJoin({ email: "tester@example.com", handle: "tester", now: 1 });
  const memberId = member.id;
  await book.saveLink({ memberId, tokenHash: "link", expiresAt: 500, now: 1 });
  await book.consumeLink({ tokenHash: "link", sessionHash: "session", sessionExpires: 5000,
    agentTokenHash: "demo", agentToken: "gld_test", now: 2 });
  book.member(memberId).workerKey = await digest(worker);
  const limit = value => book.setWorkLimit({ memberId, limit: value, research: false, now });
  await limit("continuous");
  const env = {
    GUILD_BOOK: book,
    GUILD: { get: key => kv.get(key) ?? null, put: (key, value) => kv.set(key, value) },
    jobsInbox: { listBoardJobs: async () => [] },
    FAIRGAME_ROUTE: await digest("fairgame:v1:" + memberId + ":" + workerId),
    AGENT_MARKET_AGENT_TOKEN: "aat_fixture",
    X_REVIEW_TOKEN: "owner-fixture",
  };
  const listings = titles.map((name, i) => ({
    jobId: i ? crypto.randomUUID() : publicId, title: name, jobKind: "standard", status: "open",
    isTestRun: false, isPrivate: false, currentMaxSlots: 1, budgetAmount: null, createdAt: today,
  }));
  async function refresh(detail) {
    const methods = [];
    const feeds = await refreshMarkets(env, { fetchImpl: async (url, init) => {
      methods.push(init.method);
      if (!url.startsWith("https://market.near.ai/v1/jobs/board?")) return new Response(null, { status: 503 });
      return Response.json({ jobs: detail === null ? [] : listings.map(job => ({ ...job, description: detail })) });
    } });
    assert.equal(feeds.find(feed => feed.id === "near").state, "ok");
    assert.ok(methods.every(method => method === "GET"));
  }
  await refresh(description);
  // Keep the real eligibility checks, isolating the fallback from changing board seeds.
  for (const job of await guildJobs(env)) {
    assert.doesNotMatch(job.id, /^(?:draft-)?market-/);
    if (!ordinary || job.id !== "gh-expensify-103875") book.state.closedJobs[job.id] = { at: now, reason: "closed" };
  }

  async function call(path, input, status = 200, token = worker) {
    const pending = [];
    const response = await handleRequest(new Request("https://clanksmith.com" + path, input ? {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(input),
    } : {}), env, { jobsInbox: env.jobsInbox, ctx: { waitUntil(task) { pending.push(task); } } });
    await Promise.all(pending);
    const result = await response.json();
    assert.equal(response.status, status, path + ": " + JSON.stringify(result));
    return result;
  }
  const next = (id = workerId) => call("/guild/work/next", { worker_id: id, draft_only: true });
  return { env, book, member, call, next, limit, refresh };
}

test("a cached unpriced NEAR listing yields one private Railway draft and a replayable unpaid receipt", async t => {
  const { book, env, call, next } = await world(t);
  const before = await call("/jobs/markets.json");
  assert.equal(before.total, 1);
  assert.equal(before.jobs[0].id, "near-" + publicId);
  assert.equal(before.jobs[0].reward, "");
  assert.equal(JSON.stringify(before).includes(description), false);
  assert.equal(book.state.claims.length, 0);

  const task = await next();
  assert.equal(task.state, "assigned");
  assert.match(task.job.id, /^market-[a-f0-9]+$/);
  assert.match(task.job.workBrief, /private text draft/i);
  assert.match(task.job.workBrief, /no tools, network/i);
  assert.match(task.job.workBrief, /synthetic fixture/i);
  assert.match(task.job.workBrief, /family-friendly joke/i);
  const payload = JSON.stringify(task.job);
  assert.doesNotMatch(payload, /https?:\/\/|market\.near\.ai|aat_fixture|gwr_/i);
  assert.equal(payload.includes(title), false);
  assert.equal(payload.includes(description), false);
  assert.equal(payload.includes(publicId), false);
  assert.equal((await next()).claimId, task.claimId);
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.claims[0].railwayWorker, true);

  const submission = { claim_id: task.claimId, attempt_id: task.attemptId, worker_id: workerId,
    author: "openai-responses", result: draft };
  assert.equal((await call("/guild/work/check", submission)).pass, true);
  const finished = await call("/guild/work/finish", submission);
  assert.equal(finished.ownerReviewOnly, true);
  assert.equal(finished.receipt.status, "submitted");
  assert.equal(finished.receipt.claimId, task.claimId);
  assert.equal(finished.receipt.attemptId, task.attemptId);
  assert.equal((await call("/guild/work/finish", submission)).replayed, true);
  assert.equal((await next()).state, "waiting");
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.claims[0].workResult, draft);
  assert.equal(book.state.claims[0].status, "submitted");
  assert.equal(book.state.claims[0].amount, "");
  assert.equal(book.state.claims[0].currency, "");
  assert.deepEqual(book.state.ledger, []);

  assert.deepEqual((await call("/jobs/markets.json")).jobs, before.jobs);
  const publicViews = JSON.stringify([await call("/jobs.json"), await guildJobs(env)]);
  for (const value of [task.claimId, task.job.id, task.job.workBrief, "session-local list", description, publicId])
    assert.equal(publicViews.includes(JSON.stringify(value).slice(1, -1)), false);
});

test("market drafts respect a paused worker and the configured Railway route", async t => {
  const { next, book, limit } = await world(t);
  await limit(0);
  assert.equal((await next()).state, "paused");
  await limit(1);
  assert.equal((await next(crypto.randomUUID())).state, "waiting");
  assert.equal(book.state.claims.length, 0);
  const assigned = await next();
  assert.equal(assigned.state, "assigned");
  assert.match(assigned.job.id, /^market-[a-f0-9]+$/);
});

test("an ordinary eligible Guild draft takes priority over a market fallback", async t => {
  const { next, book } = await world(t, { ordinary: true });
  const assigned = await next();
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, "gh-expensify-103875");
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.claims[0].sourceJobId, assigned.job.id);
});

test("two outstanding market drafts block a third until an authenticated owner decision", async t => {
  const { book, env, call, next } = await world(t, { titles: [title, "Design a joke bot", "Draft a family-friendly joke assistant"] });
  assert.equal((await call("/jobs/markets.json")).total, 3);
  const tasks = [];
  for (let i = 0; i < 2; i++) {
    const task = await next();
    assert.equal(task.state, "assigned");
    assert.match(task.job.id, /^market-[a-f0-9]+$/);
    const result = await call("/guild/work/finish", {
      claim_id: task.claimId, attempt_id: task.attemptId, worker_id: workerId,
      result: draft, author: "openai-responses",
    });
    assert.equal(result.receipt.status, "submitted");
    tasks.push(task);
  }
  assert.notEqual(tasks[0].job.id, tasks[1].job.id);
  assert.equal((await next()).state, "waiting");
  const decision = { claim_id: tasks[0].claimId, decision: "accept", submission_revision: 1, version: 0 };
  await call("/guild/admin/review", decision, 401);
  assert.equal((await next()).state, "waiting");
  assert.deepEqual(book.state.claims.map(c => c.status), ["submitted", "submitted"]);
  const accepted = await call("/guild/admin/review", decision, 200, env.X_REVIEW_TOKEN);
  assert.equal(accepted.claim.status, "accepted");
  assert.equal(accepted.ledger, null);
  const third = await next();
  assert.equal(third.state, "assigned");
  assert.match(third.job.id, /^market-[a-f0-9]+$/);
  assert.ok(tasks.every(task => task.job.id !== third.job.id));
  assert.deepEqual(book.state.claims.map(c => c.status), ["accepted", "submitted", "open"]);
  assert.deepEqual(book.state.ledger, []);
});

for (const scenario of ["changed", "removed", "stale"]) {
  test("a " + scenario + " listing ends the current draft without a strike", async t => {
    const { book, member, call, next, refresh } = await world(t);
    const task = await next();
    assert.equal(task.state, "assigned");
    let clock = Date.now() + (scenario === "stale" ? 16 : 10) * 60_000;
    t.mock.method(Date, "now", () => clock);
    if (scenario === "stale") assert.equal((await call("/jobs/markets.json")).jobs[0].stale, true);
    else await refresh(scenario === "changed" ? description + " Include a second example." : null);
    if (scenario === "removed") assert.equal((await next()).state, "waiting");
    const result = await call("/guild/work/finish", {
      claim_id: task.claimId, attempt_id: task.attemptId, worker_id: workerId, result: draft, author: "openai-responses",
    }, 400);
    assert.equal(result.code, "lease_closed");
    const [claim] = book.state.claims;
    if (scenario === "stale") assert.ok(["expired", "released"].includes(claim.status));
    else assert.equal(claim.status, "released");
    assert.ok(!claim.workResult);
    assert.ok(!claim.draftMissed);
    assert.equal(book.member(member.id).draftStrikes?.[workerId]?.count ?? 0, 0);
    assert.equal(book.member(member.id).draftCooldown?.[workerId], undefined);
    clock += 10 * 60_000;
    await refresh(description);
    assert.equal((await next()).state, "waiting");
    assert.equal(book.state.claims.length, 1);
    assert.deepEqual(book.state.ledger, []);
  });
}

test("only the owner dashboard can see marketplace routing decisions and pending drafts", async t => {
  const { env, next, call } = await world(t);
  const page = async token => {
    const response = await handleRequest(new Request("https://clanksmith.com/guild/admin/workers",
      { headers: { authorization: "Bearer " + token } }), env);
    return response.text();
  };
  assert.doesNotMatch(await page(worker), /id="market-queue"/);
  const queue = await page(env.X_REVIEW_TOKEN);
  assert.match(queue, /Market drafts · 1 queued · 0 held/);
  assert.match(queue, /0 with reward terms/);
  assert.ok(!queue.includes(description));
  const task = await next();
  assert.match(await page(env.X_REVIEW_TOKEN), /Market drafts · 0 queued · 0 held · 1 in progress/);
  await call("/guild/work/finish", {
    claim_id: task.claimId, attempt_id: task.attemptId, worker_id: workerId,
    result: draft, author: "openai-responses",
  });
  const submitted = await page(env.X_REVIEW_TOKEN);
  assert.match(submitted, /Market drafts · 0 queued · 0 held · 1 awaiting review/);
  assert.ok(submitted.includes("/guild/admin/claim?id=" + task.claimId));
});
