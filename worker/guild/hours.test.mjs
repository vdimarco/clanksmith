import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { WORK_CAP_MS, WORK_IDLE_MS, claimWorkHours } from "./hours.mjs";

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
  assert.equal(row("accepted").ev, 80);
  assert.equal(row("open").ev, 20);
  assert.equal(row("released").ev, 0);
  assert.equal(row("capped").ev, 50);
  assert.equal(row("old").ev, 80);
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
        ev: 100,
        evPerHour: 66.67,
      },
      {
        workerId: "mcp",
        hours24h: 2,
        hours7d: 6,
        claims: 2,
        submitted: 1,
        accepted: 0,
        ev: 50,
        evPerHour: 8.33,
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
        ev: 100,
        evPerHour: 66.67,
      },
      {
        memberId: "m-bea",
        handle: "bea",
        hours24h: 2,
        hours7d: 6,
        claims: 2,
        submitted: 1,
        accepted: 0,
        ev: 50,
        evPerHour: 8.33,
      },
    ],
    total: {
      hours24h: 3.5,
      hours7d: 7.5,
      claims: 4,
      submitted: 2,
      accepted: 1,
      ev: 150,
      evPerHour: 20,
    },
  });
});
