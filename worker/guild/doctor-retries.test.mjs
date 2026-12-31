import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";

const day = 86400000, today = Date.UTC(2026, 11, 30), now = today + day / 2, reset = today + day;
const workerId = "11111111-1111-4111-8111-111111111111";
const token = "gwr_" + "b".repeat(64);
const hash = value => createHash("sha256").update(value).digest("hex");
const commit = "a".repeat(40);
const repo = "https://github.com/example/project", issueUrl = repo + "/issues/123";
const job = {
  id: "lead-0123456789abcdef", kind: "code_bounty", title: "Fix the settings layout on small screens",
  task: "Keep the Save button visible when the settings panel is narrow.",
  workBrief: "Clone: git clone " + repo + ".git. Review the settings layout and propose a fix for the clipped Save button.",
  repo, branch: "main", issueUrl, programUrl: issueUrl, sourceUrl: issueUrl, testMode: "local",
  draftCompatible: false, open: true, validUntil: now + day * 8, payLine: "$100 USD",
};
const skipped = "Private concept text for the report that must never be included in the app." +
  "\n\nGuild Doctor checked out commit " + commit + " and supplied source excerpts. It did not run the project’s tests.";

async function fixture() {
  const book = new GuildBook();
  const member = { id: "member", status: "active", workLimit: "continuous", workerKey: hash(token) };
  book.state.members.push(member);
  const jobs = [{ ...job }];
  const poll = (at, extra) => book.nextWork({ memberId: member.id, jobs, now: at, workerId, pairedWorker: true,
    draftOnly: true, sourceDrafts: "automatic", retryRejected: true, ...extra });
  const status = (at, dayStart) => book.doctorWebStatus({ memberId: member.id, now: at, dayStart });
  const assigned = await poll(now - 60000, { retryRejected: false });
  assert.equal(assigned.state, "assigned");
  const prior = book.state.claims[0];
  Object.assign(prior, { status: "rejected", reviewedAt: now - 20000, submittedAt: now - 30000, workResult: skipped,
    note: "The draft lacks an observed local test result." });
  const check = { claimId: prior.id, commit, at: now - 1000, passed: 2 };
  return { book, member, jobs, prior, check, poll, status };
}

test("new paired poll queues one rejection, resumes a fresh lease and stops after another rejection", async () => {
  const { book, member, prior, poll, status, check } = await fixture();
  const before = structuredClone(prior);
  assert.equal((await poll(now, { retryChecks: [check] })).state, "waiting");
  let view = await status(now);
  assert.deepEqual(view.retries, { enabled: true, queued: 1, running: 0, stopped: 0 });
  assert.equal(view.jobs[0].retry.nextAt, reset);
  assert.equal(view.jobs[0].tests.preflight, true);
  assert.equal(view.jobs[0].tests.passed, 2);
  const [one, two] = await Promise.all([poll(reset), poll(reset + 1000)]);
  assert.equal(one.state, "assigned");
  assert.equal(one.retry, true);
  assert.equal(one.reworkNote, prior.note);
  assert.equal(one.claimId, two.claimId);
  assert.equal(two.retry, true);
  assert.notEqual(one.claimId, prior.id);
  assert.deepEqual(one.job.source, prior.draftSource);
  assert.equal(book.state.claims.length, 2);
  assert.deepEqual(prior, before);
  const retry = book.state.claims[1];
  assert.equal(retry.retryOf, prior.id);
  view = await status(reset + 2000);
  assert.equal(view.retries.running, 1);
  assert.equal(view.jobs.find(j => j.id === prior.id).retry.state, "running");
  assert.equal(view.startsToday, 1);
  Object.assign(retry, { status: "submitted", submittedAt: reset + 4000, workResult:
    skipped.replace("It did not run the project’s tests.", "Isolated test observation: node --test on an offline source snapshot (menu.test.js) exited 1. Runner reported 2 tests, 1 passed, 1 failed (possible setup failure). These counts alone do not establish reproduction.") });
  const sent = await status(reset + 5000);
  assert.equal(sent.jobs[0].retry.state, "submitted");
  assert.equal(sent.jobs[0].tests.failed, 1);
  assert.doesNotMatch(JSON.stringify(sent), /Private concept|menu.test.js|workerKey|retryOf|reviewBrief/);
  retry.status = "accepted";
  assert.equal((await status(reset + 6000)).jobs[0].retry.state, "accepted");
  Object.assign(retry, { status: "rejected", reviewedAt: reset + 7000 });
  assert.equal((await poll(reset + day)).state, "waiting");
  assert.equal(book.state.claims.length, 2);
  view = await status(reset + day, today);
  assert.equal(view.jobs[0].retry.state, "stopped");
  assert.equal(view.retries.stopped, 1);
  assert.equal(member.workLimit, "continuous");
});

test("respects pauses, daily limits, missing catalog, changed sources and existing claims", async () => {
  const { book, member, jobs, status, poll, prior } = await fixture();
  await poll(now);
  member.workLimit = 0;
  assert.equal((await poll(reset)).state, "paused");
  assert.equal((await status(reset)).jobs[0].retry.state, "paused");
  member.workLimit = 1;
  const other = { ...prior, id: "other", jobId: "draft-other", sourceJobId: "other", draftSource: undefined,
    status: "failed", claimedAt: reset, issueUrl: undefined, reviewBrief: "" };
  book.state.claims.push(other);
  assert.equal((await poll(reset + 1000)).state, "daily_limit");
  assert.equal((await status(reset + 1000)).jobs.find(j => j.id === prior.id).retry.nextAt, reset + day);
  member.workLimit = "continuous";
  assert.equal((await poll(reset + 2000, { catalogAvailable: false })).state, "waiting");
  jobs[0].branch = "different";
  assert.equal((await poll(reset + 3000)).state, "waiting");
  assert.equal((await status(reset + 3000)).jobs.find(j => j.id === prior.id).retry.state, "unavailable");
  jobs[0].branch = "main";
  const start = await book.doctorStart({ memberId: member.id, jobs, now: reset + 4000, mode: "worker", jobId: job.id });
  assert.equal(start.ok, true);
  assert.equal((await poll(reset + 5000)).claimId, start.claimId);
  assert.equal(book.state.claims.length, 3);
  assert.equal((await status(reset + 5000)).retries.queued, 0);
});

test("retries are prioritized within eligible work and capped across issue aliases", async () => {
  const { book, jobs, poll } = await fixture();
  await poll(now);
  const issue = repo + "/issues/42";
  const fresh = { ...job, id: "lead-aaaaaaaaaaaaaaaa", amount: "9999", currency: "USD",
    issueUrl: issue, programUrl: issue, sourceUrl: issue };
  jobs.unshift(fresh);
  assert.equal((await poll(reset)).job.id, job.id);
  Object.assign(book.state.claims.at(-1), { status: "rejected", reviewedAt: reset + 5000 });
  jobs[1] = { ...job, id: "lead-bbbbbbbbbbbbbbbb" };
  assert.equal((await poll(reset + day)).job.id, fresh.id);
});

test("preflight data has to match this worker, submission, account, time and numeric bounds", async () => {
  const { book, member, prior, poll, status, check } = await fixture();
  await poll(now, { retryChecks: [{ ...check, claimId: "other" }, { ...check, passed: 900000 }, { ...check, at: reset },
    { ...check, commit: "private" }, { ...check, at: 1 }] });
  assert.equal((await status(now)).jobs[0].tests.status, "skipped");
  assert.equal(member.doctorRetries.checks, undefined);
  prior.privateNote = true;
  const other = { ...prior, id: "secret", memberId: "another", title: "PRIVATE" };
  book.state.claims.push(other);
  await poll(now + 100, { retryChecks: [{ ...check, freeText: "PRIVATE" }, { ...check, claimId: other.id }] });
  assert.deepEqual(member.doctorRetries.checks, [check]);
  assert.doesNotMatch(JSON.stringify(await status(now + 100)), /PRIVATE|observed local test result/);
  assert.equal((await poll(reset)).reworkNote, undefined);
});

test("only an explicit paired automatic poll enables ongoing retries over HTTP", async t => {
  const { book, jobs, member, check } = await fixture();
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", () => assert.fail("no outbound requests"));
  const desk = { catalog: async () => jobs, run: (method, args) => book[method](args) };
  const env = { GUILD_DESK: { getByName: () => desk } };
  const request = async (mode, flag, issueEvidence) => {
    const r = await handleGuild(new Request("https://example.test/guild/work/next", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ worker_id: workerId, draft_only: true, source_drafts: mode,
        retry_rejected: flag, retry_checks: [check], issue_evidence: issueEvidence }),
    }), env);
    assert.equal(r.status, 200);
  };
  for (const [mode, flag] of [["automatic", "true"], ["selected", true], [undefined, true]]) {
    await request(mode, flag);
    assert.equal(member.doctorRetries, undefined);
  }
  await request("automatic", true);
  const report = await book.doctorStatus({ memberId: member.id, jobs, now, includeJobs: true });
  assert.deepEqual(report.retries, { enabled: true, queued: 1, running: 0, stopped: 0, readyNow: 1, preflights: 1 });
  book.state.claims[0].reviewBrief += requirement;
  await request("automatic", true, "focused-v1");
  const held = await book.doctorStatus({ memberId: member.id, jobs, now, includeJobs: true });
  assert.equal(held.retries.needsEvidence, 1);
  assert.equal(held.retries.readyNow, 0);
  assert.equal(held.retries.queued, 0);
  assert.equal(held.retries.focusedOnly, true);
});

test("cooldown takes precedence and a missing listing can return later", async () => {
  const { member, jobs, poll, status } = await fixture();
  await poll(now);
  member.draftCooldown = { [workerId]: { until: reset + 3600000 } };
  assert.equal((await poll(reset)).reason, "draft_cooldown");
  const held = await status(reset);
  assert.equal(held.jobs[0].retry.nextAt, reset + 3600000);
  assert.match(held.jobs[0].retry.reason, /cooldown/);
  delete member.draftCooldown;
  const at = reset + 3600000;
  await poll(at, { jobs: [] });
  assert.equal((await status(at)).jobs[0].retry.state, "unavailable");
  assert.equal((await poll(at + 1000, { jobs })).retry, true);
});

test("ordinary text drafts use the same allowance and opt-in, while private histories stay hidden", async () => {
  const { jobs, prior, poll, status } = await fixture();
  const textJob = { id: job.id, title: "Improve the menu wording", workBrief: "Write clearer labels for the menu.",
    draftCompatible: true, testMode: "local", open: true, validUntil: reset + day };
  jobs[0] = textJob;
  delete prior.draftSource;
  delete prior.issueUrl;
  Object.assign(prior, { draftCompatible: true, reviewBrief: textJob.workBrief, private: true });
  await poll(now);
  assert.equal((await status(now)).retries.queued, 0);
  delete prior.private;
  const result = await poll(reset);
  assert.equal(result.retry, true);
  assert.equal(result.job.source, undefined);
});

async function pairedFixture(t) {
  const state = await fixture();
  const { book, member, prior, jobs, poll, status } = state;
  const origin = "https://example.test";
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", () => assert.fail("No outbound requests"));
  const sessionHash = hash("browser");
  book.state.sessions.push({ memberId: member.id, tokenHash: sessionHash, expiresAt: reset + day });
  await poll(now);
  const view = await status(now);
  const version = view.jobs[0].retry.version;
  const input = { accountId: hash("guild-doctor:" + member.id), version, claimId: prior.id };
  const desk = { catalog: async () => jobs, run: (method, args) => book[method](args) };
  const env = { GUILD_DESK: { getByName: () => desk } };
  const post = (data = input, headers = {}, method = "POST") => handleGuild(new Request(origin + "/guild/app/retry", {
    method, headers: { cookie: "guild_session=browser", origin, "content-type": "application/json", ...headers },
    body: method === "POST" ? JSON.stringify(data) : undefined,
  }), env);
  return { ...state, input, post, desk, view, sessionHash };
}

test("retry now advances only the selected rejection, coalesces taps and updates both rows", async t => {
  const { book, member, prior, post, poll, status, view } = await pairedFixture(t);
  assert.equal(view.jobs[0].retry.canRetryNow, true);
  const original = structuredClone(prior);
  const responses = await Promise.all([post(), post()]);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { ok: true });
  }
  assert.equal(book.state.claims.length, 1);
  assert.equal(member.doctorRetries.requests.length, 1);
  const queued = await status(now);
  assert.equal(queued.jobs[0].retry.state, "requested");
  assert.equal(queued.jobs[0].retry.canRetryNow, undefined);
  assert.equal(queued.jobs[0].retry.nextAt, undefined);
  assert.equal(queued.retries.requested, 1);
  assert.equal(queued.startsToday, 1);
  const [one, two] = await Promise.all([poll(now + 1000), poll(now + 2000)]);
  assert.equal(one.state, "assigned");
  assert.equal(one.retry, true);
  assert.equal(one.claimId, two.claimId);
  assert.deepEqual(prior, original);
  assert.equal(member.doctorRetries.requests.length, 0);
  assert.equal((await post()).status, 409);
  const running = await status(now + 3000);
  assert.equal(running.retries.running, 1);
  assert.equal(running.startsToday, 2);
  assert(running.jobs.every(j => j.retry.state === "running" && !j.retry.canRetryNow));
  const retry = book.state.claims.at(-1);
  Object.assign(retry, { status: "submitted", submittedAt: now + 4000, workResult: skipped.replace("It did not run the project’s tests.",
    "Isolated test observation: node --test on an offline source snapshot (menu.test.js) exited 0. Runner reported 2 tests, 2 passed, 0 failed. These counts alone do not establish reproduction.") });
  const sent = await status(now + 5000);
  assert.equal(sent.jobs.find(row => row.id === prior.id).retry.tests.passed, 2);
  assert.equal(sent.jobs.find(row => row.id === prior.id).tests.status, "skipped");
  Object.assign(retry, { status: "rejected", reviewedAt: now + 6000 });
  assert.equal((await poll(reset)).state, "waiting");
  assert.equal((await poll(reset + day)).state, "waiting");
  assert.equal(book.state.claims.length, 2);
  assert.equal((await status(reset + day)).retries.stopped, 1);
});

test("retry now requires a signed-in same-origin request for the current account and rejection", async t => {
  const { input, post, book, member, jobs, sessionHash } = await pairedFixture(t);
  assert.equal((await post(input, {}, "GET")).status, 405);
  assert.equal((await post(input, { cookie: "" })).status, 401);
  assert.equal((await post(input, { origin: "https://other.test" })).status, 403);
  assert.equal((await post(input, { "content-type": "text/plain" })).status, 415);
  for (const extra of [{version:undefined}, {claimId:""}, {jobId:job.id}, {mode:"manual"}, {action:"start"}])
    assert.equal((await post({...input,...extra})).status, 400);
  for (const extra of [{version:"f".repeat(64)}, {accountId:"different"}, {claimId:"other"}])
    assert.equal((await post({...input,...extra})).status, 409);
  book.state.sessions.length = 0;
  assert.equal(await book.doctorRetryNow({ ...input, memberId:member.id, jobs, sessionHash, now }),false);
  assert.equal(book.state.claims.length, 1);
  assert.equal(member.doctorRetries.requests, undefined);
});

test("a released, unserved reservation before the rejection does not hide Retry now", async t => {
  const { book, prior, status, post, poll, member } = await pairedFixture(t);
  book.state.claims.unshift({ ...prior, id: "unused", claimedAt: now - 180000, status: "released",
    releasedAt: now - 120000, releaseReason: "unserved", note: "Released. This automatic claim was never served.",
    reviewedAt: 0, submittedAt: 0, workResult: "" });
  assert.equal((await poll(now)).state, "waiting");
  const view = await status(now);
  assert.equal(view.startsToday, 2);
  assert.equal(view.jobs.find(row => row.id === prior.id).retry.canRetryNow, true);
  assert.equal((await post()).status, 200);
  member.workLimit = 2;
  assert.equal((await poll(now + 3)).state, "daily_limit");
  member.workLimit = "continuous";
  assert.equal((await poll(now + 4)).retry, true);
  assert.equal(book.state.claims.at(-1).retryOf, prior.id);
  assert.equal((await post()).status, 409);
});

test("another same-day rejection still blocks an early retry even before the next poll", async t => {
  const { book, prior, status, post } = await pairedFixture(t);
  book.state.claims.unshift({ ...prior, id: "other", claimedAt: now - 180000, reviewedAt: now - 120000 });
  assert.equal((await status(now)).jobs[0].retry.canRetryNow, undefined);
  assert.equal((await post()).status, 409);
});

test("retry now rechecks the listing, allowance, pairing and holds at both request and pickup", async t => {
  const { input, member, jobs, post, book, poll, status, prior } = await pairedFixture(t);
  const key = member.workerKey;
  member.workerKey = hash("changed");
  assert.equal((await post()).status, 409);
  member.workerKey = key;
  for (const limit of [0,1]) {
    member.workLimit = limit;
    assert.equal((await status(now)).jobs[0].retry.canRetryNow, undefined);
    assert.equal((await post(input)).status, 409);
  }
  member.workLimit = "continuous";
  const source = jobs[0];
  for (const change of [{open:false}, {branch:"stale"}, {validUntil:now}, {draftCompatible:true,repo:"",workBrief:"Text"}]) {
    jobs[0] = {...source,...change};
    assert.equal((await post()).status,409);
  }
  jobs[0] = source;
  member.draftCooldown = { [workerId]: { until: now + 10000 } };
  assert.equal((await post()).status,409);
  delete member.draftCooldown;
  assert.equal((await post()).status,200);
  member.workLimit = 0;
  assert.equal((await poll(now + 100)).state, "paused");
  member.workLimit = 1;
  assert.equal((await poll(now + 200)).state, "daily_limit");
  member.workLimit = "continuous";
  member.draftCooldown = { [workerId]: { until: now + 10000 } };
  assert.equal((await poll(now + 300)).reason, "draft_cooldown");
  delete member.draftCooldown;
  assert.equal((await poll(now + 400, { jobs: [] })).state, "waiting");
  assert.equal((await poll(now + 500, { jobs: [{ ...source, branch: "different" }] })).state, "waiting");
  assert.equal(book.state.claims.length,1);
  assert.equal((await poll(now + 600)).retry, true);
  assert.equal(book.state.claims.at(-1).retryOf,prior.id);
});

test("picked retries follow selection order, including while busy, and use the existing daily slots", async t => {
  const { book, jobs, member, poll, status, prior, post, input } = await pairedFixture(t);
  const url = repo + "/issues/456";
  const second = { ...job, id: "lead-aaaaaaaabbbbbbbb", issueUrl: url, sourceUrl: url, programUrl: url };
  jobs.push(second);
  const other = { ...prior, id: "another-claim", sourceJobId: second.id, jobId: "draft-" + second.id,
    issueUrl: url, draftSource: { ...prior.draftSource, issueUrl: url } };
  book.state.claims.push(other);
  member.workLimit = 4;
  const view = await status(now);
  const send = c => post({ ...input, claimId: c.id, version: view.jobs.find(j => j.id === c.id).retry.version });
  assert.equal((await send(other)).status, 200);
  assert.equal((await send(prior)).status, 200);
  const queue = await status(now);
  assert.equal(queue.retries.requested, 2);
  assert.match(queue.jobs.find(j => j.id === prior.id).retry.reason, /Position 2/);
  const assigned = await poll(now + 1000);
  assert.equal(assigned.job.id, second.id);
  assert.equal((await poll(now + 2000)).claimId, assigned.claimId);
  const progress = await status(now + 2000);
  assert.equal(progress.retries.running, 1);
  assert.equal(progress.retries.requested, 1);
  assert.equal(progress.jobs.filter(j => j.retry && !j.retry.superseded).length, 2);
  Object.assign(book.state.claims.at(-1), { status: "rejected", reviewedAt: now + 3000 });
  assert.equal((await poll(now + 4000)).job.id, job.id);
  Object.assign(book.state.claims.at(-1), { status: "rejected", reviewedAt: now + 5000 });
  assert.equal((await poll(now + 6000)).state, "daily_limit");
  assert.equal((await status(now + 6000)).startsToday, 4);
  assert.equal((await poll(reset)).state, "waiting");
  assert.equal(book.state.claims.length, 4);
});

test("expiry leaves one ordinary scheduled retry and stale requests cannot target later claims", async t => {
  const { member, post, poll, status, prior, book } = await pairedFixture(t);
  assert.equal((await post()).status, 200);
  assert.equal(member.doctorRetries.requests[0].expiresAt, reset);
  assert.equal((await status(reset)).retries.requested, undefined);
  const fresh = await poll(reset);
  assert.equal(fresh.retry, true);
  assert.equal(book.state.claims.at(-1).retryOf, prior.id);
  assert.equal((await post()).status, 409);
  assert.equal(member.doctorRetries.requests.length, 0);
});

test("a later change in the listing or another claim cannot inherit an early request", async t => {
  const { book, prior, post, status, member, poll } = await pairedFixture(t);
  assert.equal((await post()).status, 200);
  book.state.claims.push({ ...prior, id:"replacement", claimedAt:now + 500, reviewedAt:now + 700 });
  assert.equal((await poll(now + 1000)).state, "waiting");
  assert.equal(member.doctorRetries.requests.length, 0);
  const view = await status(now + 1200);
  assert.equal(view.retries.requested, undefined);
  assert(!view.jobs.some(j => j.retry?.canRetryNow));
  assert.equal(book.state.claims.length,2);
});

const evidence = {issueEvidence:"focused-v1"};
const requirement = " Reproduce the problem locally. Write a private Guild write-up with what happened.";

test("focused worker holds an unproven issue before a start, preserves manual access and continues ordinary work", async () => {
  const {book,member,poll,jobs} = await fixture();
  book.state.claims.length = 0;
  jobs[0].workBrief += requirement;
  assert.equal((await poll(now, evidence)).state,"waiting");
  const listing = book.doctorListings(member,jobs,now)[0];
  assert.equal(listing.workerReady,false);
  assert.equal(listing.manualAllowed,true);
  assert.match(listing.blockedReason,/evidence/i);
  assert.equal((await book.doctorStart({memberId:member.id,jobs,jobId:job.id,mode:"worker",now})).code,"worker_blocked");
  assert.equal(book.state.claims.length,0);
  const url = repo + "/issues/778";
  jobs.push({...job,id:"lead-1234567812345678",issueUrl:url,programUrl:url,sourceUrl:url});
  assert.equal((await poll(now+1000,evidence)).job.id,jobs[1].id);
  assert.equal(book.state.claims.length,1);
});

test("a queued early request cannot override missing evidence or spend a start after midnight", async t => {
  const {book,prior,member,poll,status,post,check} = await pairedFixture(t);
  prior.note="The returned draft verifies only the request and does not reproduce the missing tax code in a locally generated CSV.";
  assert.equal((await post()).status,200);
  assert.equal(member.doctorRetries.requests.length,1);
  assert.equal((await poll(now,{...evidence,retryChecks:[check]})).state,"waiting");
  assert.equal(member.doctorRetries.requests.length,0);
  const view=await status(now);
  assert.equal(view.jobs[0].retry.state,"needs_evidence");
  assert.equal(view.jobs[0].retry.attempt,0);
  assert.equal(view.jobs[0].retry.nextAt,undefined);
  assert.equal(view.jobs[0].retry.canRetryNow,undefined);
  assert.equal(view.jobs[0].tests.coverage,"partial");
  assert.equal(view.retries.queued,0);
  assert.equal(view.retries.needsEvidence,1);
  assert.equal((await post()).status,409);
  assert.equal((await poll(reset,evidence)).state,"waiting");
  assert.equal(book.state.claims.length,1);
  assert.equal(prior.status,"rejected");
  assert.equal(member.workLimit,"continuous");
});

test("an uncovered requirement in a changed brief blocks an otherwise eligible retry", async () => {
  const {poll,status,jobs}=await fixture();
  jobs[0].workBrief += requirement;
  await poll(now,evidence);
  assert.equal((await status(now)).jobs[0].retry.state,"needs_evidence");
  assert.equal((await poll(reset,evidence)).state,"waiting");
  jobs[0].workBrief = job.workBrief;
  assert.equal((await poll(reset+2000,evidence)).retry,true);
});

test("only a paired worker can return outstanding work for missing evidence and replay safely", async () => {
  const {book, member, jobs, prior: old, poll} = await fixture();
  book.state.claims.length = 0;
  const prior = book.allocateAutomatic(member, {...jobs[0], workBrief:job.workBrief+requirement}, now-10, workerId, false, false, old.draftSource);
  prior.doctorMode = "worker";
  const handoff=await poll(now,evidence);
  assert.equal(handoff.state,"assigned");
  const args={action:"failed",reason:"needs_evidence",memberId:member.id,workerId,now:now+1,
    claimId:prior.id,version:0,pairedWorker:true,attemptId:handoff.attemptId,requireIdentity:true};
  assert.equal((await book.updateWorkerDraft({...args,pairedWorker:false})).ok,false);
  assert.equal((await book.updateWorkerDraft({...args,attemptId:"stale"})).ok,false);
  assert.equal(prior.status,"open");
  assert.equal((await book.updateWorkerDraft(args)).released,true);
  assert.equal((await book.updateWorkerDraft(args)).obsolete,true);
  assert.equal(prior.status,"released");
  assert.equal(member.draftCooldown,undefined);
});

test("a linked rejection uses the sanitized review for the new attempt and withholds private notes", async () => {
  const {book,prior,poll,status} = await fixture();
  await poll(now); await poll(reset);
  const latest = book.state.claims.at(-1);
  Object.assign(latest, {status:"rejected",reviewedAt:reset+100,note:"The app did not render the chart."});
  const original = async () => (await status(reset+200,today)).jobs.find(j=>j.id===prior.id);
  assert.equal((await original()).retry.rejection, latest.note);
  latest.notePrivate = true;
  assert.equal((await original()).retry.rejection,undefined);
  latest.notePrivate = false; latest.note = "See https://example.com for details.";
  assert.equal((await original()).retry.rejection,undefined);
});

test("an unsupported rework keeps the previous submission intact", async () => {
  const { book, prior, poll } = await fixture();
  Object.assign(prior, { status: "submitted", note: "", reviewedAt: 0, reviewBrief: prior.reviewBrief + requirement, grade: { score: 25 } });
  const saved = { submittedAt: prior.submittedAt, note: "", grade: structuredClone(prior.grade) };
  const original = prior.workResult;
  assert.equal(book.reworkClaim({ claimId: prior.id, note: "Missing local reproduction.", now: now - 1000 }).ok, true);
  prior.reworkPrior = saved;
  assert.equal((await poll(now, evidence)).state, "waiting");
  assert.equal(prior.status, "submitted");
  assert.equal(prior.workResult, original);
  assert.equal(prior.submittedAt, saved.submittedAt);
  assert.equal(book.state.claims.length, 1);
});

test("a proposal and reproduction steps can still run on a focused worker", async () => {
  const { book, jobs, poll } = await fixture();
  book.state.claims.length = 0;
  jobs[0].workBrief += " Include a local reproduction plan. Provide reproduction steps. No local reproduction required. Do not reproduce the issue locally.";
  assert.equal((await poll(now, evidence)).state, "assigned");
});

test("after upgrading, a reserved retry can release using the linked public rejection only", async () => {
  const { book, prior, poll } = await fixture();
  prior.note = "The returned draft does not reproduce the missing tax code in a locally generated CSV.";
  await poll(now);
  const old = await poll(reset);
  assert.equal(old.retry, true);
  const next = await poll(reset + 1000, evidence);
  assert.equal(next.claimId, old.claimId);
  assert.equal(next.reworkNote, prior.note);
  const args = { action: "failed", reason: "needs_evidence", memberId: prior.memberId, workerId,
    claimId: next.claimId, attemptId: next.attemptId, now: reset + 2000, pairedWorker: true, requireIdentity: true };
  prior.notePrivate = true;
  assert.equal((await book.updateWorkerDraft(args)).ok, false);
  prior.notePrivate = false;
  assert.equal((await book.updateWorkerDraft(args)).released, true);
  assert.equal(book.state.claims.at(-1).status, "released");
  assert.equal((await poll(reset + 3000, evidence)).state, "waiting");
});

test("an unsupported alias cannot cancel a pending request for the supported listing", async t => {
  const { member, post, jobs, prior, poll, status } = await pairedFixture(t);
  prior.note = "Improve the proposal. Do not include a local reproduction.";
  assert.equal((await post()).status, 200);
  jobs.push({ ...job, id: "lead-bbbbbbbbbbbbbbbb", workBrief: job.workBrief + " Please reproduce locally." });
  member.draftCooldown = { [workerId]: { until: now + 60000 } };
  assert.equal((await poll(now + 1000, evidence)).reason, "draft_cooldown");
  assert.equal(member.doctorRetries.requests.length, 1);
  assert.equal((await status(now + 2000)).jobs[0].retry.state, "waiting");
  delete member.draftCooldown;
  assert.equal((await poll(now + 3000, evidence)).job.id, job.id);
});
