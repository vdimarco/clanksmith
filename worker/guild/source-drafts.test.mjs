import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { GuildBook, STALE_HOLDER_MS } from "./book.mjs";

const workerId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const workerToken = "gwr_" + "a".repeat(64);
const doctorToken = "gld_doctor-test";
const hash = value => createHash("sha256").update(value).digest("hex");
const repo = "https://github.com/example/project";
const issueUrl = repo + "/issues/123";
const source = { kind: "issue", repo, ref: "main", issueUrl };

function fixture(now = Date.UTC(2026, 11, 28, 12)) {
  const book = new GuildBook();
  const member = { id: "ada", status: "active", workLimit: "continuous", workerKey: hash(workerToken),
    agentTokenHash: hash(doctorToken) };
  book.state.members.push(member);
  const job = {
    id: "lead-0123456789abcdef", kind: "code_bounty", title: "Fix the settings layout on small screens",
    task: "Keep the Save button visible when the settings panel is narrow.",
    workBrief: "Clone: git clone " + repo + ".git. Review the settings layout and propose a fix for the clipped Save button.",
    repo, branch: "main", issueUrl, programUrl: issueUrl, sourceUrl: issueUrl, testMode: "local",
    draftCompatible: false, open: true, validUntil: now + 86400000, payLine: "$100 USD",
  };
  const jobs = [job];
  const base = { memberId: member.id, jobs, now };
  const poll = (sourceDrafts, extra) => book.nextWork({
    ...base, workerId, pairedWorker: true, draftOnly: true, sourceDrafts, ...extra,
  });
  const start = (extra = {}) => book.doctorStart({ ...base, jobId: job.id, mode: "worker", ...extra });
  const row = (at = now) => book.doctorJobBoard(member.id, jobs, at).open.find(item => item.id === job.id);
  return { book, member, now, job, jobs, poll, start, row };
}

test("only a paired worker with automatic source drafts opts into unattended checkout", async () => {
  for (const mode of [undefined, "selected", "invalid", true]) {
    const { book, poll } = fixture();
    assert.equal((await poll(mode, { tools: ["git"] })).state, "waiting");
    assert.equal(book.state.claims.length, 0);
  }
  const { book, job, poll } = fixture();
  assert.equal((await poll("automatic", { pairedWorker: false })).state, "waiting");
  assert.equal(book.state.claims.length, 0);
  const result = await poll("automatic");
  assert.equal(result.state, "assigned");
  assert.equal(result.job.id, job.id);
  assert.deepEqual(result.job.source, source);
  assert.equal(book.state.claims.length, 1);
  assert.equal(book.state.claims[0].automatic, true);
  assert.equal(book.state.claims[0].workerId, workerId);
});

test("the HTTP source_drafts flag is paired-only and selected pickup requires a Doctor reservation", async t => {
  const outbound = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected network request"));
  const { book, jobs, job } = fixture(Date.now());
  const desk = { catalog: async () => jobs, run: (method, args) => book[method](args) };
  const env = { GUILD_DESK: { getByName: () => desk } };
  const request = async (path, token, data) => {
    const response = await handleGuild(new Request("https://clanksmith.com/guild/" + path, {
      method: data ? "POST" : "GET",
      headers: { authorization: "Bearer " + token, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(data),
    }), env);
    assert.equal(response.status, 200);
    return response.json();
  };
  const next = (mode, token = workerToken) => request("work/next", token, {
    worker_id: workerId, draft_only: true, source_drafts: mode,
  });
  const status = () => request("doctor?jobs=1", doctorToken);
  assert.equal((await next("automatic", doctorToken)).state, "waiting");
  assert.equal((await next()).state, "waiting");
  assert.equal((await status()).jobBoard.open[0].workerReady, false);
  assert.equal((await next("selected")).state, "waiting");
  const { accountId, jobBoard } = await status();
  assert.equal(jobBoard.open[0].workerReady, true);
  assert.equal(book.state.claims.length, 0);
  const receipt = await request("doctor/start", doctorToken, { accountId, jobId: job.id, mode: "worker" });
  assert.equal(receipt.ok, true);
  assert.notEqual((await next()).state, "assigned");
  assert.equal((await status()).jobBoard.active[0].awaitingPickup, true);
  const assigned = await next("selected");
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.claimId, receipt.claimId);
  assert.deepEqual(assigned.job.source, source);
  assert.equal(book.state.claims.length, 1);
  assert.equal(outbound.mock.callCount(), 0);
});

test("Doctor rechecks the paired worker's last capability and its freshness at reservation time", async () => {
  const { now, book, poll, row, start } = fixture();
  await poll("selected");
  assert.equal(row().workerReady, true);
  const stale = now + 16 * 60000;
  assert.equal(row(stale).workerReady, false);
  assert.equal((await start({ now: stale })).ok, false);
  let at = stale;
  for (const id of [workerId, otherId]) {
    await poll("selected", { now: ++at });
    assert.equal(row(at).workerReady, true);
    await poll(undefined, { workerId: id, now: ++at });
    assert.equal(row(at).workerReady, false);
    assert.equal((await start({ now: at })).ok, false);
  }
  assert.equal(book.state.claims.length, 0);
});

test("Doctor keeps the actual issue blocker while a paired worker sleeps through a paid pause", async () => {
  const { now, book, job, member, poll, row, start } = fixture();
  Object.assign(job, { amount: "100", currency: "USD" });
  for (let i = 0; i < 3; i++) {
    book.state.claims.push({
      id: "failed-" + i, jobId: "draft-old-" + i, sourceJobId: "old-" + i,
      memberId: member.id, workerId, automatic: true, status: "failed",
      claimedAt: now - 5000, failedAt: now - 4000 + i, note: "quality_failed", failReason: "quality:no_evidence",
    });
  }
  const wait = await poll("automatic");
  assert.equal(wait.reason, "paid_draft_pause");
  const stale = now + 16 * 60000;
  assert.equal(row(stale).workerReady, false);
  assert.match(row(stale).blockedReason, /Paid drafts are paused/);
  assert.equal((await start({ now: stale })).code, "worker_blocked");
  book.state.claims.push({ id: "earlier", memberId: "another", sourceJobId: "other", jobId: "draft-other",
    automatic: true, status: "submitted", claimedAt: now - 1000, issueUrl });
  assert.match(row(stale).blockedReason, /already been started or submitted/);
  assert.match(row(wait.cooldownUntil).blockedReason, /repository checkout/);
});

test("a live cooldown only informs the listing and never makes a stale worker ready", async () => {
  const { now, member, poll, row, start } = fixture();
  member.draftCooldown = { [workerId]: { until: now + 3600000 } };
  assert.equal((await poll("automatic")).reason, "draft_cooldown");
  const stale = now + 16 * 60000;
  assert.match(row(stale).blockedReason, /cooling down/);
  delete member.draftCooldown;
  assert.match(row(stale).blockedReason, /check in/);
  assert.equal(row(stale).workerReady, false);
  assert.equal((await start({ now: stale })).code, "worker_blocked");
  member.pairedActivity.reason = "no_compatible_work";
  assert.match(row(stale).blockedReason, /repository checkout/);
});

test("resumes use the reserved source, and a text-only worker cannot take over a stale assignment", async () => {
  const { book, job, now, poll } = fixture();
  const first = await poll("automatic");
  assert.equal(first.state, "assigned");
  assert.deepEqual(first.job.source, source);
  job.branch = "different";
  const later = now + STALE_HOLDER_MS + 1000;
  const same = await poll(undefined, { now: now + 1 });
  assert.notEqual(same.state, "assigned");
  const legacy = await poll(undefined, { workerId: otherId, now: later });
  assert.notEqual(legacy.state, "assigned");
  assert.equal(book.state.claims[0].workerId, workerId);
  const resumed = await poll("automatic", { now: later + 1000 });
  assert.equal(resumed.claimId, first.claimId);
  assert.deepEqual(resumed.job.source, source);
  assert.equal(book.state.claims.length, 1);
});

test("duplicate, closed, private and unsupported jobs stay out of both worker entry points", async () => {
  for (const change of [
    { duplicate: true }, { closed: true }, { open: false }, { private: true }, { fairGame: true },
    { testMode: "live" }, { kind: "contest" }, { kind: "bug_bounty" },
    { repo: "https://github.com/example/different" }, { branch: "--invalid" },
    { issueUrl: repo + "/issues/124" }, { validUntil: 1 },
  ]) {
    const { book, job, jobs, poll, row, start } = fixture();
    if (change.duplicate) jobs.push({ ...job, title: "Different listing" });
    else if (change.closed) book.state.closedJobs[job.id] = { reason: "closed" };
    else Object.assign(job, change);
    const label = JSON.stringify(change);
    await poll("selected");
    assert.notEqual(row()?.workerReady, true, label);
    assert.equal((await start()).ok, false, label);
    assert.notEqual((await poll("automatic")).state, "assigned", label);
    assert.equal(book.state.claims.length, 0, label);
  }
});

test("source drafts honor work limits and never consume the member's manual Doctor claim", async () => {
  const { book, member, now, poll, row, start } = fixture();
  await poll("selected");
  member.workLimit = 0;
  assert.equal((await poll("automatic")).state, "paused");
  assert.equal((await start()).ok, false);
  member.workLimit = 1;
  member.capacityOffer = { maxConcurrent: 0 };
  assert.equal((await poll("automatic")).state, "waiting");
  assert.equal(row().workerReady, false);
  delete member.capacityOffer;
  book.state.claims.push({ memberId: member.id, jobId: "other", status: "submitted", claimedAt: now - 1000, automatic: true });
  assert.equal((await poll("automatic")).state, "daily_limit");
  assert.equal((await start()).ok, false);
  const manual = await start({ mode: "manual" });
  assert.equal(manual.ok, true);
  member.workLimit = "continuous";
  assert.notEqual((await poll("automatic")).state, "assigned");
  const claim = book.state.claims.find(row => row.id === manual.claimId);
  assert.equal(claim.status, "open");
  assert.equal(claim.doctorMode, "manual");
  assert.equal(claim.workerId, undefined);
  assert.equal(book.state.claims.length, 2);
});

test("a catalog issue or build contest keeps its source from reservation to pickup", async () => {
  for (const kind of ["pipeline", "contest", "contest-with-repo"]) {
    const { poll, start, row, job } = fixture();
    delete job.issueUrl;
    delete job.kind;
    let expected;
    if (kind === "pipeline") {
      const repo = "https://github.com/Expensify/App";
      const issueUrl = repo + "/issues/321";
      Object.assign(job, { id: "gh-expensify-321", repo, sourceUrl: issueUrl, programUrl: issueUrl,
        workBrief: "Clone: git clone " + repo + ".git. Propose a layout fix." });
      expected = { kind: "issue", repo, issueUrl, ref: "main" };
    } else {
      const programUrl = "https://dorahacks.io/hackathon/example";
      Object.assign(job, { kind: "contest", title: "Build an accessible calendar", sourceUrl: programUrl,
        programUrl, workBrief: "Draft an entry for the owner to review. Read the contest rules." });
      expected = { kind: "contest", programUrl };
      if (kind === "contest") {
        delete job.repo;
        delete job.branch;
        job.testMode = "unknown";
      } else {
        job.commit = "a".repeat(40);
        Object.assign(expected, { repo, ref: job.commit });
      }
    }
    await poll("selected");
    assert.equal(row().workerReady, true);
    const receipt = await start();
    assert.equal(receipt.ok, true);
    const result = await poll("selected", { jobs: [], catalogAvailable: false });
    assert.equal(result.claimId, receipt.claimId);
    assert.deepEqual(result.job.source, expected);
    assert.equal(result.job.workBrief, job.workBrief);
  }
});

test("unsafe or ambiguous sources stay blocked and access is never inferred", async () => {
  for (const change of [
    { title: "Security audit" }, { task: "Find vulnerabilities" }, { title: "Cryptanalysis research" },
    { repo: "https://example.org/acme/project" }, { research: true }, { branch: "refs/heads/main" }, { commit: "caffe00" },
    { kind: "contest", programUrl: "https://dorahacks.io.example.org/contest/1" },
    { kind: "contest", programUrl: "https://127.0.0.1/admin" },
  ]) {
    const { poll, row, job } = fixture();
    Object.assign(job, change);
    assert.notEqual((await poll("automatic")).state, "assigned");
    assert.notEqual(row()?.workerReady, true);
  }
  for (const flags of [{ railwayWorker: true }, { workerId: "other-worker" }]) {
    const { poll, row } = fixture();
    assert.notEqual((await poll("automatic", flags)).state, "assigned");
    assert.notEqual(row()?.workerReady, true);
  }
});

test("Doctor reports prior drafts separately from checkout support, including alternate IDs", async () => {
  for (const alias of [false, true]) {
    const { book, job, poll, row, start, now } = fixture();
    const id = alias ? "another-listing" : job.id;
    book.state.claims.push({ id: "earlier", memberId: "another", sourceJobId: id, jobId: "draft-" + id,
      automatic: true, status: "submitted", claimedAt: now - 1000, issueUrl });
    assert.equal((await poll("automatic")).state, "waiting");
    assert.equal(row().workerReady, false);
    assert.match(row().blockedReason, /already been started or submitted/);
    assert.equal((await start()).ok, false);
    assert.equal(book.state.claims.length, 1);
  }
});

test("expired reservations under an alternate ID do not suppress checkout support", async () => {
  const { book, poll, row, now } = fixture();
  await poll("selected");
  const claim = { id: "earlier", memberId: "another", sourceJobId: "other", jobId: "draft-other",
    automatic: true, status: "open", claimedAt: now - 20000, expiresAt: now + 5000, issueUrl };
  book.state.claims.push(claim);
  assert.equal(row().workerReady, false);
  assert.equal(row(now + 5001).workerReady, true);
});
