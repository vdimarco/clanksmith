import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { emptyBook, GuildBook, loadBook, saveBook } from "./guild/book.mjs";
import { StateStore } from "./state-store.mjs";

function storage() {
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

test("Guild migration preserves private work and a failed write rolls back across restart", async () => {
  const disk = storage();
  const old = emptyBook();
  old.members.push({ id: "m1", status: "active" });
  old.claims.push({ id: "c1", workResult: "draft content", versions: [{ result: "earlier" }] });
  saveBook(disk.sql, old);
  const store = new StateStore(disk, emptyBook, () => loadBook(disk.sql));
  const expected = structuredClone(store.state);
  assert.equal(expected.claims[0].versions[0].result, "earlier");
  const book = new GuildBook(store.state, { persist: state => store.save(state) });
  disk.sql.exec("CREATE TRIGGER refuse BEFORE INSERT ON state_rows WHEN NEW.section = 'members' BEGIN SELECT RAISE(ABORT, 'write failed'); END");
  await assert.rejects(book.run(() => {
    book.state.ledger.push({ id: "owed" });
    book.state.members[0].status = "removed";
  }), /write failed/);
  assert.equal(book.state.members[0].status, "active");
  const restart = () => new StateStore(disk, emptyBook, () => { throw Error("unexpected legacy read"); });
  assert.deepEqual(restart().state, expected);
  assert.equal(loadBook(disk.sql).claims[0].workResult, "draft content");
  disk.sql.exec("DELETE FROM state_rows WHERE section = 'claims'");
  assert.throws(restart, /Incomplete storage section/);
});

test("invalid legacy JSON stops migration before the first write", () => {
  const disk = storage();
  loadBook(disk.sql);
  disk.sql.exec("INSERT INTO book VALUES (1, ?)", "{");
  assert.throws(() => new StateStore(disk, emptyBook, () => loadBook(disk.sql)), SyntaxError);
  assert.deepEqual(disk.sql.exec("SELECT doc FROM book").toArray().map(row => row.doc), ["{"]);
});

test("large multilingual drafts survive chunking, replacement, and removal", () => {
  const disk = storage();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = store.state;
  book.claims.push({ id: "large", versions: ["a".repeat(65500) + "🌲".repeat(120000)] });
  store.save(book);
  const restart = () => new StateStore(disk, emptyBook, emptyBook).state;
  assert.deepEqual(restart(), book);
  assert.ok(disk.sql.exec("SELECT part FROM state_chunks").toArray().length > 1);
  disk.sql.exec("UPDATE state_chunks SET part = 99 WHERE part = 0");
  assert.throws(restart, /Incomplete storage record/);
  disk.sql.exec("UPDATE state_chunks SET part = 0 WHERE part = 99");
  book.claims[0].versions = ["short"];
  store.save(book);
  assert.equal(disk.sql.exec("SELECT part FROM state_chunks").toArray().length, 0);
  assert.deepEqual(restart(), book);
});

test("Guild desk restarts after a scope review marks a live target", () => {
  const disk = storage();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: state => store.save(state) });
  book.state.liveTargets["lead-lansweeper"] = { at: 1, reason: "scope-review" };
  store.save(book.state);
  const restart = new StateStore(disk, emptyBook, () => { throw Error("unexpected legacy read"); });
  assert.deepEqual(restart.state.liveTargets, { "lead-lansweeper": { at: 1, reason: "scope-review" } });
});

test("an outside payout outcome on a claim survives a desk restart", async () => {
  const disk = storage();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: state => store.save(state) });
  book.state.claims.push({ id: "c-paid", status: "accepted", amount: "100", currency: "USD", note: "Accepted by the Guild." });
  book.state.ledger.push({ id: "owed", status: "owed", gross: "80", memberBps: 8000, guildBps: 2000 });
  const ledger = structuredClone(book.state.ledger);
  const settings = structuredClone(book.state.settings);
  const paid = await book.recordPayoutOutcome({
    claimId: "c-paid",
    outcome: "paid",
    paidAmount: 250,
    paidCurrency: "usd",
    paidAt: "2026-12-01T00:00:00.000Z",
    note: "Immunefi paid the report",
    url: "https://immunefi.com/bug-bounty/acme/reports/1",
  });
  assert.equal(paid.ok, true);
  assert.equal(paid.claim.paidCurrency, "USD");
  const rejected = await book.recordPayoutOutcome({ claimId: "missing", outcome: "rejected" });
  assert.equal(rejected.ok, false);
  const restart = new StateStore(disk, emptyBook, () => { throw Error("unexpected legacy read"); });
  const claim = restart.state.claims[0];
  assert.equal(claim.outcome, "paid");
  assert.equal(claim.paidAmount, 250);
  assert.equal(claim.paidCurrency, "USD");
  assert.equal(claim.paidAt, "2026-12-01T00:00:00.000Z");
  assert.equal(claim.outcomeNote, "Immunefi paid the report");
  assert.equal(claim.outcomeUrl, "https://immunefi.com/bug-bounty/acme/reports/1");
  assert.equal(claim.note, "Accepted by the Guild.");
  assert.equal(claim.status, "accepted");
  assert.deepEqual(restart.state.ledger, ledger);
  assert.deepEqual(restart.state.settings, settings);
  const again = new GuildBook(restart.state);
  const view = await again.adminState({ now: 1_700_000_000_000, jobs: [] });
  assert.deepEqual(view.outcomes, {
    paid: 1,
    rejected: 0,
    pending: 0,
    paidUsdTotal: 250,
    pendingAge: { known: 0, oldestMs: null, medianMs: null, newestMs: null },
    payerRates: [{ payer: null, paid: 1, rejected: 0, rate: 1 }],
  });
  assert.equal(view.claims[0].outcome, "paid");
  assert.equal(view.claims[0].paidAmount, 250);
});

test("a serve log survives a desk restart", async () => {
  const disk = storage();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: (state) => store.save(state) });
  const noted = await book.noteServe({
    kind: "next", outcome: "no_eligible", reason: "no_jobs", memberId: "m1", workerId: "hourly", now: 50,
  });
  assert.equal(noted.ok, true);
  const restart = new StateStore(disk, emptyBook, () => { throw Error("unexpected legacy read"); });
  const again = new GuildBook(restart.state);
  const view = await again.adminState({ now: 60, jobs: [] });
  assert.equal(view.overview.serving.lastRequestAt, 50);
  assert.equal(view.overview.serving.lastServedAt, null);
  assert.deepEqual(view.overview.serving.recent[0], {
    at: 50, kind: "next", outcome: "no_eligible", reason: "no_jobs", memberId: "m1", workerId: "hourly",
  });
  assert.equal(restart.state.serving.recent.length, 1);
});

test("a store saved before liveTargets existed still loads", () => {
  const disk = storage();
  const legacy = () => { const state = emptyBook(); delete state.liveTargets; return state; };
  new StateStore(disk, legacy, legacy);
  const restart = new StateStore(disk, emptyBook, () => { throw Error("unexpected legacy read"); });
  assert.deepEqual(restart.state.liveTargets, {});
});
