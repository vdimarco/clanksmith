import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildGuildJobs, handleGuild } from "../guild.mjs";
import { GuildBook } from "./book.mjs";

const url = "https://clanksmith.com/guild/doctor";
const token = "gld_doctor-test";
const authorization = "Bearer " + token;
const hash = value => createHash("sha256").update(value).digest("hex");

async function read(response, status, code) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type"), /^application\/json/);
  const body = await response.json();
  assert.doesNotMatch(JSON.stringify(body), /gld_|gwr_|private|@example|workerId|workBrief/i);
  if (code) {
    assert.deepEqual(body, { ok: false, code, error: body.error });
    assert.equal(typeof body.error, "string");
    assert.ok(body.error.trim());
  }
  return body;
}

async function fixture({ paired = false } = {}) {
  const book = new GuildBook();
  const member = { id: "ada", email: "ada@example.com", status: "active", workLimit: 0,
    agentTokenHash: hash("primary"), doctorTokenHashes: [hash(token)] };
  book.state.members.push(member);
  book.state.sessions.push({ memberId: member.id, tokenHash: hash("browser"), expiresAt: Date.now() + 600_000 });
  if (paired) {
    member.workerKey = "1".repeat(64);
    member.workLimit = "continuous";
    await book.nextWork({ memberId: member.id, workerId: "private-worker", pairedWorker: true,
      draftOnly: true, jobs: [], now: Date.now() - 1000 });
  }
  const job = (id, payLine) => ({ id, title: id, payLine, workBrief: "Private instructions",
    task: "Review the layout.", draftCompatible: true, testMode: "local", validUntil: Date.now() + 86400000 });
  const jobs = [job("gh-higher", "$900"), job("gh-chosen", "$10")];
  // Exercise the deployed catalog and RPC paths with an isolated in-memory book.
  const desk = {
    catalog: async () => jobs,
    run: (method, args) => book[method](args),
  };
  const env = { GUILD_DESK: { getByName: () => desk } };
  const status = async () => read(await handleGuild(new Request(url + "?jobs=1", { headers: { authorization } }), env), 200);
  const { accountId, jobBoard } = await status();
  assert.ok(accountId);
  assert.ok(jobBoard.open.some(row => row.id === "gh-chosen"));
  const start = (changes = {}, headers = {}) => handleGuild(new Request(url + "/start", {
    method: "POST",
    headers: { authorization, accept: "application/json", "content-type": "application/json", ...headers },
    body: JSON.stringify({ jobId: "gh-chosen", mode: "manual", accountId, ...changes }),
  }), env);
  const workspace = (changes = {}, headers = {}) => handleGuild(new Request(url + "/workspace", {
    method: "POST",
    headers: { authorization, accept: "application/json", "content-type": "application/json", ...headers },
    body: JSON.stringify({ accountId, kind: "open", id: "gh-chosen", ...changes }),
  }), env);
  return { book, member, desk, env, jobs, jobBoard, start, status, workspace, accountId };
}

test("Doctor starts exactly the selected listing without a worker and returns a minimal replayable receipt", async () => {
  const { book, member, jobBoard, start, status } = await fixture();
  const row = jobBoard.open.find(item => item.id === "gh-chosen");
  assert.equal(row.workerReady, false);
  assert.equal(row.manualAllowed, true);
  assert.equal(row.summary, "Review the layout.");
  const blocked = await read(await start({ mode: "worker" }), 409, "worker_blocked");
  assert.equal(blocked.error, row.blockedReason);
  assert.equal(book.state.claims.length, 0);
  const receipt = await read(await start(), 200);
  const [claim] = book.state.claims;
  assert.equal(claim.memberId, member.id);
  assert.equal(claim.jobId, row.id);
  assert.deepEqual(receipt, { ok: true, claimId: claim.id, expiresAt: claim.expiresAt, mode: "manual", replayed: false });
  assert.deepEqual(await read(await start(), 200), { ...receipt, replayed: true });
  await read(await start({ mode: "worker" }), 409, "already_started");
  assert.equal(book.state.claims.length, 1);
  const { jobBoard: refreshed } = await status();
  assert.deepEqual(refreshed.open.map(item => item.id), ["gh-higher"]);
  assert.equal(refreshed.active[0].summary, row.summary);
  assert.equal(refreshed.active[0].mode, "manual");
});

test("Doctor queues the selected listing for the paired worker using only the desk's assignment details", async () => {
  const { book, member, jobBoard, start, status } = await fixture({ paired: true });
  assert.equal(jobBoard.open.filter(row => row.workerReady).length, 2);
  const receipt = await read(await start({ mode: "worker", memberId: "other", workerId: "other", workBrief: "other" }), 200);
  const [claim] = book.state.claims;
  assert.equal(claim.memberId, member.id);
  assert.equal(claim.workerId, "private-worker");
  assert.equal(claim.sourceJobId, "gh-chosen");
  assert.equal(claim.reviewBrief, "Private instructions");
  assert.deepEqual(receipt, { ok: true, claimId: claim.id, expiresAt: claim.expiresAt, mode: "worker", replayed: false });
  const { jobBoard: refreshed } = await status();
  assert.equal(refreshed.active[0].id, receipt.claimId);
  assert.equal(refreshed.active[0].awaitingPickup, true);
});

test("Doctor requires an authenticated POST for the displayed account and a valid JSON selection", async () => {
  const { book, desk, env, start } = await fixture();
  let reads = 0;
  desk.catalog = async () => { reads++; return []; };
  await read(await handleGuild(new Request(url + "/start", { headers: { authorization } }), env), 405, "method");
  await read(await start({}, { authorization: "", cookie: "guild_session=browser" }), 401, "not_signed_in");
  await read(await start({}, { authorization: "Bearer gld_revoked" }), 401, "not_signed_in");
  await read(await start({}, { "content-type": "text/plain" }), 415, "format");
  for (const accountId of [undefined, "other-account"]) {
    await read(await start({ accountId }), 409, "account_changed");
  }
  for (const changes of [{ mode: "automatic" }, { mode: undefined }, { jobId: "../jobs" }, { jobId: token }]) {
    await read(await start(changes), 400, "invalid_request");
  }
  await read(await start({ jobId: "x".repeat(1025) }), 413, "invalid_request");
  assert.equal(reads, 0);
  assert.equal(book.state.claims.length, 0);
});

test("Doctor rechecks the catalog and never substitutes another listing on a stale start or outage", async () => {
  const { book, desk, jobs, start } = await fixture();
  jobs.pop();
  await read(await start(), 409, "job_unavailable");
  desk.catalog = async () => { throw new Error("Private catalog failure"); };
  await read(await start(), 503, "catalog_unavailable");
  assert.equal(book.state.claims.length, 0);
});

test("Doctor reports a lost write response as uncertain and lets the member confirm the claim", async () => {
  const { book, desk, start, status } = await fixture();
  const run = desk.run;
  desk.run = async (method, args) => {
    const result = await run(method, args);
    if (method === "doctorStart") throw new Error("Private desk failure");
    return result;
  };
  const failure = await read(await start(), 503, "uncertain");
  assert.match(failure.error, /in progress/i);
  const { jobBoard } = await status();
  assert.equal(jobBoard.active.length, 1);
  desk.run = run;
  const receipt = await read(await start(), 200);
  assert.equal(receipt.replayed, true);
  assert.equal(receipt.claimId, jobBoard.active[0].id);
  assert.equal(book.state.claims.length, 1);
});

test("Doctor workspace returns only public facts for an exact checkout job and its manual claim without writing", async () => {
  const { book, jobs, start, workspace, accountId } = await fixture({ paired: true });
  const issueUrl = "https://github.com/Org/Project/issues/45";
  const job = Object.assign(jobs[1], {
    title: "Document the layout", task: "Check the layout.", scope: "Desktop",
    repo: "https://github.com/Org/Project.git", sourceUrl: issueUrl + "?ref=new#comment",
    programUrl: issueUrl, branch: "stable/v2", commit: "abc1234".padEnd(40, "a"),
    workBrief: "Clone: git clone private-repo", notes: "private notes", workerId: "private",
  });
  const listing = { ok: true, accountId, kind: "open", id: job.id, jobId: job.id, title: job.title,
    task: job.task, scope: job.scope, repo: "https://github.com/Org/Project", reviewRef: job.commit,
    issueUrl, sourceUrl: issueUrl, programUrl: issueUrl };
  let writes = 0;
  book.persist = () => writes++;
  const before = structuredClone(book.state);
  assert.deepEqual(await read(await workspace(), 200), listing);
  assert.deepEqual(book.state, before);
  assert.equal(writes, 0);
  const { claimId } = await read(await start(), 200);
  Object.assign(book.state.claims[0], { note: "private", title: "private", reviewBrief: "private" });
  const claimed = structuredClone(book.state);
  await read(await workspace(), 409, "job_unavailable");
  const active = { kind: "active", id: claimId };
  assert.deepEqual(await read(await workspace(active), 200), { ...listing, ...active });
  assert.deepEqual(book.state, claimed);
  assert.equal(writes, 1);
});

test("Doctor workspace verifies bearer, displayed account and exclusive selector before reading the catalog", async () => {
  const { desk, env, workspace } = await fixture();
  let calls = 0;
  desk.catalog = async () => { calls++; throw new Error("private"); };
  await read(await handleGuild(new Request(url + "/workspace", { headers: { authorization } }), env), 405, "method");
  await read(await workspace({}, { authorization: "", cookie: "guild_session=browser" }), 401, "not_signed_in");
  await read(await workspace({}, { authorization: "Bearer gld_revoked" }), 401, "not_signed_in");
  await read(await workspace({}, { "content-type": "text/plain" }), 415, "format");
  for (const accountId of [undefined, "other"]) await read(await workspace({ accountId }), 409, "account_changed");
  for (const changes of [{ kind: "worker" }, { kind: undefined }, { id: token }, { id: "../jobs" }, { id: 1 },
    { jobId: "gh-higher" }, { claimId: "gh-higher" }, { mode: "manual" }, { repo: "https://example.org" }]) {
    await read(await workspace(changes), 400, "invalid_request");
  }
  await read(await workspace({ id: "x".repeat(1025) }), 413, "invalid_request");
  assert.equal(calls, 0);
  await read(await workspace(), 503, "catalog_unavailable");
});

test("Doctor never falls through to a different listing, a private claim or a stale workspace", async () => {
  const { book, member, jobs, start, workspace } = await fixture();
  const job = jobs[1];
  const deny = async changes => read(await workspace(changes), 409, "job_unavailable");
  const hidden = async changes => {
    for (const extra of [{ open: false }, { validUntil: 1 }, { testMode: "live" }, { fairGame: true },
      { research: true }, { prizeProject: "test" }, { marketDraft: true }]) {
      jobs[1] = { ...job, ...extra };
      await deny(changes);
    }
    jobs[1] = job;
    jobs.push({ ...job, title: "Other job" });
    await deny(changes);
    jobs.pop();
    book.state.closedJobs[job.id] = { at: Date.now() };
    await deny(changes);
    delete book.state.closedJobs[job.id];
    book.state.liveTargets["draft-" + job.id] = true;
    await deny(changes);
    delete book.state.liveTargets["draft-" + job.id];
    jobs.pop();
    await deny(changes);
    jobs.push(job);
  };
  await hidden({});
  const { claimId } = await read(await start(), 200);
  const active = { kind: "active", id: claimId };
  await hidden(active);
  await deny({ kind: "active", id: job.id });
  await deny({ kind: "open", id: claimId });
  const claim = book.state.claims[0];
  for (const extra of [{ memberId: "other" }, { automatic: true }, { fairGame: true }, { marketDraft: true },
    { expiresAt: 1 }, { status: "submitted" }, { jobId: "missing" }]) {
    book.state.claims[0] = { ...claim, ...extra };
    await deny(active);
  }
  book.state.claims[0] = claim;
  member.skills = "code";
  jobs[1] = { ...job, id: "other" };
  await deny({ id: "other" });
  assert.equal(book.state.claims.length, 1);
});

test("Doctor workspace omits credentials and unsafe links and never assumes an unspecified checkout ref", async () => {
  const { workspace, accountId, jobs } = await fixture();
  const job = Object.assign(jobs[1], {
    task: "Authorization: private", scope: "https://user:pass@example.org/",
    repo: "https://user:pass@github.com/Org/Repo", issueUrl: "http://example.org/issue",
    sourceUrl: "https://example.org/%67ld_private", programUrl: "https://127.0.0.1/secret",
  });
  const expected = { ok: true, accountId, kind: "open", id: job.id, jobId: job.id, title: job.title };
  assert.deepEqual(await read(await workspace(), 200), expected);
  job.programUrl = "https://example.org/rules?token=private#sign-in";
  assert.deepEqual(await read(await workspace(), 200), { ...expected, programUrl: "https://example.org/rules" });
  job.repo = "https://github.com/Org/Repo";
  const fields = { ...expected, repo: job.repo, programUrl: "https://example.org/rules" };
  assert.deepEqual(await read(await workspace(), 200), fields);
  job.branch = "release/v2";
  assert.deepEqual(await read(await workspace(), 200), { ...fields, reviewRef: job.branch });
  job.branch = undefined;
  job.workBrief = "Clone: git clone repo. Branch to review: main. Private instructions.";
  assert.deepEqual(await read(await workspace(), 200), { ...fields, reviewRef: "main" });
});

test("Doctor resolves issue-only listings and pinned refs after the catalog is built", async () => {
  const { workspace, desk } = await fixture();
  const issueUrl = "https://github.com/example/guide/issues/27";
  const sha = "b".repeat(40);
  const board = { id: "gh-chosen", sourcePostId: "guide", title: "Fix heading", issueUrl, sha, ref: "docs" };
  const lead = { id: "lead-guide", title: "Update links", issueUrl, ref: "draft/v3",
    validUntil: Date.now() + 600000, openToAll: true, kind: "code_bounty", workBrief: "Update the links." };
  desk.catalog = () => buildGuildJobs({
    jobsInbox: { listBoardJobs: async () => [board] },
    GUILD: { get: async key => key === "guild:leads:v1" ? JSON.stringify({ jobs: [lead] }) : null },
  });
  for (const [id, expected] of [[board.id, sha], [lead.id, lead.ref]]) {
    const result = await read(await workspace({ id }), 200);
    assert.equal(result.repo, "https://github.com/example/guide");
    assert.equal(result.issueUrl, issueUrl);
    assert.equal(result.reviewRef, expected);
  }
});
