import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, loadBook, saveBook, splitAmount, RESEARCH_DAILY_CAP } from "./book.mjs";

const JOB = { id: "job-1", title: "Sample bounty", url: "/jobs/job-1", payLine: "100 USDC", amount: "100", currency: "USDC" };

function book(extra) {
  return new GuildBook(undefined, extra);
}

async function activeMember(target, fields = {}) {
  const joined = await target.upsertJoin({
    email: fields.email || "member@example.com",
    handle: fields.handle || "member",
    skills: fields.skills || "solidity",
    agent: fields.agent || "claude-code",
    payout: fields.payout || "member.near",
    now: 1,
  });
  const link = await target.saveLink({ memberId: joined.member.id, tokenHash: "hash-" + joined.member.id, expiresAt: 10_000, now: 1 });
  assert.equal(link.ok, true);
  const entered = await target.consumeLink({
    tokenHash: "hash-" + joined.member.id,
    sessionHash: "session-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "agent-hash-" + joined.member.id,
    agentToken: "gld_secret_" + joined.member.id,
    now: 2,
  });
  assert.equal(entered.ok, true);
  return entered.member;
}

test("a magic link signs a member in once and a bad or spent link does not", async () => {
  const target = book();
  const joined = await target.upsertJoin({
    email: "Builder@Example.com",
    handle: "builder_1",
    skills: "reviews, solidity",
    agent: "codex",
    payout: "builder.near",
    now: 1_000,
  });
  assert.equal(joined.member.email, "builder@example.com");
  assert.equal(joined.member.status, "pending");
  assert.equal(JSON.stringify(target.state).includes("Builder@Example.com"), false);

  const saved = await target.saveLink({ memberId: joined.member.id, tokenHash: "link-hash", expiresAt: 5_000, now: 1_000 });
  assert.equal(saved.ok, true);
  assert.equal(JSON.stringify(target.state).includes("raw-token"), false);

  const wrong = await target.consumeLink({
    tokenHash: "nope",
    sessionHash: "session-hash",
    sessionExpires: 90_000,
    agentTokenHash: "agent-hash",
    agentToken: "gld_plain",
    now: 1_500,
  });
  assert.equal(wrong.ok, false);

  const expired = await target.consumeLink({
    tokenHash: "link-hash",
    sessionHash: "session-hash",
    sessionExpires: 90_000,
    agentTokenHash: "agent-hash",
    agentToken: "gld_plain",
    now: 5_000,
  });
  assert.equal(expired.ok, false);

  const entered = await target.consumeLink({
    tokenHash: "link-hash",
    sessionHash: "session-hash",
    sessionExpires: 90_000,
    agentTokenHash: "agent-hash",
    agentToken: "gld_plain",
    now: 2_000,
  });
  assert.equal(entered.ok, true);
  assert.equal(entered.member.status, "active");
  assert.equal(entered.reveal, "gld_plain");
  const session = await target.readSession({ sessionHash: "session-hash", now: 2_100 });
  assert.equal(session.email, "builder@example.com");
  assert.equal(session.agentTokenHash, undefined);
  assert.equal(await target.takeReveal({ memberId: session.id }), "gld_plain");
  assert.equal(await target.takeReveal({ memberId: session.id }), "");

  const again = await target.consumeLink({
    tokenHash: "link-hash",
    sessionHash: "other-session",
    sessionExpires: 90_000,
    agentTokenHash: "agent-hash",
    agentToken: "gld_plain",
    now: 2_200,
  });
  assert.equal(again.ok, false);
  assert.equal(await target.readSession({ sessionHash: "missing", now: 2_200 }), null);
  assert.equal(await target.readSession({ sessionHash: "session-hash", now: 90_000 }), null);
});

test("overlapping claims of one job leave a single open claim", async () => {
  const target = book({ gap: () => new Promise((resolve) => setTimeout(resolve, 30)) });
  const ada = await activeMember(target, { email: "ada@example.com", handle: "ada" });
  const bea = await activeMember(target, { email: "bea@example.com", handle: "bea" });
  const pendingA = target.claim({ memberId: ada.id, job: JOB, now: 10_000, windowMs: 1_000 });
  const pendingB = target.claim({ memberId: bea.id, job: JOB, now: 10_000, windowMs: 1_000 });
  const [first, second] = await Promise.all([pendingA, pendingB]);
  const wins = [first, second].filter((row) => row.ok);
  assert.equal(wins.length, 1);
  assert.equal(target.state.claims.filter((row) => row.jobId === JOB.id && row.status === "open").length, 1);
  assert.match([first, second].find((row) => !row.ok).error, /already claimed/i);

  const same = await target.claim({ memberId: wins[0].claim.memberId, job: JOB, now: 10_100, windowMs: 1_000 });
  assert.equal(same.ok, true);
  assert.equal(same.claim.id, wins[0].claim.id);
  assert.equal(target.state.claims.filter((row) => row.status === "open").length, 1);
});

test("an expired claim can be taken, and only the claimant can submit", async () => {
  const target = book();
  const ada = await activeMember(target, { email: "ada@example.com", handle: "ada" });
  const bea = await activeMember(target, { email: "bea@example.com", handle: "bea" });
  const claimed = await target.claim({ memberId: ada.id, job: JOB, now: 1_000, windowMs: 500 });
  assert.equal(claimed.ok, true);
  const blocked = await target.claim({ memberId: bea.id, job: JOB, now: 1_200, windowMs: 500 });
  assert.equal(blocked.ok, false);
  const late = await target.submit({ memberId: ada.id, jobId: JOB.id, url: "https://github.com/example/repo/pull/1", now: 1_600 });
  assert.equal(late.ok, false);
  const taken = await target.claim({ memberId: bea.id, job: JOB, now: 1_600, windowMs: 500 });
  assert.equal(taken.ok, true);
  assert.equal(taken.claim.memberId, bea.id);
  const stranger = await target.submit({ memberId: ada.id, jobId: JOB.id, url: "https://github.com/example/repo/pull/2", now: 1_700 });
  assert.equal(stranger.ok, false);
  const badUrl = await target.submit({ memberId: bea.id, jobId: JOB.id, url: "http://example.com/pr", now: 1_700 });
  assert.equal(badUrl.ok, false);
  const sent = await target.submit({ memberId: bea.id, jobId: JOB.id, url: "https://github.com/example/repo/pull/3", now: 1_700 });
  assert.equal(sent.ok, true);
  assert.equal(sent.claim.status, "submitted");
});

test("accepting work records an 80/20 ledger row and does not move money", async () => {
  const target = book();
  const ada = await activeMember(target, { email: "ada@example.com", handle: "ada" });
  const claimed = await target.claim({ memberId: ada.id, job: JOB, now: 1_000, windowMs: 5_000 });
  await target.submit({ memberId: ada.id, jobId: JOB.id, url: "https://github.com/example/repo/pull/9", now: 1_100 });
  const accepted = await target.review({ claimId: claimed.claim.id, decision: "accept", now: 1_200 });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.ledger.status, "owed");
  assert.equal(accepted.ledger.memberAmount, "80");
  assert.equal(accepted.ledger.guildAmount, "20");
  assert.equal(accepted.ledger.currency, "USDC");
  assert.equal(accepted.ledger.memberBps, 8000);
  assert.equal(accepted.ledger.guildBps, 2000);
  const repeat = await target.review({ claimId: claimed.claim.id, decision: "accept", now: 1_300 });
  assert.equal(repeat.ledger.id, accepted.ledger.id);
  assert.equal(target.state.ledger.length, 1);

  const other = await activeMember(target, { email: "bea@example.com", handle: "bea" });
  const second = await target.claim({ memberId: other.id, job: { ...JOB, id: "job-2", amount: "3", currency: "ETH" }, now: 2_000, windowMs: 5_000 });
  await target.submit({ memberId: other.id, jobId: "job-2", url: "https://github.com/example/repo/pull/10", now: 2_100 });
  await target.setSplit({ memberPercent: 70 });
  const custom = await target.review({ claimId: second.claim.id, decision: "accept", now: 2_200 });
  assert.equal(custom.ledger.memberAmount, "2.1");
  assert.equal(custom.ledger.guildAmount, "0.9");
  assert.equal(custom.ledger.currency, "ETH");

  const paid = await target.markPaid({ ledgerId: accepted.ledger.id, now: 3_000 });
  assert.equal(paid.ledger.status, "paid");
  assert.equal(target.state.ledger.find((row) => row.id === custom.ledger.id).status, "owed");
  const dash = await target.dashboard({ memberId: ada.id, jobs: [JOB], now: 3_100 });
  assert.equal(dash.earnings.paid[0].amount, "80");
  assert.equal(dash.earnings.owed.length, 0);
});

test("a rejected submission writes no ledger row and the job can be claimed again", async () => {
  const target = book();
  const ada = await activeMember(target, { email: "ada@example.com", handle: "ada" });
  const bea = await activeMember(target, { email: "bea@example.com", handle: "bea" });
  const claimed = await target.claim({ memberId: ada.id, job: JOB, now: 1_000, windowMs: 5_000 });
  await target.submit({ memberId: ada.id, jobId: JOB.id, url: "https://github.com/example/repo/pull/4", now: 1_100 });
  const rejected = await target.review({ claimId: claimed.claim.id, decision: "reject", note: "Needs a real proof", now: 1_200 });
  assert.equal(rejected.ok, true);
  assert.equal(target.state.ledger.length, 0);
  const next = await target.claim({ memberId: bea.id, job: JOB, now: 1_300, windowMs: 5_000 });
  assert.equal(next.ok, true);
  assert.notEqual(next.claim.id, claimed.claim.id);
});

test("waitlist rows become invited members and a join keeps one row per email", async () => {
  const target = book();
  const imported = await target.importWaitlist({
    signups: [{
      id: "signup-1",
      email: "wait@example.com",
      agent: "claude-code",
      handle: "waiter",
      createdAt: "2026-12-01T00:00:00.000Z",
    }],
  });
  assert.equal(imported.added, 1);
  assert.equal(target.state.members[0].status, "invited");
  const again = await target.importWaitlist({ signups: [{ id: "signup-1", email: "wait@example.com", agent: "codex", handle: "waiter" }] });
  assert.equal(again.added, 0);
  assert.equal(target.state.members.length, 1);
  const joined = await target.upsertJoin({
    email: "wait@example.com",
    handle: "waiter",
    skills: "rust",
    agent: "codex",
    payout: "wait@example.com",
    now: 5,
  });
  assert.equal(joined.member.id, target.state.members[0].id);
  assert.equal(joined.member.status, "pending");
  assert.equal(joined.member.agent, "codex");
  assert.equal(target.state.members.length, 1);
});

test("splitAmount uses integer math and the desk document round trips", () => {
  assert.deepEqual(splitAmount("100", 8000), { memberAmount: "80", guildAmount: "20" });
  assert.deepEqual(splitAmount("3", 8000), { memberAmount: "2.4", guildAmount: "0.6" });
  assert.equal(splitAmount("soon", 8000), null);

  const sql = memorySql();
  const target = book();
  target.state.members.push({ id: "m1", email: "a@example.com" });
  saveBook(sql, target.state);
  const loaded = loadBook(sql);
  assert.equal(loaded.members[0].email, "a@example.com");
  loaded.members[0].email = "b@example.com";
  saveBook(sql, loaded);
  assert.equal(loadBook(sql).members[0].email, "b@example.com");
});

function memorySql() {
  let doc = null;
  return {
    exec(query, arg) {
      const sql = String(query);
      if (sql.startsWith("CREATE")) return { toArray() { return []; } };
      if (sql.startsWith("SELECT")) return { toArray() { return doc == null ? [] : [{ doc }]; } };
      if (sql.startsWith("INSERT") || sql.startsWith("UPDATE")) {
        doc = arg;
        return { toArray() { return []; } };
      }
      throw new Error("unexpected sql");
    },
  };
}

test("automatic assignments consent, compete, resume, expire and settle privately", async () => {
  const target = book();
  const a = (await activeMember(target)).id;
  const b = (await activeMember(target, { email: "b@example.com", handle: "bee" })).id;
  const paid = { ...JOB, workBrief: "Prepare an offline UI test plan", validUntil: 4 * 86400000 };
  const research = { ...JOB, id: "math-test", research: true, workBrief: "Derive exact values" };
  const jobs = [paid, { ...JOB, id: "not-reviewed" }, research];
  const pull = (memberId, now, workerId = "one") => target.nextWork({ memberId, now, workerId, jobs });
  assert.equal((await pull(a, 3)).state, "paused");
  for (const memberId of [a,b]) await target.setWorkLimit({ memberId, limit: 1, research: false });
  const [first, other] = await Promise.all([pull(a, 4), pull(b, 4)]);
  assert.equal(first.job.id, paid.id);
  assert.equal(other.state, "waiting");
  assert.equal((await pull(a, 5)).claimId, first.claimId);
  assert.equal((await pull(a, 5, "two")).state, "busy");
  const result = "A private proposal with explicit tests and expected results.";
  assert.equal((await target.finishWork({ memberId: b, claimId: first.claimId, result, now: 6 })).ok, false);
  for (let i=0; i<2; i++) assert.equal((await target.finishWork({ memberId: a, claimId: first.claimId, result, now: 7 })).ok, true);
  assert.equal((await pull(a, 8)).state, "daily_limit");
  assert.equal((await target.review({ claimId: first.claimId, decision: "accept", now: 8 })).ok, true);
  assert.equal(target.state.ledger.length, 0);
  assert.equal((await target.claim({ memberId: a, job: paid, now: 9 })).ok, true);
  assert.equal((await pull(b, 10)).state, "waiting");
  await target.setWorkLimit({ memberId: b, limit: 1, research: true });
  const fallback = await pull(b, 11);
  assert.equal(fallback.job.id, research.id);
  assert.equal((await target.finishWork({ memberId: b, claimId: fallback.claimId, now: fallback.expiresAt, result })).ok, false);
  assert.equal((await pull(b, fallback.expiresAt + 1)).state, "daily_limit");
  assert.equal((await pull(b, 86400000)).job.id, research.id);
  await target.setWorkLimit({memberId: b, limit: 0});
  assert.equal((await pull(b, 86400001)).state, "paused");
});

test("restricted sponsor commissions take priority, persist private results and use the existing split", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const sql = { exec(statement, ...args) {
    const query = db.prepare(statement);
    if (statement.startsWith("SELECT")) return { toArray: () => query.all(...args) };
    query.run(...args); return { toArray: () => [] };
  }};
  const target = new GuildBook(loadBook(sql), { persist: state => saveBook(sql, state) });
  const a = (await activeMember(target)).id;
  const b = (await activeMember(target, { email:"b@example.com", handle:"bee" })).id;
  const agreement = { briefId:"math-quadrature", amount:"50", currency:"CAD", agreement:"https://example.org/commission/3", expiresAt:9000000, now:10, memberId:a };
  const made = await target.commission(agreement);
  assert.equal(made.ok,true);
  assert.equal((await target.commission(agreement)).ok,false);
  for (const memberId of [a,b]) await target.setWorkLimit({memberId,limit:1,research:false});
  const jobs = [{...JOB,workBrief:"Draft",validUntil:86400000}];
  assert.equal((await target.nextWork({memberId:b,jobs,now:11})).job.id,JOB.id);
  const assigned = await target.nextWork({memberId:a,jobs,now:11});
  assert.equal(assigned.job.id,made.id);
  assert.equal(assigned.job.agreement,undefined);
  const result = "Exact rational quadrature reference fixtures for the sponsor.";
  await target.finishWork({memberId:a,claimId:assigned.claimId,result,now:12});
  assert.ok(!db.prepare("SELECT doc FROM book").get().doc.includes(result));
  const restored = new GuildBook(loadBook(sql));
  assert.equal(restored.state.claims.find(c=>c.id===assigned.claimId).workResult,result);
  const review = await restored.review({claimId:assigned.claimId,decision:"accept",now:13});
  assert.equal(review.ledger.memberAmount,"40");
  assert.equal(review.ledger.status,"owed");
  db.close();
});

test("work volume estimates use the next eligible commissions, remaining starts and member split", async () => {
  const target = book();
  const memberId = (await activeMember(target)).id;
  const other = (await activeMember(target, {email: "other@example.com", handle: "other"})).id;
  await target.setWorkLimit({memberId, limit: 2});
  const entries = [
    ["1000", "CAD", other, 100], ["1000", "CAD", memberId, 15],
    ["10", "CAD", memberId, 100], ["5", "USD", "", 100], ["20", "CAD", "", 100], ["30", "CAD", "", 100],
  ];
  for (const [i, [amount, currency, owner, expiresAt]] of entries.entries()) {
    const result = await target.commission({briefId: "math-quadrature", agreement: "https://example.org/" + i,
      amount, currency, memberId: owner, expiresAt, now: 10});
    assert.equal(result.ok, true);
  }
  const snapshot = async () => (await target.dashboard({memberId, jobs: [JOB], now: 20})).volumes;
  const estimates = await snapshot();
  assert.deepEqual(estimates.map(row => row.limit), [1, 3, "continuous", 2]);
  assert.deepEqual(estimates[0].potential, [{amount: "8", currency: "CAD"}]);
  assert.deepEqual(estimates[1].potential, [{amount: "24", currency: "CAD"}, {amount: "4", currency: "USD"}]);
  assert.deepEqual(estimates[2].potential, [{amount: "48", currency: "CAD"}, {amount: "4", currency: "USD"}]);
  assert.deepEqual(estimates[3].potential, [{amount: "8", currency: "CAD"}, {amount: "4", currency: "USD"}]);
  await target.nextWork({memberId, jobs: [], now: 20});
  const afterStart = await snapshot();
  assert.deepEqual(afterStart[0].potential, []);
  assert.deepEqual(afterStart[1].potential, [{amount: "4", currency: "USD"}, {amount: "16", currency: "CAD"}]);
});

test("idle P versus NP batches have stable receipts and independently check SAT witnesses", async () => {
  const { satTrial, dpll } = await import("../../lib/sat-trial.mjs");
  const { researchJobs } = await import("./pipeline.mjs");
  assert.equal(new Set(researchJobs.map(job=>job.id)).size, 36);
  assert.equal(dpll([[1], [-1]]), null);
  assert.equal(dpll([[-1], [1, 2]])[2], true);
  const receipt = satTrial({variables:6,clauses:26,seed:1});
  assert.equal(receipt.decisionsCrossChecked,64);
  assert.equal(receipt.certificatesChecked,43);
  assert.equal(receipt.unsatisfiable,21);
  assert.equal(receipt.formulaAndModelCountSha256,"e9d9a81caba68d254c869053a5a01c44874b5ff917620f0940303e17bc101f0b");
});

test("Claude review reservations are worker scoped, durable, advisory, and capped separately", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const sql = { exec(statement, ...args) {
    const query = db.prepare(statement);
    if (statement.startsWith("SELECT")) return { toArray: () => query.all(...args) };
    query.run(...args);
  }};
  const target = new GuildBook(loadBook(sql), { persist: state => saveBook(sql, state) });
  const memberId = (await activeMember(target)).id;
  const workerId = "worker-a";
  const context = { memberId, workerId, now: 1000 };
  await target.setWorkLimit({memberId,limit:5,research:true});
  for (const author of ["codex", "sat-trial", "codex", "claude", "codex"]) {
    const id = "test-" + target.state.claims.length;
    const jobs = [{...JOB,id,workBrief:"Reviewed assignment",validUntil:100000}];
    const work = await target.nextWork({...context,jobs});
    await target.finishWork({...context,claimId:work.claimId,result:"Fixture draft with enough detail for review.",author});
  }
  const peek = args => target.nextDraftReview({...context,...args});
  assert.equal((await peek({workerId:"other"})).pending,0);
  assert.equal((await peek({})).pending,3);
  const [one,two,excess] = await Promise.all([peek({reserve:true}),peek({reserve:true}),peek({reserve:true})]);
  assert.notEqual(one.id,two.id);
  assert.equal(excess.state,"daily_limit");
  const note = {...context,claimId:one.id,model:"claude-sonnet-4-6",text:"Revise the draft and prove the expected behavior."};
  assert.equal((await target.saveDraftReview({...note,workerId:"other"})).ok,false);
  assert.equal((await target.saveDraftReview(note)).ok,true);
  assert.equal((await target.saveDraftReview(note)).ok,true);
  const loaded = loadBook(sql);
  const claim = loaded.claims.find(c=>c.id===one.id);
  assert.equal(claim.status,"submitted");
  assert.equal(claim.reviewText,note.text);
  assert.equal(loaded.ledger.length,0);
  assert.equal(loaded.claims.length,5);
  assert.equal((await peek({reserve:true,now:86401000})).state,"assigned");
  await target.setWorkLimit({memberId,limit:0});
  assert.equal((await peek({reserve:true})).state,"paused");
  db.close();
});

test("review feedback revises the same private draft with bounded starts and durable history", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(":memory:");
  const sql = { exec(statement, ...args) {
    const query = db.prepare(statement);
    if (statement.startsWith("SELECT")) return { toArray: () => query.all(...args) };
    query.run(...args);
  }};
  const target = new GuildBook(loadBook(sql), { persist: state => saveBook(sql, state) });
  const memberId = (await activeMember(target)).id;
  await target.setWorkLimit({ memberId, limit: 1 });
  const context = { memberId, workerId: "codex-worker", now: 1000, revisions: true,
    jobs: [{ ...JOB, workBrief: "Draft a user interface test plan.", validUntil: 100000 }] };
  const { claimId } = await target.nextWork(context);
  const original = "Proposed plan for checking the selected text.";
  await target.finishWork({ ...context, claimId, author: "codex", result: original });
  assert.equal((await target.nextDraftReview({ ...context, reserve: true })).version, 0);
  const review = { ...context, claimId, version: 0, model: "claude-sonnet-4-6", text: "REVISE\nGive the exact input and expected output." };
  await target.saveDraftReview(review);
  assert.equal((await target.nextWork({ ...context, workerId: "other" })).state, "daily_limit");
  await target.setWorkLimit({ memberId, limit: 0 });
  assert.equal((await target.nextWork(context)).state, "paused");
  await target.setWorkLimit({ memberId, limit: 1 });
  const job = await target.nextWork(context);
  assert.equal(job.state, "revision");
  assert.equal(job.previous, original);
  assert.equal(job.feedback, review.text);
  assert.equal((await target.nextWork(context)).requestId, job.requestId);
  const revision = { ...context, claimId, action: "finish-revision", version: 1, requestId: job.requestId, result: "Select the word blue, delete it, and compare the entire text." };
  assert.equal((await target.updateWorkerDraft({ ...revision, requestId: "wrong" })).obsolete, true);
  assert.equal((await target.updateWorkerDraft(revision)).ok, true);
  assert.equal((await target.updateWorkerDraft(revision)).replayed, true);
  assert.equal((await target.saveDraftReview(review)).obsolete, true);
  const restored = new GuildBook(loadBook(sql));
  const claim = restored.state.claims[0];
  assert.equal(claim.workResult, revision.result);
  assert.equal(claim.versions.length, 1);
  assert.equal(claim.versions[0].result, original);
  assert.equal(claim.versions[0].review, review.text);
  assert.equal(restored.state.ledger.length, 0);
  assert.equal(restored.state.claims.length, 1);
  const again = { claimId, decision: "revise", version: 1, note: "Please clarify the expected caret position." };
  assert.equal((await restored.review(again)).ok, true);
  assert.equal((await restored.nextWork(context)).state, "daily_limit");
  const tomorrow = { ...context, now: 86401000 };
  const second = await restored.nextWork(tomorrow);
  assert.equal(second.round, 2);
  const failure = { ...tomorrow, claimId, version: 2, requestId: second.requestId, action: "failed", reason: "interrupted" };
  await restored.updateWorkerDraft(failure);
  await restored.review(again);
  const replacement = await restored.nextWork({ ...tomorrow, now: tomorrow.now + 86400000 });
  assert.notEqual(replacement.requestId, second.requestId);
  await restored.updateWorkerDraft(failure);
  assert.equal(claim.revisionRequest.failure, undefined);
  await restored.updateWorkerDraft({ ...revision, version: 2, requestId: replacement.requestId });
  assert.equal((await restored.review({ ...again, version: 2 })).ok, false);
  db.close();
});

test("an interrupted or failed worker releases work while cached results survive upload retries", async t => {
  const { runAttempt } = await import("../../scripts/guild-attempt.mjs");
  const { mkdtemp, rm, writeFile, utimes } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "guild-attempt-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let calls = 0;
  const fail = () => { calls++; throw new Error("CLI failed"); };
  const path = join(dir, "failed");
  await assert.rejects(runAttempt(path, fail), /CLI failed/);
  assert.deepEqual(await runAttempt(path, fail), { failure: "model_failed" });
  assert.deepEqual(await runAttempt(path, fail), { failure: "model_failed" });
  assert.equal(calls, 2);
  const legacy = join(dir, "legacy");
  await writeFile(legacy + ".started", "");
  assert.deepEqual(await runAttempt(legacy, fail), { waiting: true });
  await utimes(legacy + ".started", 1, 1);
  assert.deepEqual(await runAttempt(legacy, fail), { failure: "interrupted" });
  const success = join(dir, "success");
  await assert.rejects(runAttempt(success, fail));
  assert.deepEqual(await runAttempt(success, () => "saved result"), { result: "saved result" });
  assert.deepEqual(await runAttempt(success, fail), { result: "saved result" });
  const ambiguous = join(dir, "timeout");
  assert.deepEqual(await runAttempt(ambiguous, () => { throw Object.assign(new Error(), { ambiguous: true }); }), { failure: "interrupted" });
  assert.deepEqual(await runAttempt(ambiguous, fail), { failure: "interrupted" });
  assert.equal(calls, 3);
});

test("continuous allowance drains distinct jobs and opt-in reviews beyond numeric caps", async () => {
  const target = book();
  const {id: memberId} = await activeMember(target);
  const context = {memberId, workerId: "paired", now: 1000, revisions: true};
  const jobs = Array.from({length: 26}, (_, n) => ({...JOB, id: "sample-" + n, workBrief: "Local UI fixture", validUntil: 90000}));
  await target.setWorkLimit({memberId, limit: "continuous", reviewLimit: "all"});
  const ids = new Set();
  for (const job of jobs) {
    const next = await target.nextWork({...context, jobs});
    assert.equal(next.job.id, job.id);
    ids.add(next.claimId);
    await target.finishWork({...context, claimId: next.claimId, result: "Private test of the proposed user interface.", author: "codex"});
  }
  assert.equal(ids.size, 26);
  assert.equal((await target.nextWork({...context, jobs})).state, "waiting");
  for (let i = 0; i < 3; i++) {
    const review = await target.nextDraftReview({...context, reserve: true});
    assert.ok(ids.delete(review.id));
    await target.saveDraftReview({...context, claimId: review.id, version: 0, model: "claude-sonnet-4-6", text: "REVISE\nInclude the exact expected values."});
    const revision = await target.nextWork({...context, jobs});
    assert.equal(revision.state, "revision");
    await target.updateWorkerDraft({...context, claimId: review.id, action: "finish-revision", version: 1, requestId: revision.requestId, result: "Revised private plan with precise expected values."});
  }
  await target.setWorkLimit({memberId, limit: 0});
  assert.equal((await target.nextWork({...context, jobs})).state, "paused");
  assert.equal((await target.nextDraftReview({...context, reserve: true})).state, "paused");
  await target.setWorkLimit({memberId, limit: 2, reviewLimit: "2"});
  assert.equal((await target.nextWork({...context, jobs})).state, "daily_limit");
  assert.equal((await target.nextDraftReview({...context, reserve: true})).state, "daily_limit");
});

test("a private draft goes through automatic review and closes privately on READY", async () => {
  const target = book();
  const { id: memberId } = await activeMember(target);
  const ctx = { memberId, workerId: "test-worker", now: 1000, revisions: true };
  const job = { ...JOB, id: "gh-expensify-91935", validUntil: 50000, workBrief: "Check expense sorting." };
  await target.setWorkLimit({ memberId, limit: "continuous", reviewLimit: "all" });
  const { claimId } = await target.nextWork({ ...ctx, jobs: [job] });
  await target.finishWork({ ...ctx, claimId, author: "codex", result: "Proposed checks for the sort order in the expense list." });
  const reserve = () => target.nextDraftReview({ ...ctx, reserve: true });
  const inspect = async () => (await target.adminState(ctx)).claims.find(c => c.id === claimId);
  await reserve();
  assert.equal((await inspect()).inAutomaticReview, true);
  const review = { ...ctx, claimId, model: "claude-sonnet-test", version: 0 };
  await target.saveDraftReview({ ...review, text: "REVISE\nAdd an explicit expected sort order." });
  assert.equal((await inspect()).inAutomaticReview, true);
  const revision = await target.nextWork({ ...ctx, jobs: [job] });
  await target.updateWorkerDraft({ ...ctx, action: "finish-revision", claimId, requestId: revision.requestId, version: 1,
    result: "Verify descending date order for default sort." });
  const ready = { ...review, text: "READY\nThe test plan covers both expected sort orders." };
  assert.equal((await target.saveDraftReview(ready)).obsolete, true);
  assert.equal((await reserve()).version, 1);
  await target.saveDraftReview({ ...ready, version: 1, failure: "quota_limited" });
  assert.equal((await inspect()).inAutomaticReview, true);
  await target.saveDraftReview({ ...ready, version: 1, failure: "review_failed" });
  assert.equal((await inspect()).inAutomaticReview, false);
  await target.saveDraftReview({ ...ready, version: 1 });
  await target.saveDraftReview({ ...ready, version: 1 });
  assert.equal((await inspect()).status, "accepted");
  assert.equal(target.state.ledger.length, 0);
});

test("benchmark receipts file on arrival and older submitted receipts reconcile", async () => {
  const { satTrial } = await import("../../lib/sat-trial.mjs");
  const { researchJobs } = await import("./pipeline.mjs");
  const target = book();
  const { id: memberId } = await activeMember(target);
  const ctx = { memberId, workerId: "test-worker", now: 1000 };
  await target.setWorkLimit({ memberId, limit: 2, research: true });
  const { claimId, job } = await target.nextWork({ ...ctx, jobs: researchJobs });
  const result = JSON.stringify(satTrial(job.experiment));
  await target.finishWork({ ...ctx, claimId, result, author: "sat-trial" });
  const claim = target.state.claims.find(c => c.id === claimId);
  assert.equal(claim.status, "accepted");
  claim.status = "submitted";
  await target.nextDraftReview({ ...ctx, reserve: false });
  assert.equal(claim.status, "accepted");
  assert.equal(claim.workResult, result);
  assert.equal((await target.agentView({ ...ctx, jobs: [] })).claims.length, 0);
  assert.equal(target.state.ledger.length, 0);
});

test("a new pairing gets research by default, an opt-out sticks, and waiting says why", async () => {
  const target = book();
  const fresh = (await activeMember(target)).id;
  const opted = (await activeMember(target, { email: "off@example.com", handle: "optout" })).id;
  const { researchJobs } = await import("./pipeline.mjs");
  const now = 10_000_000;
  const member = id => target.state.members.find(row => row.id === id);
  await target.setWorkLimit({ memberId: fresh, limit: "continuous", connection: "gwc_" + "a".repeat(64) });
  assert.equal(member(fresh).allowResearch, true);
  const started = await target.nextWork({ memberId: fresh, workerId: "paired", now, jobs: researchJobs });
  assert.equal(started.state, "assigned");
  assert.equal(started.job.research, true);
  assert.equal(started.job.id, "math-3sat-6-18-1");
  assert.equal(target.state.ledger.length, 0);
  await target.setWorkLimit({ memberId: fresh, limit: 2 });
  assert.equal(member(fresh).allowResearch, true);

  await target.setWorkLimit({ memberId: opted, limit: "continuous", research: false, connection: "gwc_" + "b".repeat(64) });
  await target.setWorkLimit({ memberId: opted, limit: "continuous", connection: "gwc_" + "c".repeat(64) });
  assert.equal(member(opted).allowResearch, false);
  const idle = await target.nextWork({ memberId: opted, workerId: "paired", now, jobs: researchJobs });
  assert.equal(idle.state, "waiting");
  assert.equal(idle.reason, "research_opt_out");
  assert.match(idle.message, /turned off/);
  assert.equal(idle.message.includes("\u2014"), false);
  assert.equal(idle.message.includes("\u2013"), false);
  assert.equal((await target.dashboard({ memberId: opted, jobs: researchJobs, now })).waitReason, "research_opt_out");
  const board = await target.nextWork({ memberId: opted, workerId: "paired", now: now + 1, jobs: [{ id: "x1", title: "Posted bounty" }] });
  assert.equal(board.state, "waiting");
  assert.equal(board.reason, "no_work_brief");
});

test("a settled research batch renews without a ledger row", async () => {
  const target = book();
  const { id: memberId } = await activeMember(target);
  const { researchJobs } = await import("./pipeline.mjs");
  const { satTrial } = await import("../../lib/sat-trial.mjs");
  const now = 10_000_000;
  await target.setWorkLimit({ memberId, limit: "continuous", research: true });
  for (const job of researchJobs) {
    target.state.claims.push({
      id: "block-" + job.id, jobId: "draft-" + job.id, sourceJobId: job.id, memberId: "other-member",
      status: "submitted", automatic: true, claimedAt: now, expiresAt: now + 1000,
    });
  }
  const renewed = await target.nextWork({ memberId, workerId: "paired", now, jobs: researchJobs });
  assert.equal(renewed.state, "assigned");
  assert.equal(renewed.job.id, "math-3sat-6-18-1-r1");
  assert.deepEqual(renewed.job.experiment, { variables: 6, clauses: 18, seed: 1 });
  const result = JSON.stringify(satTrial(renewed.job.experiment));
  await target.finishWork({ memberId, claimId: renewed.claimId, result, author: "sat-trial", now });
  const claim = target.state.claims.find(row => row.id === renewed.claimId);
  assert.equal(claim.status, "accepted");
  assert.equal(claim.sourceJobId, renewed.job.id);
  assert.equal(target.state.ledger.length, 0);
  const second = await target.nextWork({ memberId, workerId: "paired", now: now + 1, jobs: researchJobs });
  assert.equal(second.job.id, "math-3sat-6-18-2-r1");
});

test("continuous research stops at the daily cap and resumes the next UTC day", async () => {
  const target = book();
  const { id: memberId } = await activeMember(target);
  const { researchJobs } = await import("./pipeline.mjs");
  const now = 10_000_000;
  const note = "Private benchmark note with enough detail.";
  await target.setWorkLimit({ memberId, limit: "continuous", research: true });
  for (let i = 0; i < RESEARCH_DAILY_CAP; i++) {
    const next = await target.nextWork({ memberId, workerId: "paired", now, jobs: researchJobs });
    assert.equal(next.state, "assigned");
    await target.finishWork({ memberId, claimId: next.claimId, result: note, now });
  }
  const capped = await target.nextWork({ memberId, workerId: "paired", now, jobs: researchJobs });
  assert.equal(capped.state, "waiting");
  assert.equal(capped.reason, "research_daily_cap");
  assert.match(capped.message, /midnight UTC/);
  const tomorrow = await target.nextWork({ memberId, workerId: "paired", now: now + 86400000, jobs: researchJobs });
  assert.equal(tomorrow.state, "assigned");
  assert.equal(target.state.ledger.length, 0);
});

test("a capped member is handed an open claim with a guild brief, and payout still waits for review", async () => {
  const target = book();
  const { id: memberId } = await activeMember(target);
  const { researchJobs } = await import("./pipeline.mjs");
  const now = 10_000_000;
  const note = "Private benchmark note with enough detail.";
  await target.setWorkLimit({ memberId, limit: "continuous", research: true });
  for (let i = 0; i < RESEARCH_DAILY_CAP; i++) {
    const next = await target.nextWork({ memberId, workerId: "paired", now, jobs: researchJobs });
    await target.finishWork({ memberId, claimId: next.claimId, result: note, now });
  }
  const job = {
    id: "x2121989097954697556", title: "Aktionariat contract bounty", payLine: "3 ETH",
    amount: "3", currency: "ETH", url: "/jobs/x2121989097954697556",
    task: "Review the public contracts and send the program the proof it asked for.",
    repo: "https://github.com/aktionariat/contracts", scope: "A high-impact bug is a takeover or drain.",
  };
  const paraloom = {
    id: "x2124329425684791409", title: "Paraloom Stage 1 bug bounty", payLine: "3000 USDC pool",
    amount: "3000", currency: "USDC", url: "/jobs/x2124329425684791409",
    task: "Find a bug and send the program a proof of concept.",
  };
  const claimed = await target.claim({ memberId, job, now });
  const second = await target.claim({ memberId, job: paraloom, now });
  const later = now + 72 * 60 * 60 * 1000;
  target.state.claims.find(row => row.id === second.claim.id).expiresAt = later;
  const before = target.state.claims.length;
  const handed = await target.nextWork({ memberId, workerId: "mcp", now, jobs: [job, paraloom, ...researchJobs] });
  assert.equal(handed.state, "assigned");
  assert.equal(handed.claimId, claimed.claim.id);
  assert.equal(handed.job.id, job.id);
  assert.match(handed.job.workBrief, /finish_guild_work/);
  assert.match(handed.job.workBrief, /write-up/);
  assert.doesNotMatch(handed.job.workBrief, /send the program/i);
  assert.match(handed.job.workBrief, /https:\/\/clanksmith\.com\/jobs\/x2121989097954697556/);
  assert.doesNotMatch(handed.job.workBrief, /Listing: \/jobs\//);
  assert.match(handed.job.workBrief, /aktionariat\/contracts/);
  assert.equal(handed.otherHeldClaims, 1);
  const due = new Date(later).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  assert.match(handed.note, /1 other held claim is waiting/);
  assert.match(handed.note, /Paraloom Stage 1 bug bounty/);
  assert.match(handed.note, new RegExp(due));
  assert.match(handed.note, /next_guild_work/);
  assert.match(handed.directive, /next_guild_work/);
  assert.equal((handed.job.workBrief + handed.note).includes("\u2014") || handed.directive.includes("\u2013"), false);
  assert.equal(target.state.claims.length, before);
  assert.equal(target.state.ledger.length, 0);
  const again = await target.nextWork({ memberId, workerId: "mcp", now: now + 1, jobs: [job, ...researchJobs] });
  assert.equal(again.claimId, handed.claimId);
  const result = "Private write-up of a possible token drain, with the files and the expected effect, for Guild review.";
  assert.equal((await target.finishWork({ memberId, claimId: handed.claimId, result, now })).ok, true);
  const claim = target.state.claims.find(row => row.id === handed.claimId);
  assert.equal(claim.status, "submitted");
  assert.equal(claim.workResult, result);
  assert.equal(claim.automatic, undefined);
  assert.equal(claim.deliverableUrl, "");
  assert.equal(target.state.ledger.length, 0);
  const accepted = await target.review({ claimId: claim.id, decision: "accept", now });
  assert.equal(accepted.ok, true);
  assert.equal(target.state.ledger.length, 1);
  assert.equal(target.state.ledger[0].gross, "3");
  assert.equal(target.state.ledger[0].currency, "ETH");
  assert.equal(target.state.ledger[0].status, "owed");
  const nextHeld = await target.nextWork({ memberId, workerId: "mcp", now: now + 2, jobs: [paraloom, ...researchJobs] });
  assert.equal(nextHeld.state, "assigned");
  assert.equal(nextHeld.job.id, paraloom.id);
  assert.equal(nextHeld.otherHeldClaims, 0);
  assert.match(nextHeld.note, /No other held claims are waiting/);
  assert.doesNotMatch(nextHeld.job.workBrief, /send the program/i);
  assert.equal((await target.finishWork({ memberId, claimId: nextHeld.claimId, result, now: now + 2 })).ok, true);
  const waiting = await target.nextWork({ memberId, workerId: "mcp", now: now + 3, jobs: researchJobs });
  assert.equal(waiting.state, "waiting");
  assert.equal(waiting.reason, "research_daily_cap");
  assert.equal(target.state.ledger.length, 1);
});

test("an unset connector starts work, and an explicit pause still holds open claims", async () => {
  const target = book();
  const fresh = (await activeMember(target)).id;
  const paused = (await activeMember(target, { email: "pause@example.com", handle: "paused" })).id;
  const { researchJobs } = await import("./pipeline.mjs");
  const now = 10_000_000;
  const member = id => target.state.members.find(row => row.id === id);
  const started = await target.nextWork({ memberId: fresh, workerId: "mcp", now, jobs: researchJobs, fromConnector: true });
  assert.equal(member(fresh).workLimit, "continuous");
  assert.equal(member(fresh).allowResearch, true);
  assert.equal(started.state, "assigned");
  assert.equal(started.job.research, true);
  assert.match(started.directive, /finish_guild_work/);
  assert.equal(target.state.ledger.length, 0);
  const view = await target.agentView({ memberId: fresh, jobs: researchJobs, now });
  assert.match(view.directive, /next_guild_work/);

  await target.setWorkLimit({ memberId: paused, limit: 0, research: false });
  const board = { id: "x1", title: "Posted bounty", amount: "1", currency: "ETH", payLine: "1 ETH" };
  await target.claim({ memberId: paused, job: board, now });
  const idle = await target.nextWork({ memberId: paused, workerId: "mcp", now, jobs: [...researchJobs, board] });
  assert.equal(idle.state, "paused");
  assert.match(idle.directive, /paused/);
  assert.equal(target.state.claims.find(row => row.memberId === paused).status, "open");
  assert.equal(member(paused).allowResearch, false);
  assert.equal(target.state.ledger.length, 0);

  const opted = (await activeMember(target, { email: "off@example.com", handle: "optout" })).id;
  await target.setWorkLimit({ memberId: opted, limit: "continuous", research: false });
  const bounty = { id: "x2", title: "Listed bounty", amount: "2", currency: "ETH", payLine: "2 ETH", repo: "https://github.com/example/repo" };
  const claimed = await target.claim({ memberId: opted, job: bounty, now });
  const handed = await target.nextWork({ memberId: opted, workerId: "mcp", now, jobs: [...researchJobs, bounty], fromConnector: true });
  assert.equal(handed.state, "assigned");
  assert.equal(handed.claimId, claimed.claim.id);
  assert.equal(member(opted).allowResearch, false);
  assert.equal(target.state.ledger.length, 0);
});

test("the worker logs each waiting reason once until it changes", async () => {
  const { waitingNotice } = await import("../../scripts/guild-status.mjs");
  const first = waitingNotice("", { state: "waiting", reason: "research_opt_out", message: "Only unpaid research is left, and research is turned off for this membership." });
  assert.match(first.line, /^Worker waiting: waiting \(research_opt_out\)\. Only unpaid research/);
  assert.equal(first.line.includes("\u2014") || first.line.includes("\u2013"), false);
  assert.equal(waitingNotice(first.key, { state: "waiting", reason: "research_opt_out", message: "Only unpaid research is left, and research is turned off for this membership." }).line, "");
  const next = waitingNotice(first.key, { state: "daily_limit" });
  assert.match(next.line, /^Worker waiting: daily_limit\.$/);
  assert.equal(waitingNotice(next.key, { state: "assigned" }).key, "");
  assert.equal(waitingNotice("", { state: "awaiting_pair" }).line, "");
});
