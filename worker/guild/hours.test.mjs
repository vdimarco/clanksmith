import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { StateStore } from "../state-store.mjs";
import { GuildBook, emptyBook } from "./book.mjs";
import { WORK_CAP_MS, WORK_IDLE_MS, claimWorkHours, claimWorkMs, summarizeWorkerHours } from "./hours.mjs";

const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const NOW = Date.parse("2026-12-12T12:00:00.000Z");

test("work hours follow the serve, the close, the cap, and recorded idle gaps", () => {
  assert.equal(WORK_CAP_MS, 4 * HOUR);
  assert.equal(WORK_IDLE_MS, 45 * MIN);

  const submitted = {
    status: "submitted",
    claimedAt: NOW - 3 * HOUR,
    servedAt: NOW - HOUR,
    submittedAt: NOW,
    expiresAt: NOW + 10 * HOUR,
  };
  assert.equal(claimWorkHours(submitted, NOW), 1);

  const open = {
    status: "open",
    claimedAt: NOW - 30 * MIN,
    servedAt: NOW - 30 * MIN,
    expiresAt: NOW + 24 * HOUR,
  };
  assert.equal(claimWorkHours(open, NOW), 0.5);
  assert.equal(claimWorkHours(open, NOW + 30 * MIN), 1);

  const released = {
    status: "released",
    servedAt: NOW - 3 * HOUR,
    releasedAt: NOW - HOUR,
    expiresAt: NOW + 20 * HOUR,
    submittedAt: 0,
  };
  assert.equal(claimWorkHours(released, NOW), 2);

  const expired = {
    status: "expired",
    servedAt: NOW - 90 * MIN,
    expiresAt: NOW - 30 * MIN,
    submittedAt: 0,
  };
  assert.equal(claimWorkHours(expired, NOW), 1);

  const lapsed = {
    status: "open",
    servedAt: NOW - 2 * HOUR,
    expiresAt: NOW - HOUR,
  };
  assert.equal(claimWorkHours(lapsed, NOW), 1);

  const capped = {
    status: "submitted",
    servedAt: NOW - 48 * HOUR,
    submittedAt: NOW,
  };
  assert.equal(claimWorkHours(capped, NOW), 4);

  const idle = {
    status: "submitted",
    servedAt: NOW - 7 * HOUR,
    progressAt: NOW - 7 * HOUR + 20 * MIN,
    workerSeenAt: NOW - 7 * HOUR + 30 * MIN,
    submittedAt: NOW,
  };
  assert.equal(claimWorkHours(idle, NOW), 0.5);
  assert.equal(idle.workHours, undefined);

  const unserved = { status: "open", claimedAt: NOW - 15 * MIN, expiresAt: NOW + HOUR };
  assert.equal(claimWorkHours(unserved, NOW), 0.25);
});

test("a failed claim ends at failedAt and counts as released, not expired", () => {
  const servedAt = NOW - 40 * MIN;
  const failedFast = {
    status: "failed",
    workerId: "fast-fail",
    memberId: "m-fast",
    claimedAt: servedAt,
    servedAt,
    failedAt: servedAt + 15 * 1000,
    expiresAt: servedAt + 30 * MIN,
    submittedAt: 0,
  };
  // 15 seconds of real work. The 30 minute window must not count.
  assert.equal(claimWorkMs(failedFast, NOW), 15 * 1000);
  assert.equal(claimWorkHours(failedFast, NOW), 0);

  const failedShort = {
    status: "failed",
    workerId: "short-fail",
    memberId: "m-short",
    claimedAt: servedAt,
    servedAt,
    failedAt: servedAt + 3 * MIN,
    expiresAt: servedAt + 30 * MIN,
    submittedAt: 0,
  };
  assert.equal(claimWorkMs(failedShort, NOW), 3 * MIN);
  assert.equal(claimWorkHours(failedShort, NOW), 0.05);

  const failedUnstamped = {
    status: "failed",
    workerId: "unstamped-fail",
    memberId: "m-unstamped",
    claimedAt: NOW - 30 * MIN,
    servedAt: NOW - 30 * MIN,
    expiresAt: NOW,
    submittedAt: 0,
  };
  assert.equal(claimWorkHours(failedUnstamped, NOW), 0.5);

  const expired = {
    status: "expired",
    workerId: "expired-claim",
    memberId: "m-expired",
    claimedAt: NOW - 90 * MIN,
    servedAt: NOW - 90 * MIN,
    expiresAt: NOW - 30 * MIN,
    submittedAt: 0,
  };
  const lapsed = {
    status: "open",
    workerId: "lapsed-claim",
    memberId: "m-lapsed",
    claimedAt: NOW - 2 * HOUR,
    servedAt: NOW - 2 * HOUR,
    expiresAt: NOW - HOUR,
  };
  assert.equal(claimWorkHours(expired, NOW), 1);
  assert.equal(claimWorkHours(lapsed, NOW), 1);

  const summary = summarizeWorkerHours({
    claims: [failedFast, failedShort, failedUnstamped, expired, lapsed],
    now: NOW,
  });
  const row = (id) => summary.workers.find((worker) => worker.workerId === id);

  const fast = row("fast-fail");
  assert.equal(fast.hours24h, 0);
  assert.equal(fast.hours24hByEnd.released, 0);
  assert.equal(fast.hours24hByEnd.expired, 0);

  const short = row("short-fail");
  assert.equal(short.hours24h, 0.05);
  assert.equal(short.hours7d, 0.05);
  assert.deepEqual(short.hours24hByEnd, { submitted: 0, rework_restored: 0, released: 0.05, expired: 0, open: 0 });

  const unstamped = row("unstamped-fail");
  assert.equal(unstamped.hours24h, 0.5);
  assert.deepEqual(unstamped.hours24hByEnd, { submitted: 0, rework_restored: 0, released: 0.5, expired: 0, open: 0 });

  assert.deepEqual(row("expired-claim").hours24hByEnd, { submitted: 0, rework_restored: 0, released: 0, expired: 1, open: 0 });
  assert.deepEqual(row("lapsed-claim").hours24hByEnd, { submitted: 0, rework_restored: 0, released: 0, expired: 1, open: 0 });
});

test("admin JSON reports work hours, the 7 day cohort, and ev per hour", async () => {
  const book = new GuildBook();
  book.state.members.push(
    { id: "m-ada", email: "ada@example.com", handle: "ada", status: "active" },
    { id: "m-bea", email: "bea@example.com", handle: "bea", status: "active" },
  );
  const priced = (extra) => ({
    amount: "100",
    currency: "USD",
    payerScore: 1,
    grade: { score: 100 },
    ...extra,
  });
  book.state.claims.push(
    priced({
      id: "accepted",
      memberId: "m-ada",
      handle: "ada",
      workerId: "grokbot-hourly-d56d6584",
      status: "accepted",
      claimedAt: NOW - 2 * HOUR,
      servedAt: NOW - 2 * HOUR,
      submittedAt: NOW - HOUR,
      expiresAt: NOW + 24 * HOUR,
    }),
    priced({
      id: "open",
      memberId: "m-ada",
      handle: "ada",
      workerId: "grokbot-hourly-d56d6584",
      status: "open",
      claimedAt: NOW - 30 * MIN,
      servedAt: NOW - 30 * MIN,
      expiresAt: NOW + 24 * HOUR,
    }),
    priced({
      id: "released",
      memberId: "m-bea",
      handle: "bea",
      workerId: "mcp",
      status: "released",
      claimedAt: NOW - 3 * HOUR,
      servedAt: NOW - 3 * HOUR,
      releasedAt: NOW - HOUR,
      submittedAt: 0,
      expiresAt: NOW + 24 * HOUR,
    }),
    priced({
      id: "capped",
      memberId: "m-bea",
      handle: "bea",
      workerId: "mcp",
      status: "submitted",
      claimedAt: NOW - 48 * HOUR,
      servedAt: NOW - 48 * HOUR,
      submittedAt: NOW,
      expiresAt: NOW + HOUR,
    }),
    priced({
      id: "old",
      memberId: "m-bea",
      handle: "bea",
      workerId: "mcp",
      status: "accepted",
      claimedAt: NOW - 10 * 24 * HOUR,
      servedAt: NOW - 10 * 24 * HOUR,
      submittedAt: NOW - 10 * 24 * HOUR + HOUR,
    }),
  );

  const view = await book.adminState({ now: NOW, jobs: [] });
  const row = (id) => view.claims.find((claim) => claim.id === id);
  assert.equal(row("accepted").workHours, 1);
  assert.equal(row("open").workHours, 0.5);
  assert.equal(row("released").workHours, 2);
  assert.equal(row("capped").workHours, 4);
  assert.equal(row("old").workHours, 1);
  assert.equal(row("accepted").ev, 20);
  assert.equal(row("open").ev, 5);
  assert.equal(row("released").ev, 0);
  assert.equal(row("capped").ev, 12.5);
  assert.equal(row("old").ev, 20);
  assert.equal(book.state.claims.every((claim) => claim.workHours === undefined), true);
  assert.equal(book.state.settings.memberBps, 8000);
  assert.equal(book.state.ledger.length, 0);

  assert.deepEqual(view.overview.workerHours, {
    workers: [
      {
        workerId: "grokbot-hourly-d56d6584",
        hours24h: 1.5,
        hours7d: 1.5,
        claims: 2,
        submitted: 1,
        accepted: 1,
        ev: 25,
        evPerHour: 16.67,
        hours24hByEnd: { submitted: 1, rework_restored: 0, released: 0, expired: 0, open: 0.5 },
      },
      {
        workerId: "mcp",
        hours24h: 2,
        hours7d: 6,
        claims: 2,
        submitted: 1,
        accepted: 0,
        ev: 12.5,
        evPerHour: 2.08,
        hours24hByEnd: { submitted: 0, rework_restored: 0, released: 2, expired: 0, open: 0 },
      },
    ],
    members: [
      {
        memberId: "m-ada",
        handle: "ada",
        hours24h: 1.5,
        hours7d: 1.5,
        claims: 2,
        submitted: 1,
        accepted: 1,
        ev: 25,
        evPerHour: 16.67,
      },
      {
        memberId: "m-bea",
        handle: "bea",
        hours24h: 2,
        hours7d: 6,
        claims: 2,
        submitted: 1,
        accepted: 0,
        ev: 12.5,
        evPerHour: 2.08,
      },
    ],
    total: {
      hours24h: 3.5,
      hours7d: 7.5,
      claims: 4,
      submitted: 2,
      accepted: 1,
      ev: 37.5,
      evPerHour: 5,
    },
  });
});

function memoryDisk() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query, ...args) {
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows, [Symbol.iterator]: () => rows.values() };
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try { fn(); db.exec("COMMIT"); }
      catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
}

async function activeMember(target, fields) {
  const joined = await target.upsertJoin({
    email: fields.email,
    handle: fields.handle,
    skills: "",
    agent: "claude-code",
    payout: "member.near",
    now: 1,
  });
  await target.saveLink({ memberId: joined.member.id, tokenHash: "hash-" + joined.member.id, expiresAt: 10_000, now: 1 });
  const entered = await target.consumeLink({
    tokenHash: "hash-" + joined.member.id,
    sessionHash: "session-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "agent-hash-" + joined.member.id,
    agentToken: "gld_secret_" + joined.member.id,
    now: 2,
  });
  return entered.member;
}

function endHours(row) {
  return Object.values(row.hours24hByEnd).reduce((sum, hours) => sum + hours, 0);
}

test("a declined rework hold keeps its worked time once and the outcome split sums to the total", async () => {
  const servedAt = NOW - 3 * HOUR;
  const submittedAt = NOW - 2 * HOUR;
  const reworkAt = NOW - 30 * MIN;
  const workerId = "hourly-rework";
  const draft = "Reviewed the local checkout. The note names a file and a failing test.";
  const grade = { score: 25, rationale: "No reproduction.", flags: ["no PoC"], source: "model" };
  const decoy = {
    id: "lead-live-web",
    title: "Production web",
    workBrief: "Do not touch production.",
    testMode: "live",
    validUntil: NOW + 24 * HOUR,
    payLine: "$3000 posted reward",
    amount: "3000",
    currency: "USD",
  };
  const disk = memoryDisk();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: (state) => store.save(state) });
  const member = await activeMember(book, { email: "hours@example.com", handle: "hours" });
  await book.setWorkLimit({ memberId: member.id, limit: "continuous", now: reworkAt });
  book.state.claims.push({
    id: "rework-hours",
    memberId: member.id,
    workerId: "other-worker",
    automatic: true,
    status: "submitted",
    jobId: "draft-gh-expensify-hours",
    sourceJobId: "gh-expensify-hours",
    title: "Proposal draft: Hours",
    claimedAt: servedAt,
    servedAt,
    expiresAt: NOW + 24 * HOUR,
    submittedAt,
    payLine: "Private draft for review",
    amount: "",
    currency: "",
    workResult: draft,
    grade,
  });

  const handed = await book.nextWork({ memberId: member.id, workerId, now: reworkAt, jobs: [decoy] });
  assert.equal(handed.state, "assigned");
  assert.equal(handed.claimId, "rework-hours");

  const openView = await book.adminState({ now: NOW, jobs: [decoy] });
  const openWorker = openView.overview.workerHours.workers.find((row) => row.workerId === workerId);
  assert.equal(openWorker.hours24h, 1.5);
  assert.equal(openWorker.hours24hByEnd.submitted, 1);
  assert.equal(openWorker.hours24hByEnd.open, 0.5);
  assert.equal(Math.round(endHours(openWorker) * 100) / 100, openWorker.hours24h);

  const declined = await book.declineWork({
    memberId: member.id,
    claimId: handed.claimId,
    workerId,
    attemptId: handed.attemptId,
    reason: "I won't fabricate a bug.",
    now: NOW,
  });
  assert.equal(declined.restored, true);
  const claim = book.state.claims.find((row) => row.id === "rework-hours");
  assert.equal(claim.status, "submitted");
  assert.equal(claim.submittedAt, submittedAt);

  const view = await book.adminState({ now: NOW, jobs: [decoy] });
  const worker = view.overview.workerHours.workers.find((row) => row.workerId === workerId);
  assert.equal(view.claims.find((row) => row.id === "rework-hours").workHours, 1.5);
  assert.equal(worker.hours24h, 1.5);
  assert.equal(worker.hours24hByEnd.submitted, 1);
  assert.equal(worker.hours24hByEnd.rework_restored, 0.5);
  assert.equal(worker.hours24hByEnd.released, 0);
  assert.equal(worker.hours24hByEnd.expired, 0);
  assert.equal(worker.hours24hByEnd.open, 0);
  assert.equal(Math.round(endHours(worker) * 100) / 100, worker.hours24h);

  const again = await book.adminState({ now: NOW, jobs: [decoy] });
  const againWorker = again.overview.workerHours.workers.find((row) => row.workerId === workerId);
  assert.equal(againWorker.hours24h, 1.5);
  assert.equal(againWorker.hours24hByEnd.rework_restored, 0.5);

  const restarted = new GuildBook(new StateStore(disk, emptyBook, () => { throw new Error("unexpected legacy read"); }).state);
  const saved = await restarted.adminState({ now: NOW, jobs: [decoy] });
  const savedWorker = saved.overview.workerHours.workers.find((row) => row.workerId === workerId);
  assert.equal(savedWorker.hours24h, 1.5);
  assert.equal(savedWorker.hours24hByEnd.submitted, 1);
  assert.equal(savedWorker.hours24hByEnd.rework_restored, 0.5);
  assert.equal(Math.round(endHours(savedWorker) * 100) / 100, savedWorker.hours24h);
});

test("an open rework with no worker activity since the return adds no hours", async () => {
  const book = new GuildBook();
  book.state.members.push({ id: "m-ada", email: "ada@example.com", handle: "ada", status: "active" });
  const claimedAt = NOW - 20 * HOUR;
  const servedAt = NOW - 5 * HOUR;
  const submittedAt = NOW - 4 * HOUR;
  const returnedAt = NOW - 3 * HOUR;
  book.state.claims.push({
    id: "idle-rework",
    memberId: "m-ada",
    handle: "ada",
    workerId: "hourly-rework",
    status: "submitted",
    title: "Proposal draft: Idle rework",
    claimedAt,
    servedAt,
    submittedAt,
    expiresAt: NOW + 24 * HOUR,
    // A stamp from the original claim, before the return. Not work on the rework.
    workerSeenAt: claimedAt,
    amount: "100",
    currency: "USD",
    payerScore: 1,
    grade: { score: 20 },
    workResult: "Reviewed the local checkout. The note names a file and a failing test.",
  });

  const returned = await book.returnToRework({
    claimId: "idle-rework",
    note: "Returned for rework. Grade 20 is below 40.",
    now: returnedAt,
  });
  assert.equal(returned.ok, true);
  const claim = book.state.claims.find((row) => row.id === "idle-rework");
  assert.equal(claim.status, "open");
  assert.equal(claim.reworkAt, returnedAt);
  assert.equal(claim.servedAt, undefined);
  assert.equal(claim.progressAt, undefined);

  const idle = await book.adminState({ now: NOW, jobs: [] });
  const idleRow = idle.claims.find((row) => row.id === "idle-rework");
  // One hour of pre-return work, counted once. The three open hours since the return add 0.
  assert.equal(idleRow.workHours, 1);
  assert.equal(idle.overview.workerHours.total.hours7d, 1);
  assert.equal(idle.overview.workerHours.total.hours24h, 1);

  claim.servedAt = returnedAt;
  claim.workerSeenAt = returnedAt;
  claim.progressAt = returnedAt + 20 * MIN;
  const active = await book.adminState({ now: returnedAt + 30 * MIN, jobs: [] });
  const activeRow = active.claims.find((row) => row.id === "idle-rework");
  // The same pre-return hour, plus 30 minutes of activity after the return. Not counted twice.
  assert.equal(activeRow.workHours, 1.5);
  assert.equal(active.overview.workerHours.total.hours7d, 1.5);

  const takeover = {
    status: "open",
    claimedAt,
    submittedAt: 0,
    expiresAt: NOW + 24 * HOUR,
    reworkAt: returnedAt,
    workerSeenAt: claimedAt,
    workHolds: [{ start: servedAt, end: submittedAt, outcome: "submitted" }],
    events: [{ at: returnedAt + 15 * MIN, label: "Took over. The previous worker made no draft progress." }],
  };
  // The takeover is activity. The prior hour is still counted once, and the idle cap is not.
  assert.equal(claimWorkHours(takeover, returnedAt + 30 * MIN), 1.25);
});
