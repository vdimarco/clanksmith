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
  const request = async (mode, flag) => {
    const r = await handleGuild(new Request("https://example.test/guild/work/next", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ worker_id: workerId, draft_only: true, source_drafts: mode,
        retry_rejected: flag, retry_checks: [check] }),
    }), env);
    assert.equal(r.status, 200);
  };
  for (const [mode, flag] of [["automatic", "true"], ["selected", true], [undefined, true]]) {
    await request(mode, flag);
    assert.equal(member.doctorRetries, undefined);
  }
  await request("automatic", true);
  const report = await book.doctorStatus({ memberId: member.id, jobs, now, includeJobs: true });
  assert.deepEqual(report.retries, { enabled: true, queued: 1, running: 0, stopped: 0, preflights: 1 });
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
