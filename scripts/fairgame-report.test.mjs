import assert from "node:assert/strict";
import test from "node:test";
import { fairGameReport } from "./fairgame-report.mjs";

const now = Date.UTC(2026, 11, 16);
const ranAt = new Date(now - 60000).toISOString();
const lead = {
  url: "https://github.com/example/board/issues/13", kind: "code_bounty", title: "Export the timesheet",
  payer: "example/board", payerScore: 2, platform: "algora", reward: "250 USD posted reward", currency: "USD",
};
const batch = (...leads) => ({ dryRun: true, leads });
const snapshot = (extra = {}) => ({
  ranAt, counts: { collected: 169, kept: 1 }, kept: [{ url: lead.url, ...extra }],
});
const preview = (metadata, candidate = lead) => fairGameReport(batch(candidate), metadata, now).then(report => report.rows[0]);

test("requires the dry-run envelope and handles malformed or irrelevant rows safely", async () => {
  for (const payload of [null, [], {}, { leads: [] }, { dryRun: 1, leads: [] }, { dryRun: true, leads: {} }])
    await assert.rejects(fairGameReport(payload), /dryRun/);
  await assert.rejects(fairGameReport(batch(), null, NaN), /time/);
  const invalid = [null, 1, {}, { ...lead, title: {} }, { ...lead, payerScore: false },
    { ...lead, kind: "contest" }, { ...lead, kind: "bug_bounty" }, { ...lead, title: "Security research" },
    ...["javascript:alert(1)", "https://github.com.evil.test/a/b/issues/1", "https://github.com/a/b/pull/13",
      "https://fake@github.com/a/b/issues/1", "https://github.com/a/b/issues/0"].map(url => ({ ...lead, url }))];
  const report = await fairGameReport(batch(...invalid), null, now);
  assert.equal(report.rows.length, invalid.length);
  for (const row of report.rows) {
    assert.equal(row.outcome, "rejected");
    assert.ok(row.reason);
    assert.equal(row.workBrief, "");
    assert.equal(row.draftCompatible, false);
    assert.equal(row.ev, null);
  }
  assert.equal((await preview(snapshot({ labels: ["security"] }))).outcome, "rejected");
});

test("offline accepted preview uses the real offer and counts only open PRs as competitors", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("preview made a network request"));
  const meta = snapshot({ crowdKnown: true, crowd: { attempts: 39, openPrs: 47 }, verdict: {
    active_attempts: 0, open_prs: 100, reward: 0, currency: "USD", reason: "Bounty amount is not stated.",
  } });
  const payload = batch({ ...lead, notes: "39 attempts, 47 open PRs" });
  const before = structuredClone([payload, meta]);
  const report = await fairGameReport(payload, meta, now);
  assert.deepEqual([payload, meta], before);
  assert.deepEqual([report.ranAt, report.collected, report.kept], [ranAt, 169, 1]);
  const [{ workBrief, ...row }] = report.rows;
  assert.match(workBrief, /Code bounty/);
  assert.match(workBrief, /Export the timesheet/);
  assert.deepEqual(row, {
    url: lead.url, title: lead.title, payerScore: 2, platform: "algora", reward: lead.reward,
    outcome: "accepted", reason: "", attempts: 39, openPrs: 47, ev: 5.2, draftCompatible: false, rewardConflict: true,
  });
});

test("zero open PRs is observed while missing, invalid and explicitly unread counts stay unknown", async () => {
  const zero = await preview(snapshot({ crowd: { attempts: 19, openPrs: 0 } }));
  assert.equal(zero.ev, 250);
  assert.equal(zero.openPrs, 0);
  assert.equal(zero.attempts, 19);
  for (const meta of [undefined, {}, { kept: {} }, snapshot({ crowdKnown: false, crowd: { openPrs: 0, attempts: 0 } }),
    snapshot({ verdict: { open_prs: 3 }, crowd: { attempts: null, openPrs: -1 } })]) {
    const row = await preview(meta);
    assert.equal(row.openPrs, null);
    assert.equal(row.attempts, null);
    assert.equal(row.ev, 125);
    assert.equal(row.rewardConflict, false);
  }
});

test("unrelated or ambiguous snapshots do not supply timestamps, counts, prices or competition", async () => {
  const meta = snapshot({ url: lead.url + "7", crowd: { openPrs: 0, attempts: 1 }, verdict: { reward: 0 } });
  for (const data of [meta, { ...meta, kept: [{ url: lead.url }, { url: lead.url }] }]) {
    const { ranAt, collected, kept, rows: [row] } = await fairGameReport(batch(lead), data, now);
    assert.deepEqual([ranAt, collected, kept, row.attempts, row.openPrs, row.ev, row.rewardConflict],
      [null, null, null, null, null, 125, false]);
  }
});

test("verdict denial, price mismatch or currency disagreement flag the exported reward", async () => {
  for (const verdict of [{ reward: 200 }, { reward: 0 }, { reward: 250, currency: "EUR" },
    { reason: "The bounty amount is not stated." }])
    assert.equal((await preview(snapshot({ verdict }))).rewardConflict, true);
  assert.equal((await preview(snapshot({ verdict: { reward: 250, currency: "usd" } }))).rewardConflict, false);
});

test("the real importer handles payer gates, expiration and mixed outcomes on one URL in input order", async () => {
  const other = "https://github.com/example/board/issues/14";
  const payload = batch({ ...lead, platform: "", payerScore: 1 }, lead, { ...lead, title: "A different label" },
    { ...lead, reward: "" }, { ...lead, url: other, title: lead.title + " (different repo)" },
    { ...lead, url: other, title: "Sort the grid", deadline: "2026-12-15" },
    { ...lead, url: other, title: "Sort the grid" });
  const { rows } = await fairGameReport(payload, snapshot({ crowd: { attempts: 0, openPrs: 1 } }), now);
  assert.deepEqual(rows.map(row => [row.outcome, row.reason, row.ev]), [
    ["rejected", "payer score below 2", null], ["accepted", "", 125], ["duplicate", "duplicate", null],
    ["rejected", "missing reward", null], ["duplicate", "duplicate", null], ["rejected", "deadline passed", null],
    ["accepted", "", 125],
  ]);
  assert.equal(rows[1].attempts, 0);
  assert.equal(rows[6].openPrs, null);
  assert.ok(rows.filter(row => row.outcome !== "accepted").every(row => !row.workBrief && !row.draftCompatible));
});

test("the Guild batch limit applies before duplicate checks", async () => {
  const { rows } = await fairGameReport(batch(...Array(101).fill(lead)), null, now);
  assert.equal(rows[0].outcome, "accepted");
  assert.equal(rows[99].outcome, "duplicate");
  assert.equal(rows[100].reason, "batch limit");
});

test("overlapping snapshots do not attribute the wrong date or totals to an entire batch", async () => {
  const other = { ...lead, title: "Display activity counts", url: lead.url + "7" };
  const report = await fairGameReport(batch(lead, other), snapshot({ crowd: { openPrs: 4 } }), now);
  assert.deepEqual([report.collected, report.kept, report.ranAt], [null, null, null]);
  assert.deepEqual(report.rows.map(row => row.openPrs), [4, null]);
});

test("the import preview flags execution-only work and the paired worker skips it", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("No remote calls"));
  const { GuildBook } = await import("../worker/guild/book.mjs");
  const { importLeads, leadOffer } = await import("../worker/guild/leads.mjs");
  const desk = new GuildBook();
  const { member } = await desk.upsertJoin({ email: "review@example.com", handle: "review", now: 1 });
  const memberId = member.id;
  await desk.saveLink({ memberId, tokenHash: "test", expiresAt: 500, now: 1 });
  await desk.consumeLink({ tokenHash: "test", sessionHash: "local", sessionExpires: 5000,
    agentTokenHash: "demo", agentToken: "gld_test", now: 2 });
  await desk.setWorkLimit({ memberId, limit: 1, now });
  const payload = batch(lead, { ...lead, platform: "", payerScore: 1, url: lead.url + "7" });
  const report = await fairGameReport(payload, snapshot(), now);
  assert.equal(desk.state.claims.length, 0);
  const { jobs } = await importLeads([], payload.leads, now);
  assert.equal(jobs.length, 1);
  const offers = jobs.map(leadOffer);
  assert.equal(report.rows[0].draftCompatible, false);
  const idle = await desk.nextWork({ memberId, now, workerId: crypto.randomUUID(),
    draftOnly: true, pairedWorker: true, jobs: offers });
  assert.equal(idle.state, "waiting");
  assert.equal(desk.state.claims.length, 0);
  const assigned = await desk.nextWork({ memberId, now: now + 1, workerId: "mcp", jobs: offers });
  assert.equal(assigned.state, "assigned");
  assert.equal(offers[0].workBrief, report.rows[0].workBrief);
  assert.ok(assigned.job.workBrief.includes(report.rows[0].workBrief));
  assert.equal(report.rows[1].outcome, "rejected");
});
