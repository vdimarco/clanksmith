import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { GuildBook, emptyBook, AUTO_REGRADE_BATCH, AUTO_REGRADE_COOLDOWN_MS } from "./book.mjs";
import { sweepAutoRegrade } from "../guild.mjs";
import { StateStore } from "../state-store.mjs";

const WRITEUP = "No issue found after reviewing worker/guild/grade.mjs at commit abc1234. I ran npm test. 12 passed. Expected the gate to hold. Actual: it held.";
const BRIEF = "Review the grade gate and name the file you read.";
const KEY = "grade-test-key";

function claim(id, extra = {}) {
  return {
    id,
    status: "submitted",
    submittedAt: 1,
    submissionRevision: 4,
    workResult: WRITEUP,
    grade: { score: 58, rationale: "Thin notes.", flags: ["short write-up"], source: "heuristic" },
    ...extra,
    id,
  };
}

function modelFetch(score, seen) {
  return async (_url, init) => {
    seen.push(JSON.parse(init.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ score, rationale: "The note names a file and a commit.", flags: [] }) } }],
      }),
    };
  };
}

function gradingEnv(book, fetchImpl) {
  return {
    GUILD_BOOK: book,
    HERMES_API_KEY: KEY,
    REPLY_MODEL: "x-ai/grok-4.3",
    GUILD_FETCH: fetchImpl,
  };
}

function captureLogs(fn) {
  const lines = [];
  const original = console.log;
  console.log = (line) => lines.push(String(line));
  return Promise.resolve()
    .then(fn)
    .finally(() => { console.log = original; })
    .then((value) => ({ value, lines }));
}

function regradeLog(lines) {
  return lines.map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).find((row) => row?.event === "guild.auto_regrade");
}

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

test("auto-regrade upgrades heuristic submitted claims and keeps the previous grade", async () => {
  const book = new GuildBook();
  const proofWriteup = WRITEUP + " Proof note.";
  book.state.claims.push(
    claim("paid-lead", { submittedAt: 10, reviewBrief: BRIEF }),
    claim("proof-note", {
      submittedAt: 20,
      reviewBrief: BRIEF,
      proof: { writeup: proofWriteup },
      workResult: "do not grade this proof body",
    }),
    claim("prize-plan", { submittedAt: 1, prizeProject: "letters" }),
    claim("already-model", { submittedAt: 2, grade: { score: 90, rationale: "Model.", flags: [], source: "model", model: "x-ai/grok-4.3" } }),
    claim("verified", { submittedAt: 3, grade: { score: 97, rationale: "Kernel.", flags: [], source: "verified" } }),
    claim("blank", { submittedAt: 4, workResult: "   " }),
    claim("still-open", { submittedAt: 5, status: "open" }),
    claim("market", { submittedAt: 6, marketDraft: true }),
    claim("practice", { submittedAt: 7, practice: true }),
    claim("no-grade", { submittedAt: 8, grade: undefined }),
  );
  const seen = [];
  const saved = [];
  const original = book.saveGrade.bind(book);
  book.saveGrade = (args) => {
    saved.push(args);
    return original(args);
  };
  const { value, lines } = await captureLogs(() => sweepAutoRegrade(
    gradingEnv(book, modelFetch(81, seen)),
    { now: 5000 },
  ));
  assert.equal(value.ok, true);
  assert.deepEqual(
    { checked: value.checked, upgraded: value.upgraded, skipped: value.skipped, failed: value.failed },
    { checked: 2, upgraded: 2, skipped: 0, failed: 0 },
  );
  assert.equal(value.upgraded + value.skipped + value.failed, value.checked);
  assert.deepEqual(saved.map((row) => row.claimId), ["paid-lead", "proof-note"]);
  assert.equal(saved.every((row) => row.keepHistory === true && row.submissionRevision === 4), true);
  assert.equal(seen.length, 2);
  assert.deepEqual(JSON.parse(seen[0].messages[1].content), { brief: BRIEF, draft: WRITEUP });
  assert.deepEqual(JSON.parse(seen[1].messages[1].content), { brief: BRIEF, draft: proofWriteup });
  assert.equal(seen[0].messages[1].content.includes("do not grade this proof body"), false);

  const paid = book.state.claims.find((row) => row.id === "paid-lead");
  assert.equal(paid.status, "submitted");
  assert.equal(paid.submissionRevision, 4);
  assert.equal(paid.grade.score, 81);
  assert.equal(paid.grade.source, "model");
  assert.equal(paid.grade.model, "x-ai/grok-4.3");
  assert.equal(paid.grade.briefUsed, true);
  assert.equal(paid.gradeHistory.length, 1);
  assert.equal(paid.gradeHistory[0].score, 58);
  assert.equal(paid.gradeHistory[0].source, "heuristic");
  assert.equal(paid.gradeHistory[0].at, 5000);
  const proof = book.state.claims.find((row) => row.id === "proof-note");
  assert.equal(proof.grade.source, "model");
  assert.equal(proof.grade.score, 81);
  assert.equal(proof.gradeHistory[0].source, "heuristic");
  for (const id of ["prize-plan", "already-model", "verified", "blank", "still-open", "market", "practice"]) {
    const row = book.state.claims.find((item) => item.id === id);
    assert.equal(row.grade.source, id === "already-model" ? "model" : id === "verified" ? "verified" : "heuristic");
    assert.equal(row.gradeHistory, undefined);
  }
  assert.equal(book.state.claims.find((row) => row.id === "already-model").grade.score, 90);
  assert.equal(book.state.claims.find((row) => row.id === "verified").grade.score, 97);
  assert.equal(book.state.claims.find((row) => row.id === "no-grade").grade, undefined);
  assert.equal(book.state.ledger.length, 0);
  assert.deepEqual(Object.keys(book.state.autoRegrade).sort(), ["paid-lead", "proof-note"]);
  assert.equal(JSON.stringify(book.state.autoRegrade).includes(WRITEUP), false);
  const line = regradeLog(lines);
  assert.deepEqual(
    { checked: line.checked, upgraded: line.upgraded, skipped: line.skipped, failed: line.failed },
    { checked: 2, upgraded: 2, skipped: 0, failed: 0 },
  );
  assert.equal(JSON.stringify(line).includes(WRITEUP), false);
  assert.equal(JSON.stringify(line).includes(KEY), false);
  assert.equal(lines.join("\n").includes(KEY), false);
  assert.match(readFileSync(new URL("./object.mjs", import.meta.url), "utf8"), /leaseAutoRegrade/);
  assert.equal(Object.hasOwn(emptyBook(), "autoRegrade"), true);
});

test("auto-regrade grades at most three submitted claims per run", async () => {
  const capped = new GuildBook();
  for (let i = 0; i < 4; i += 1) capped.state.claims.push(claim("cap-" + i, { submittedAt: i + 1 }));
  const leased = await capped.leaseAutoRegrade({ now: 10, limit: 100 });
  assert.equal(AUTO_REGRADE_BATCH, 3);
  assert.equal(leased.claims.length, 3);
  assert.equal(leased.capped, true);
  assert.deepEqual(leased.claims.map((row) => row.id), ["cap-0", "cap-1", "cap-2"]);

  const book = new GuildBook();
  book.state.claims.push(
    claim("p", { submittedAt: 0, prizeProject: "letters" }),
    claim("b", { submittedAt: 20 }),
    claim("a", { submittedAt: 10 }),
    claim("c", { submittedAt: 30 }),
    claim("e", { submittedAt: 50 }),
    claim("d", { submittedAt: 40 }),
  );
  const seen = [];
  const first = await sweepAutoRegrade(gradingEnv(book, modelFetch(77, seen)), { now: 100 });
  assert.equal(first.checked, 3);
  assert.equal(first.upgraded, 3);
  assert.equal(seen.length, 3);
  assert.deepEqual(["a", "b", "c"].map((id) => book.state.claims.find((row) => row.id === id).grade.source), ["model", "model", "model"]);
  assert.equal(book.state.claims.find((row) => row.id === "d").grade.source, "heuristic");
  assert.equal(book.state.claims.find((row) => row.id === "e").grade.source, "heuristic");
  assert.equal(book.state.claims.find((row) => row.id === "p").grade.source, "heuristic");
  assert.equal(book.state.claims.find((row) => row.id === "d").grade.score, 58);

  const second = await sweepAutoRegrade(gradingEnv(book, modelFetch(77, seen)), { now: 110 });
  assert.equal(second.checked, 2);
  assert.equal(second.upgraded, 2);
  assert.equal(seen.length, 5);
  assert.equal(book.state.claims.find((row) => row.id === "d").grade.source, "model");
  assert.equal(book.state.claims.find((row) => row.id === "e").grade.source, "model");
  assert.equal(book.state.claims.find((row) => row.id === "a").gradeHistory.length, 1);
  assert.equal(book.state.ledger.length, 0);
});

test("a heuristic fallback or grade error leaves the stored grade untouched", async () => {
  const fallbackBook = new GuildBook();
  const priorHistory = [{ score: 40, source: "heuristic", rationale: "Older.", flags: [], at: 1 }];
  fallbackBook.state.claims.push(claim("fallback", { gradeHistory: priorHistory }));
  const before = structuredClone(fallbackBook.state.claims[0].grade);
  let fetches = 0;
  const fallback = await sweepAutoRegrade(gradingEnv(fallbackBook, async () => {
    fetches += 1;
    throw new Error("provider timeout");
  }), { now: 800 });
  assert.equal(fetches, 1);
  assert.deepEqual(
    { checked: fallback.checked, upgraded: fallback.upgraded, skipped: fallback.skipped, failed: fallback.failed },
    { checked: 1, upgraded: 0, skipped: 1, failed: 0 },
  );
  assert.deepEqual(fallbackBook.state.claims[0].grade, before);
  assert.deepEqual(fallbackBook.state.claims[0].gradeHistory, priorHistory);
  assert.equal(fallbackBook.state.claims[0].status, "submitted");
  assert.equal(fallbackBook.state.autoRegrade.fallback, 800);

  const errorBook = new GuildBook();
  errorBook.state.claims.push(claim("save-fails"));
  const savedGrade = structuredClone(errorBook.state.claims[0].grade);
  errorBook.saveGrade = () => { throw new Error("grade store unavailable"); };
  const seen = [];
  const { value, lines } = await captureLogs(() => sweepAutoRegrade(
    gradingEnv(errorBook, modelFetch(81, seen)),
    { now: 900 },
  ));
  assert.equal(seen.length, 1);
  assert.deepEqual(
    { checked: value.checked, upgraded: value.upgraded, skipped: value.skipped, failed: value.failed },
    { checked: 1, upgraded: 0, skipped: 0, failed: 1 },
  );
  assert.deepEqual(errorBook.state.claims[0].grade, savedGrade);
  assert.equal(errorBook.state.claims[0].gradeHistory, undefined);
  assert.equal(errorBook.state.ledger.length, 0);
  const line = regradeLog(lines);
  assert.equal(line.failed, 1);
  assert.equal(JSON.stringify(line).includes(WRITEUP), false);
  assert.equal(JSON.stringify(line).includes(KEY), false);
  const again = await sweepAutoRegrade(gradingEnv(errorBook, modelFetch(81, seen)), { now: 901 });
  assert.equal(again.checked, 0);
  assert.equal(seen.length, 1);
  assert.deepEqual(errorBook.state.claims[0].grade, savedGrade);
});

test("auto-regrade cooldown survives a state-store restart", async () => {
  const disk = storage();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: (state) => store.save(state) });
  book.state.claims.push(claim("claim-heuristic", { submittedAt: 10, submissionRevision: 2 }));
  const start = 1_700_000_000_000;
  const first = await sweepAutoRegrade(gradingEnv(book, async () => {
    throw new Error("provider down");
  }), { now: start });
  assert.equal(first.skipped, 1);
  assert.equal(book.state.claims[0].grade.source, "heuristic");
  assert.equal(book.state.claims[0].grade.score, 58);
  assert.equal(book.state.autoRegrade["claim-heuristic"], start);

  const restarted = new StateStore(disk, emptyBook, () => { throw new Error("unexpected legacy read"); });
  const again = new GuildBook(restarted.state, { persist: (state) => restarted.save(state) });
  assert.equal(Object.keys(again.state).sort().join(), Object.keys(emptyBook()).sort().join());
  assert.equal(again.state.autoRegrade["claim-heuristic"], start);
  assert.equal(again.state.claims[0].grade.score, 58);
  assert.equal(again.state.claims[0].grade.source, "heuristic");

  let calls = 0;
  const blocked = await sweepAutoRegrade(gradingEnv(again, async () => {
    calls += 1;
    return modelFetch(81, [])();
  }), { now: start + AUTO_REGRADE_COOLDOWN_MS - 1 });
  assert.equal(blocked.checked, 0);
  assert.equal(calls, 0);
  assert.equal(again.state.claims[0].grade.score, 58);
  assert.equal(again.state.claims[0].gradeHistory, undefined);

  const ready = await sweepAutoRegrade(gradingEnv(again, modelFetch(81, [])), { now: start + AUTO_REGRADE_COOLDOWN_MS });
  assert.equal(ready.checked, 1);
  assert.equal(ready.upgraded, 1);
  assert.equal(again.state.claims[0].grade.source, "model");
  assert.equal(again.state.claims[0].grade.score, 81);
  assert.equal(again.state.claims[0].gradeHistory[0].score, 58);
  assert.equal(again.state.claims[0].gradeHistory[0].source, "heuristic");
  assert.equal(again.state.claims[0].submissionRevision, 2);
  assert.equal(again.state.ledger.length, 0);

  const finalStore = new StateStore(disk, emptyBook, () => { throw new Error("unexpected legacy read"); });
  const restored = new GuildBook(finalStore.state);
  assert.equal(restored.state.claims[0].grade.source, "model");
  assert.equal(restored.state.claims[0].grade.score, 81);
  assert.equal(restored.state.claims[0].gradeHistory[0].source, "heuristic");
  assert.equal(restored.state.autoRegrade["claim-heuristic"], start + AUTO_REGRADE_COOLDOWN_MS);
  assert.equal(Object.keys(restored.state).sort().join(), Object.keys(emptyBook()).sort().join());
});

test("scheduled guild maintenance runs the auto-regrade pass", async () => {
  const { register } = await import("node:module");
  const hook = `export async function resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return { url: "data:text/javascript," + encodeURIComponent("export class DurableObject {}"), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }`;
  register("data:text/javascript," + encodeURIComponent(hook));
  const worker = (await import("../index.js")).default;
  const book = new GuildBook();
  const logs = [];
  const original = console.log;
  console.log = (line) => logs.push(String(line));
  const pending = [];
  try {
    await worker.scheduled({ cron: "*/30 * * * *" }, {
      GUILD_BOOK: book,
      GUILD: { get: async () => null, put: async () => {} },
    }, { waitUntil(task) { pending.push(task); } });
    const settled = await Promise.allSettled(pending);
    assert.equal(settled.every((row) => row.status === "fulfilled"), true);
  } finally {
    console.log = original;
  }
  const line = regradeLog(logs);
  assert.deepEqual(
    { checked: line.checked, upgraded: line.upgraded, skipped: line.skipped, failed: line.failed },
    { checked: 0, upgraded: 0, skipped: 0, failed: 0 },
  );
  assert.equal(book.state.ledger.length, 0);
  assert.equal(logs.join("\n").includes(WRITEUP), false);
});
