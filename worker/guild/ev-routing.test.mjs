import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { annotateExpectedValues, fixedListingQuote, jobExpectedValues, orderJobsByExpectedValue, USD_RATE } from "./ev.mjs";
import { commissionBriefs } from "./pipeline.mjs";
import { planRequested } from "../fairgame/maintenance.mjs";
import { submissionQuality } from "./quality.mjs";
import { workBriefFor } from "./leads.mjs";

const now = Date.UTC(2026, 11, 28);
const workerId = "11111111-1111-4111-8111-111111111111";
const poll = { now, memberId: "editor", workerId, pairedWorker: true, draftOnly: true, railwayWorker: true };
function desk() {
  const book = new GuildBook();
  book.state.members.push({ id: poll.memberId, status: "active", workLimit: 1, workerKey: { tokenHash: "a".repeat(64) } });
  return book;
}
const listing = { id: "editor", title: "Fix keyboard focus", workBrief: "Draft a private UI test plan.",
  testMode: "local", payer: "UI Studio", validUntil: now + 3600000, draftCompatible: true, competingProposals: 0 };

test("unpaid and unsupported offers cannot borrow or lend a price, and peer estimates respect ceilings", () => {
  const offers = ["$1,500 posted reward", "unpaid practice", "Unpaid $9,000 example", "2 ETH", "100 EUR", "$0",
    "up to $25", "CAD 1,000", "USD 250", "up to 50 CAD"].map((payLine, i) => ({ ...listing, id: "item-" + i, payLine }));
  const context = { jobs: offers, claims: [{ memberId: "qa", payer: listing.payer, payLine: "$90000" }], testIds: new Set(["qa"]) };
  const values = jobExpectedValues(offers, context);
  assert.deepEqual(values.slice(0, 6).map(r => r.ev), [1500, 0, 0, 0, 0, 0]);
  assert.equal(values[6].ev, 25 * values[6].p_win);
  assert.equal(values[7].ev, 1000 * USD_RATE.CAD);
  assert.equal(values[8].ev, 250);
  assert.equal(values[9].ev, Math.round(50 * USD_RATE.CAD * values[9].p_win * 100) / 100);
  const claims = offers.map(job => ({ ...job, status: "submitted", grade: { score: 100 } }));
  const forecasts = annotateExpectedValues(claims);
  assert.deepEqual(forecasts.slice(1, 6).map(r => r.ev), [0, 0, 0, 0, 0]);
  assert.equal(forecasts[6].ev, 6.25);
  const [missing] = jobExpectedValues([{ ...listing, id: "unknown" }], context);
  assert.equal(missing.ev, 1000 * USD_RATE.CAD);
});

test("explicit zero, incompatible currencies and rates override stale price metadata", () => {
  const priced = { ...listing, amount: "100", currency: "USD" };
  const excluded = ["$0", "$0.00 posted reward", "0 USD", "CAD $100", "2 ETH", "ETH 2", "$10 per hr", "$10 / hrs"]
    .map(payLine => ({ ...priced, payLine }));
  excluded.push({ ...priced, payLine: "$100", amount: "0" }, { ...priced, payLine: "$100", amount: 0 });
  const peer = { ...listing, id: "peer", payLine: "$500" };
  for (const job of excluded) {
    const [row] = jobExpectedValues([job], { jobs: [peer] });
    assert.equal(row.ev, 0, job.payLine);
    assert.equal(fixedListingQuote(job), null, job.payLine);
    const [claim] = annotateExpectedValues([{ ...job, status: "accepted", grade: { score: 100 } }], [peer]);
    assert.equal(claim.ev, 0, job.payLine);
  }
  const [unknown] = jobExpectedValues([{ ...listing, id: "unknown" }], { jobs: excluded.map((job, i) => ({ ...job, id: String(i) })) });
  assert.equal(unknown.ev, 0);
});

test("supported currency prefixes, fractional prices and structured-only quotes survive while caps stay bounded", () => {
  const jobs = [
    { payLine: "CAD $100" }, { payLine: "CAD 100 posted reward" }, { payLine: "USD 0.10 posted reward" },
    { payLine: "Fee agreed for 3 screens", amount: "100", currency: "CAD" },
    { payLine: "$100", amount: "100", currency: "CAD" },
    { payLine: "up to CAD 10", amount: "100", currency: "CAD", kind: "code_bounty" },
    { payLine: "up to $500", amount: "10", currency: "USD", kind: "code_bounty" },
  ].map((job, i) => ({ ...listing, ...job, id: "item-" + i }));
  const cad = n => Math.round(n * USD_RATE.CAD * 100) / 100;
  assert.deepEqual(jobExpectedValues(jobs).map(row => row.ev), [cad(100), cad(100), 0.10, cad(100), cad(100), cad(10), 10]);
  assert.deepEqual(fixedListingQuote(jobs[0]), { amount: "100", currency: "CAD" });
  assert.equal(fixedListingQuote(jobs[5]), null);
  const [draft] = annotateExpectedValues([{ status: "accepted", grade: { score: 100 }, payer: listing.payer,
    offerMark: "up to CAD 10|100|CAD", payLine: "Private draft for review" }], jobs);
  assert.equal(draft.maxReward, 10);
  assert.equal(draft.currency, "CAD");
  assert.equal(draft.ev, cad(10 * 0.5 * 0.8));
});

test("a scarce start goes to the better risk-weighted offer while preserving gross display values", async () => {
  const jobs = [{ ...listing, id: "high", payLine: "$120", payerScore: 2 },
    { ...listing, id: "reliable", payLine: "$100", payerScore: 3 },
    { ...listing, id: "impossible", payLine: "$5000", payerScore: 3,
      workBrief: workBriefFor({ kind: "code_bounty", title: "Editor", url: "https://github.com/example/editor/issues/42" }) }];
  assert.deepEqual(orderJobsByExpectedValue(jobs.slice(0, 2)).map(row => [row.job.id, row.ev, row.p_win]),
    [["reliable", 100, 1], ["high", 120, 1]]);
  const book = desk();
  const result = await book.nextWork({ ...poll, jobs });
  assert.equal(result.job.id, "reliable");
  assert.equal(book.state.claims.length, 1);
});

test("only the vetted offline UI briefs accept an honest proposed regression plan", () => {
  const ui = commissionBriefs.filter(b => b.id.startsWith("ui-"));
  assert.ok(ui.length >= 8);
  const text = "Reproduction steps for a local test. Open two synthetic tabs. Press Tab. Expected focus on the second tab. No tests run.";
  for (const brief of ui) {
    const claim = { automatic: true, sourceJobId: "gh-expensify-" + brief.id.slice(3), reviewBrief: brief.workBrief };
    assert.equal(planRequested(claim), true);
    assert.equal(planRequested({ ...claim, sourceJobId: "commission-5", commissioned: true }), true);
    assert.equal(submissionQuality(text, { planRequested: planRequested(claim) }).ok, true);
    for (const other of [{ ...claim, reviewBrief: claim.reviewBrief + " Run it." }, { ...claim, sourceJobId: "unrelated" }]) {
      assert.equal(planRequested(other), false);
      assert.equal(submissionQuality(text, { planRequested: planRequested(other) }).ok, false);
    }
  }
});

test("Doctor only returns the current paired poll's future deadline", async () => {
  const book = desk();
  const [member] = book.state.members;
  const until = now + 120000;
  member.draftCooldown = { [workerId]: { until } };
  const jobs = [{ ...listing, payLine: "$100" }];
  const held = await book.nextWork({ ...poll, jobs });
  assert.equal(held.reason, "draft_cooldown");
  const status = async at => (await book.doctorStatus({ memberId: member.id, jobs, now: at })).agent;
  assert.equal((await status(now)).pairedCooldownUntil, until);
  assert.equal((await status(until)).pairedCooldownUntil, undefined);
  member.draftCooldown = {};
  assert.equal((await book.nextWork({ ...poll, now: now + 1, jobs })).state, "assigned");
  assert.equal((await status(now + 1)).pairedCooldownUntil, undefined);
});

test("standalone worker repairs a rejected offline plan once and the owner sees the matching receipt", async t => {
  const { handleGuild } = await import("../guild.mjs");
  const { standaloneTick } = await import("../../scripts/guild-transport.mjs");
  const { digest } = await import("../fairgame/feed.mjs");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const stateDir = await mkdtemp(join(tmpdir(), "ev-worker-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("unexpected outbound request"));
  const book = desk();
  const token = "gwr_" + "a".repeat(64);
  const member = book.state.members[0];
  member.workerKey = await digest(token);
  const env = { GUILD_BOOK: book, X_REVIEW_TOKEN: "test-owner",
    FAIRGAME_ROUTE: await digest("fairgame:v1:" + member.id + ":" + workerId) };
  const job = { ...listing, id: "gh-expensify-103875", payLine: "$250 posted reward", validUntil: Date.now() + 3600000,
    workBrief: commissionBriefs.find(b => b.id === "ui-103875").workBrief };
  const next = book.nextWork.bind(book);
  book.nextWork = args => next({ ...args, jobs: [job] });
  const logs = [], prompts = [];
  const text = "Reproduction steps for a local draft. Open a synthetic note ABC. Select B and press Delete. Expected: AC remains and exactly one caret is visible. No tests run.";
  const tick = standaloneTick({ token, workerId, stateDir, agent: "openai-responses",
    log: line => logs.push(line), request: (url, opts) => handleGuild(new Request(url, opts), env),
    draft: async brief => {
      prompts.push(brief);
      return prompts.length === 1 ? "too short" : text;
    } });
  await tick();
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every(brief => brief.includes(job.workBrief)));
  assert.match(prompts[1], /too short to review/);
  assert.equal(book.state.claims.length, 1);
  const [claim] = book.state.claims;
  assert.equal(claim.status, "submitted");
  assert.equal(claim.workResult, text);
  assert.equal(book.state.ledger.length, 0);
  assert.ok(logs.includes("Guild quality check: too_short"));
  const ref = /^Private draft submitted\. Receipt ([a-f0-9]{12})$/.exec(logs.at(-1))?.[1];
  assert.ok(ref);
  const owner = await handleGuild(new Request("https://clanksmith.com/guild/admin/workers", {
    headers: { authorization: "Bearer test-owner", accept: "text/html" } }), env);
  assert.ok((await owner.text()).includes("Railway draft receipt <code>" + ref + "</code>"));
  for (const value of [claim.id, text, "too short", token, workerId, job.workBrief]) assert.ok(!logs.join("").includes(value));
  assert.equal(network.mock.callCount(), 0);
});

test("a changed catalog cannot overwrite the original currency, quote or cap on legacy drafts", () => {
  const old = ["$125 posted reward|125|USD", "up to $10|10|USD", "5 ETH|5|ETH", "$50/hr|50|USD"];
  const rows = old.map((offerMark, i) => ({ id: "claim-" + i, status: "accepted", sourceJobId: listing.id,
    payLine: "Private draft for review", offerMark, grade: { score: 100 }, payer: listing.payer }));
  const forecasts = annotateExpectedValues(rows, [{ ...listing, payLine: "$500" }]);
  assert.deepEqual(forecasts.map(row => row.ev), [50, 4, 0, 0]);
  assert.equal(forecasts[1].maxReward, 10);
});
