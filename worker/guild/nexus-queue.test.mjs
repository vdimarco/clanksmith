import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, emptyBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { runNexusBatch } from "./nexus-queue.mjs";

const now = Date.now();
const origin = "https://clanksmith.com";
const endpoint = origin + "/guild/admin/nexus";
const example = {
  fit: 36, evidence: 38, clarity: 16, recommendation: "ready_for_review",
  reason: "The proposed check includes both a control and a pass condition.", next: "none",
};
const model = "fixture-reviewer";
const result = { ...example, score: 90, model, costUSD: 0.001 };

function fixture(extra = []) {
  const state = emptyBook();
  state.members.push({ id: "one", handle: "Person", email: "ignored@example.org", status: "active", workLimit: 2 });
  const draft = {
    memberId: "one", id: "current", title: "Never generate a brief from this title", status: "submitted",
    jobId: "example", reviewBrief: "Write a proposal with a control, no tests required.",
    workResult: "A proposed test with a control and a pass condition.",
    grade: { score: 75, source: "model", model: "original-model", rationale: "First opinion." },
    submittedAt: now - 100, submissionRevision: 1, versions: [{ result: "Old result." }],
    autoReview: { action: "hold" }, reviewQueued: true, note: "Do not send this private note.",
  };
  state.claims.push(draft, ...extra.map((row,i) => ({ ...draft, id: "extra-" + i, ...row })));
  const book = new GuildBook(state);
  const calls = [], wakeups = [];
  const env = { GUILD_BOOK: book, GUILD_NEXUS_KEY: "test-only", X_REVIEW_TOKEN: "owner",
    GUILD_FETCH: async (url, init) => {
      calls.push(JSON.parse(JSON.parse(init.body).messages[1].content));
      return Response.json({ model, usage: { cost: result.costUSD }, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(example) } }] });
    } };
  const run = (at = now) => runNexusBatch(book, env, ms => wakeups.push(ms), () => at);
  const request = (method = "GET", headers = { authorization: "Bearer owner" }, body) =>
    handleGuild(new Request(endpoint, { method, headers, body }), env);
  return { book, env, calls, wakeups, run, request };
}

test("owner POST alone queues submitted drafts, without changing other Guild state", async () => {
  const { request, book, calls, run, env } = fixture([
    { status: "accepted" }, { status: "open" }, { status: "rejected" }, { workResult: "" },
    { prizeProject: "first-letters" }, { practice: true }, { kind: "practice" }, { researchKind: "proximity" },
    { reviewBrief: " " }, { reviewBrief: undefined, sourceJobId: "gh-expensify-1" },
  ]);
  const before = structuredClone(book.state);
  assert.equal((await request("POST", {})).status, 401);
  assert.equal((await request("POST", { authorization: "Bearer no" })).status, 401);
  assert.equal((await request("DELETE")).status, 405);
  const login = await handleGuild(new Request(origin + "/guild/admin/login", {
    method: "POST", headers: { origin }, body: new URLSearchParams({ token: "owner" }),
  }), env);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await request("POST", { origin:"https://example.org", cookie })).status, 403);
  env.GUILD_NEXUS_KEY = "";
  assert.equal((await request("POST")).status, 503);
  env.GUILD_NEXUS_KEY = "test-only";
  const read = await request();
  assert.equal(read.headers.get("cache-control"), "no-store");
  assert.doesNotMatch(await read.text(), /test-only|example.org|First opinion|Write a proposal/);
  assert.deepEqual(book.state, before);
  const res = await request("POST", { origin, cookie }, new URLSearchParams({ brief: "Forged", draft: "Override" }));
  assert.equal(res.status,303);
  assert.equal(res.headers.get("location"), endpoint);
  const status = await book.nexusStatus();
  assert.equal(status.queued,1);
  assert.equal(status.missing_brief,2);
  assert.equal(status.private,4);
  assert.match(await (await request()).text(), /http-equiv="refresh"/);
  await run(Date.now());
  assert.deepEqual(calls, [{ brief: before.claims[0].reviewBrief, draft: before.claims[0].workResult }]);
  const after = structuredClone(book.state);
  assert.equal(after.claims[0].nexusReview.score,90);
  delete after.claims[0].nexusReview;
  assert.deepEqual(after, before);
  const page = await (await request()).text();
  assert.match(page, /1 pairs? of scores · 1 at least 15 points apart/);
  assert.doesNotMatch(page, /http-equiv="refresh"/);
  assert.equal((await book.enqueueNexus({now})).queued,0);
  await run();
  assert.equal(calls.length,1);
});

test("owner and signed-in dashboards see only current assessments and refresh when scores arrive", async () => {
  const { book, run } = fixture([{grade:{score:76}}, {proof:{kernel:"pending"}, grade:{score:15,source:"verified"}}]);
  const status = () => book.dashboardActivity({memberId:"one",now});
  const signal = await status();
  const initial = await book.workerOverview({ now, activityOnly: true });
  await book.enqueueNexus({now});
  await run();
  assert.notDeepEqual(await status(),signal);
  assert.notDeepEqual(await book.workerOverview({ now, activityOnly:true }),initial);
  const owner = await book.workerOverview({now});
  assert.equal(owner.claims[0].grade.model,"original-model");
  assert.equal(owner.claims[0].nexus.score,90);
  assert.equal(owner.claims[0].reviewBrief,book.state.claims[0].reviewBrief);
  assert.equal((await book.nexusStatus()).disagreements,2);
  const dash = await book.dashboard({memberId:"one",now,jobs:[]});
  assert.equal(dash.claims[0].nexus.reason,example.reason);
  assert.doesNotMatch(JSON.stringify(dash.claims), /nexusReview|costUSD|lease|test-only/);
  book.state.claims[0].status = "accepted";
  assert.equal((await book.workerOverview({now})).claims[0].nexus.score,90);
  book.state.claims[0].workResult = "different";
  assert.equal((await book.workerOverview({now})).claims[0].nexus,undefined);
  assert.equal((await book.dashboard({memberId:"one",now,jobs:[]})).claims[0].nexus,undefined);
});

test("concurrent requests share one lease per revision and a changed submission cannot receive an old score", async () => {
  const {book} = fixture([{}, {}, {}, {}]);
  await Promise.all([book.enqueueNexus({now}),book.enqueueNexus({now})]);
  const reserve = () => book.reserveNexus({now});
  const [a,b] = await Promise.all([reserve(),reserve()]);
  assert.equal(a.tasks.length,3);
  assert.equal(b.tasks.length,2);
  assert.equal(new Set([...a.tasks,...b.tasks].map(t=>t.id)).size,5);
  assert.equal((await reserve()).tasks.length,0);
  book.state.claims[0].workResult = "new work";
  book.state.claims[1].reviewBrief = "updated instructions";
  book.state.claims[2].submissionRevision++;
  book.state.claims[3].status = "rejected";
  for (const t of [...a.tasks,b.tasks[0]]) assert.equal(await book.finishNexus({...t,result,now}),false);
  const replacement = await book.reserveNexus({now: now+100000});
  assert.equal(replacement.tasks.length,1);
  assert.equal(await book.finishNexus({...b.tasks[1],result,now}),false);
  assert.equal(await book.finishNexus({...replacement.tasks[0],result,now}),true);
  assert.equal((await book.nexusStatus()).complete,1);
});

test("a batch drains after a restart and retries only failed inputs, with a bounded attempt count", async () => {
  const {book,env,run,wakeups} = fixture([{}, {}, {}, { workResult:"Bearer secretfixture" }]);
  let calls = 0;
  const ok = env.GUILD_FETCH;
  env.GUILD_FETCH = (...args) => { calls++; return calls <= 2 ? new Response("",{status:429}) : ok(...args); };
  await book.enqueueNexus({now});
  await run();
  await run(wakeups.at(-1));
  const saved = new GuildBook(structuredClone(book.state));
  const resume = t=>runNexusBatch(saved,env,ms=>wakeups.push(ms),()=>t);
  await resume(now+1000);
  assert.equal(wakeups.at(-1),now+12000);
  env.GUILD_FETCH = async()=>{calls++;return new Response("",{status:500});};
  await resume(now+13000);
  assert.equal(calls,6);
  const status = await saved.nexusStatus();
  assert.equal(status.complete,2);
  assert.equal(status.unavailable,2);
  assert.equal(status.restricted,1);
  assert.equal(status.running + status.queued,0);
  assert.equal((await saved.enqueueNexus({now:now+18000})).queued,2);
});

test("a manually claimed board draft retains the brief the worker received even after a listing edit", async () => {
  const { book, run, calls } = fixture();
  book.state.claims.length = 0;
  const memberId = "one";
  const job = { id: "board-example", title: "Invoice layout", draftCompatible: true,
    workBrief: "Compare two invoice layouts on a narrow screen.", url: "/jobs/board-example" };
  const { claim } = await book.claim({ memberId, job, now });
  const get = (workBrief, when) => book.nextWork({ memberId, now: when, draftOnly: true, jobs: [{ ...job, workBrief }] });
  const first = await get(job.workBrief, now + 1);
  assert.equal(first.claimId, claim.id);
  assert.equal(first.job.workBrief, job.workBrief);
  await get("A later listing", now + 2);
  const draft = "In InvoicePanel.tsx the total is clipped at 320px but visible at 820px. Expected result: the total remains visible at both widths.";
  const submitted = await book.finishWork({ memberId, claimId: claim.id, result: draft, now: now + 3 });
  assert.equal(submitted.ok, true, submitted.error);
  assert.equal(book.state.claims[0].reviewBrief, undefined);
  const owner = await book.workerOverview({ now: now + 4 });
  assert.equal(owner.claims[0].reviewBrief, first.job.workBrief);
  assert.equal((await book.enqueueNexus({now})).queued, 1);
  await run();
  assert.deepEqual(calls, [{ brief: first.job.workBrief, draft }]);
});

test("titles and later rework notes cannot fill a missing original assignment", async () => {
  for (const rework of [false, true]) {
    const { book } = fixture();
    book.state.claims.length = 0;
    const job = { id: "board-title", title: "Invoice layout", draftCompatible: true,
      workBrief: rework ? "New instructions" : "Invoice layout", url: "/jobs/board-title" };
    const memberId = "one";
    await book.claim({ memberId, job, now });
    if (rework) book.state.claims[0].note = "Rework details for the worker only.";
    const handed = await book.nextWork({ memberId, now: now + 1, draftOnly: true, jobs: [job] });
    assert.equal(handed.state, "assigned");
    assert.equal(book.state.claims[0].boardBrief, undefined);
  }
});

test("practice, prize and private research remain outside both reviewers, including historical data", async () => {
  const { book } = fixture([{ practice: true }, { kind: "practice" }, { prizeProject: "first-letters" }, { researchKind: "proximity" }]);
  book.state.claims.shift();
  for (const c of book.state.claims) {
    delete c.autoReview;
    delete c.reviewQueued;
    assert.equal((await book.claimsToRegrade({ claimId: c.id })).ok, false);
  }
  assert.deepEqual((await book.claimsToRegrade({})).claims, []);
  assert.deepEqual(await book.autoReviewQueue({}), []);
  assert.equal((await book.enqueueNexus({ now })).queued, 0);
});
