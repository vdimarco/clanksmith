import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, emptyBook } from "./book.mjs";
import { annotateExpectedValues, claimExpectedValue, compareByExpectedValue, isNoDeliverable, isNoPayableFinding, isWorkerBusyDecline, jobExpectedValues, NO_PAYABLE_FINDING_PHRASES, OPEN_ENDED_DISCOVERY_BY_TIER, OPEN_ENDED_DISCOVERY_WEIGHT, openEndedDiscoveryWeight, orderJobsByExpectedValue, reviewQueueSummary } from "./ev.mjs";
import { repoAccess, storedTargets } from "./repo-brief.mjs";
import { rewardFloorOf, statedRewardFloor } from "./reward-floor.mjs";
import { renderAdmin } from "./pages.mjs";
import { guildJobs, handleGuild } from "../guild.mjs";
import { writeLeadJobs } from "./leads.mjs";

test("expected value prices a claim, falls back to the program median, and ranks the review queue", async () => {
  const priced = claimExpectedValue({
    id: "plain",
    status: "submitted",
    amount: "1000",
    currency: "USD",
    grade: { score: 80 },
  });
  assert.equal(priced.evBasis, "priced");
  assert.equal(priced.ev, 200);

  const stable = claimExpectedValue({
    id: "stable",
    status: "submitted",
    amount: "100",
    currency: "USDC",
    grade: { score: 80 },
  });
  assert.equal(stable.evBasis, "priced");
  assert.equal(stable.ev, 20);

  const fromJob = claimExpectedValue({
    id: "from-job",
    status: "submitted",
    jobId: "draft-gh-widget-1",
    sourceJobId: "gh-widget-1",
    payLine: "Private draft for review",
    grade: { score: 80 },
  }, {
    jobs: [{ id: "gh-widget-1", payerName: "Widget", payLine: "$250 posted reward", amount: "250", currency: "USD", payerScore: 1 }],
  });
  assert.equal(fromJob.evBasis, "priced");
  assert.equal(fromJob.ev, 25);

  const ownAmount = claimExpectedValue({
    id: "own",
    status: "submitted",
    amount: "100",
    currency: "USD",
    jobId: "job-bigger",
    grade: { score: 80 },
  }, {
    jobs: [{ id: "job-bigger", amount: "999", currency: "USD", payLine: "999 USD" }],
  });
  assert.equal(ownAmount.ev, 20);

  const bareGrade = claimExpectedValue({
    id: "bare",
    status: "submitted",
    amount: "100",
    currency: "USD",
    grade: 80,
  });
  assert.equal(bareGrade.evBasis, "priced");
  assert.equal(bareGrade.ev, 0);

  const open = claimExpectedValue({ id: "open", status: "open", amount: "100", currency: "USD", grade: { score: 100 } });
  const accepted = claimExpectedValue({ id: "accepted", status: "accepted", amount: "300", currency: "USD", grade: { score: 100 } });
  assert.equal(open.ev, 10);
  assert.equal(accepted.ev, 120);

  const median = claimExpectedValue({
    id: "median-claim",
    status: "submitted",
    payer: "Acme",
    amount: "2",
    currency: "ETH",
    payLine: "2 ETH",
    grade: { score: 50 },
  }, {
    claims: [
      { id: "acme-open", status: "open", payer: "Acme", amount: "100", currency: "USD", grade: { score: 100 } },
      { id: "acme-accepted", status: "accepted", payer: "Acme", amount: "300", currency: "USD", grade: { score: 100 } },
    ],
  });
  assert.equal(median.evBasis, "program_median");
  assert.equal(median.ev, 25);

  const unpriced = claimExpectedValue({
    id: "unpriced",
    status: "submitted",
    payLine: "thanks for looking",
    grade: { score: 94 },
  });
  assert.equal(unpriced.evBasis, "unpriced");
  assert.equal(unpriced.ev, 0);

  const missingScore = claimExpectedValue({
    id: "missing-score",
    status: "submitted",
    amount: "100",
    currency: "USD",
    jobId: "job-null",
    grade: { score: 80 },
  }, {
    jobs: [{ id: "job-null", amount: "100", currency: "USD", payLine: "100 USD", payerScore: null }],
  });
  assert.equal(missingScore.ev, 20);

  const now = Date.parse("2026-12-12T06:48:00.000Z");
  const book = new GuildBook();
  const stored = [
    { id: "priced-score", status: "submitted", title: "Payer score bounty", payer: "Nova", amount: "400", currency: "USD", payerScore: 2, grade: { score: 100 }, submittedAt: 1 },
    { id: "priced-high", status: "submitted", title: "Plain bounty", payer: "Expensify", amount: "1000", currency: "USD", grade: { score: 80 }, submittedAt: 2 },
    { id: "job-priced", status: "submitted", title: "Job bounty", jobId: "draft-gh-widget-1", sourceJobId: "gh-widget-1", payLine: "Private draft for review", grade: { score: 80 }, submittedAt: 3 },
    { id: "median-claim", status: "submitted", title: "Median bounty", payer: "Acme", amount: "2", currency: "ETH", payLine: "2 ETH", grade: { score: 50 }, submittedAt: 4 },
    { id: "tie-high-grade", status: "submitted", title: "Tied high grade", payer: "Solo", amount: "50", currency: "USD", grade: { score: 80 }, submittedAt: 6 },
    { id: "tie-low-grade", status: "submitted", title: "Tied low grade", payer: "Solo", amount: "100", currency: "USD", grade: { score: 40 }, submittedAt: 5 },
    { id: "unpriced", status: "submitted", title: "Unpriced bounty", payLine: "thanks for looking", grade: { score: 94 }, submittedAt: 7 },
    { id: "acme-open", status: "open", title: "Acme open", payer: "Acme", amount: "100", currency: "USD", grade: { score: 100 }, expiresAt: now + 86_400_000 },
    { id: "acme-accepted", status: "accepted", title: "Acme accepted", payer: "Acme", amount: "300", currency: "USD", grade: { score: 100 }, submittedAt: 8 },
  ];
  book.state.claims.push(...stored.map((claim) => structuredClone(claim)));
  const jobs = [{ id: "gh-widget-1", payerName: "Widget", payLine: "$250 posted reward", amount: "250", currency: "USD", payerScore: 1 }];
  const view = await book.adminState({ now, jobs });

  const row = (id) => view.claims.find((claim) => claim.id === id);
  assert.equal(row("priced-score").ev, 100);
  assert.equal(row("priced-score").evBasis, "priced");
  assert.equal(row("priced-high").ev, 200);
  assert.equal(row("job-priced").ev, 25);
  assert.equal(row("job-priced").evBasis, "priced");
  assert.equal(row("median-claim").ev, 25);
  assert.equal(row("median-claim").evBasis, "program_median");
  assert.equal(row("unpriced").ev, 0);
  assert.equal(row("unpriced").evBasis, "unpriced");
  assert.equal(row("acme-open").ev, 10);
  assert.equal(row("acme-accepted").ev, 120);
  assert.equal(book.state.claims.find((claim) => claim.id === "priced-high").ev, undefined);
  assert.equal(book.state.claims.find((claim) => claim.id === "priced-high").status, "submitted");
  assert.equal(book.state.claims.find((claim) => claim.id === "priced-high").grade.score, 80);

  assert.deepEqual(view.overview.reviewQueue, {
    count: 7,
    totalEv: 370,
    top: [
      { id: "priced-high", ev: 200, grade: 80, title: "Plain bounty", payer: "Expensify" },
      { id: "priced-score", ev: 100, grade: 100, title: "Payer score bounty", payer: "Nova" },
      { id: "job-priced", ev: 25, grade: 80, title: "Job bounty", payer: "Widget" },
      { id: "median-claim", ev: 25, grade: 50, title: "Median bounty", payer: "Acme" },
      { id: "tie-high-grade", ev: 10, grade: 80, title: "Tied high grade", payer: "Solo" },
    ],
    closedUpstream: 0,
    noPayableFinding: 0,
    noDeliverable: 0,
  });

  const html = renderAdmin({ state: view, notice: "", page: "claims" });
  const queue = html.slice(html.indexOf('id="queue"'));
  const titles = ["Plain bounty", "Payer score bounty", "Job bounty", "Median bounty", "Tied high grade", "Tied low grade", "Unpriced bounty"];
  let at = 0;
  for (const title of titles) {
    const next = queue.indexOf(title, at);
    assert.ok(next > at, title);
    at = next;
  }
  assert.match(queue, /Expected value 100 USD/);
  assert.match(html, /Review queue expected value 370 USD/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});

test("a program maximum is a cap, not the expected payout", async () => {
  const now = Date.parse("2026-12-12T07:20:00.000Z");
  const book = new GuildBook();
  book.state.claims.push(
    {
      id: "cap-grade-25",
      status: "submitted",
      title: "Proposal draft: Sky bug bounty (Immunefi)",
      jobId: "draft-lead-sky",
      sourceJobId: "lead-sky",
      payLine: "Private draft for review",
      amount: null,
      grade: { score: 25 },
      submittedAt: 1,
    },
    {
      id: "cap-grade-80",
      status: "submitted",
      title: "Proposal draft: Metric bug bounty",
      jobId: "draft-lead-metric",
      sourceJobId: "lead-metric",
      payLine: "Private draft for review",
      amount: null,
      grade: { score: 80 },
      submittedAt: 2,
    },
    {
      id: "posted-250",
      status: "submitted",
      title: "Proposal draft: Widget posted reward",
      jobId: "draft-gh-widget-1",
      sourceJobId: "gh-widget-1",
      payLine: "Private draft for review",
      amount: null,
      grade: { score: 80 },
      submittedAt: 3,
    },
    {
      id: "cap-median",
      status: "submitted",
      title: "Proposal draft: Widget cap",
      jobId: "draft-lead-widget-cap",
      sourceJobId: "lead-widget-cap",
      payLine: "Private draft for review",
      amount: null,
      payer: "Widget",
      grade: { score: 100 },
      submittedAt: 4,
    },
  );
  const jobs = [
    { id: "lead-sky", payerName: "Sky", payLine: "up to $10,000,000", amount: "10000000", currency: "USD", payerScore: 3 },
    { id: "lead-metric", payerName: "Metric", payLine: "up to $500,000", amount: "500000", currency: "USD", payerScore: 3 },
    { id: "gh-widget-1", payerName: "Widget", payLine: "$250 posted reward", amount: "250", currency: "USD", payerScore: 1 },
    { id: "lead-widget-cap", payerName: "Widget", payLine: "up to $10,000,000", amount: "10000000", currency: "USD", payerScore: 1 },
  ];
  const view = await book.adminState({ now, jobs });
  const row = (id) => view.claims.find((claim) => claim.id === id);

  const sky = row("cap-grade-25");
  assert.equal(sky.amount, null);
  assert.equal(sky.evBasis, "program_max");
  assert.equal(sky.maxReward, 10000000);
  assert.equal(sky.currency, "USD");
  assert.equal(sky.ev, 0);

  const metric = row("cap-grade-80");
  assert.equal(metric.evBasis, "program_max");
  assert.equal(metric.maxReward, 500000);
  assert.equal(metric.ev, 0);

  const posted = row("posted-250");
  assert.equal(posted.evBasis, "priced");
  // $250 posted reward, grade 80, payer score 1, submitted: 250 * 0.8 * 0.25 * 0.5.
  assert.equal(posted.ev, 25);
  assert.equal(posted.maxReward, undefined);

  const median = row("cap-median");
  assert.equal(median.evBasis, "program_max");
  assert.equal(median.maxReward, 10000000);
  // Same program's posted $250, grade 100, payer score 1, submitted: 250 * 1 * 0.25 * 0.5.
  assert.equal(median.ev, 31.25);

  assert.equal(book.state.claims.find((claim) => claim.id === "cap-grade-25").amount, null);
  assert.equal(book.state.claims.find((claim) => claim.id === "cap-grade-25").ev, undefined);
  assert.equal(book.state.claims.find((claim) => claim.id === "cap-grade-25").maxReward, undefined);

  assert.deepEqual(view.overview.reviewQueue, {
    count: 4,
    totalEv: 56.25,
    top: [
      { id: "cap-median", ev: 31.25, grade: 100, title: "Proposal draft: Widget cap", payer: "Widget", maxReward: 10000000, currency: "USD" },
      { id: "posted-250", ev: 25, grade: 80, title: "Proposal draft: Widget posted reward", payer: "Widget" },
      { id: "cap-grade-25", ev: 0, grade: 25, title: "Proposal draft: Sky bug bounty (Immunefi)", payer: "Sky", maxReward: 10000000, currency: "USD" },
      { id: "cap-grade-80", ev: 0, grade: 80, title: "Proposal draft: Metric bug bounty", payer: "Metric", maxReward: 500000, currency: "USD" },
    ],
    closedUpstream: 0,
    noPayableFinding: 0,
    noDeliverable: 0,
  });

  const tied = [
    { id: "smaller-cap", ev: 0, grade: { score: 80 }, maxReward: 1000 },
    { id: "larger-cap", ev: 0, grade: { score: 80 }, maxReward: 5000 },
  ].sort(compareByExpectedValue);
  assert.deepEqual(tied.map((claim) => claim.id), ["larger-cap", "smaller-cap"]);
});

test("the review queue ranks a true zero above missing grades and keeps absent scores blank", () => {
  const { top } = reviewQueueSummary([
    { id: "a", grade: { score: null } }, { id: "b", grade: { score: "" } },
    { id: "c", grade: {} }, { id: "d", grade: { score: 0 } },
  ]);
  assert.deepEqual(top.map(row => [row.id, row.grade]), [["d", 0], ["a", null], ["b", null], ["c", null]]);
});

test("claim EV prices a posted reward or pool, and a lead amount is only a cap", async () => {
  const now = Date.parse("2026-12-12T07:49:00.000Z");
  const book = new GuildBook();
  const draft = (row) => ({
    status: "submitted",
    payLine: "Private draft for review",
    amount: null,
    currency: null,
    ...row,
  });
  book.state.claims.push(
    draft({
      id: "f2c0d228-93a9-479f-8ed9-90c380d85c95",
      title: "Proposal draft: Scroll bug bounty",
      jobId: "draft-lead-8286daa92b0737cb",
      sourceJobId: "lead-8286daa92b0737cb",
      payer: "Scroll",
      grade: { score: 35 },
      submittedAt: 1,
    }),
    draft({
      id: "5ab50f7e-bfc3-4e70-a1c2-1192a53ec321",
      title: "Proposal draft: Zama Bug Bounty",
      jobId: "draft-lead-9afd9fa71fe5c5e9",
      sourceJobId: "lead-9afd9fa71fe5c5e9",
      payer: "Immunefi",
      grade: { score: 25 },
      submittedAt: 2,
    }),
    draft({
      id: "5fc64c6f-6077-4fb2-a5aa-4c6a6c35e105",
      title: "Proposal draft: CoW Swap Bug Bounty Program",
      jobId: "draft-lead-c8619c24bfad477d",
      sourceJobId: "lead-c8619c24bfad477d",
      payer: "Immunefi",
      grade: { score: 15 },
      submittedAt: 3,
    }),
    draft({
      id: "90e4c55b-9a83-4dfc-ba58-c91c70032a92",
      title: "Proposal draft: Tenstorrent tt-metal #69167: fix ttnn.linear",
      jobId: "draft-lead-fb076916042f38a0",
      sourceJobId: "lead-fb076916042f38a0",
      payer: "Tenstorrent",
      grade: { score: 90 },
      submittedAt: 4,
    }),
    draft({
      id: "posted-250",
      title: "Proposal draft: Expensify sort",
      jobId: "draft-gh-expensify-102630",
      sourceJobId: "gh-expensify-102630",
      payer: "Expensify",
      grade: { score: 100 },
      submittedAt: 5,
    }),
    draft({
      id: "posted-pool",
      title: "Proposal draft: Paraloom pool",
      jobId: "draft-x2124329425684791409",
      sourceJobId: "x2124329425684791409",
      payer: "Paraloom",
      grade: { score: 100 },
      submittedAt: 6,
    }),
    draft({
      id: "widget-cap",
      title: "Proposal draft: Widget program pool",
      jobId: "draft-lead-widget-pool",
      sourceJobId: "lead-widget-pool",
      payer: "Widget",
      grade: { score: 100 },
      submittedAt: 7,
    }),
  );
  const jobs = [
    { id: "lead-8286daa92b0737cb", payerName: "Scroll", payLine: "$250,000 pool USD", amount: "250000", currency: "USD" },
    { id: "lead-9afd9fa71fe5c5e9", payerName: "Immunefi", payLine: "$250K, paid in Confidential USDC (cUSDC)", amount: "250000", currency: "USD" },
    { id: "lead-c8619c24bfad477d", payerName: "Immunefi", payLine: "Up to $1,000,000 USDC pool", amount: "1000000", currency: "USDC" },
    { id: "lead-fb076916042f38a0", payerName: "Tenstorrent", payLine: "$3,000 USD", amount: "3000", currency: "USD" },
    { id: "gh-expensify-102630", payerName: "Expensify", payLine: "$250 posted reward", amount: "250", currency: "USD", payerScore: 1 },
    { id: "x2124329425684791409", payerName: "Paraloom", payLine: "3000 USDC pool", amount: "3000", currency: "USDC", payerScore: 1 },
    { id: "lead-widget-pool", payerName: "Widget", payLine: "$250,000 pool USD", amount: "250000", currency: "USD", payerScore: 1 },
    { id: "gh-widget-1", payerName: "Widget", payLine: "$250 posted reward", amount: "250", currency: "USD", payerScore: 1 },
  ];
  const view = await book.adminState({ now, jobs });
  const row = (id) => view.claims.find((claim) => claim.id === id);

  const scroll = row("f2c0d228-93a9-479f-8ed9-90c380d85c95");
  assert.equal(scroll.amount, null);
  assert.equal(scroll.evBasis, "program_max");
  assert.equal(scroll.maxReward, 250000);
  assert.equal(scroll.ev, 0);
  assert.equal(scroll.evAmountSource, "unpriced");

  const zama = row("5ab50f7e-bfc3-4e70-a1c2-1192a53ec321");
  assert.equal(zama.amount, null);
  assert.equal(zama.evBasis, "program_max");
  assert.equal(zama.maxReward, 250000);
  assert.equal(zama.ev, 0);
  assert.equal(zama.evAmountSource, "unpriced");

  const cow = row("5fc64c6f-6077-4fb2-a5aa-4c6a6c35e105");
  assert.equal(cow.amount, null);
  assert.equal(cow.evBasis, "program_max");
  assert.equal(cow.maxReward, 1000000);
  assert.equal(cow.currency, "USDC");
  assert.equal(cow.ev, 0);
  assert.equal(cow.evAmountSource, "unpriced");

  const tenstorrent = row("90e4c55b-9a83-4dfc-ba58-c91c70032a92");
  assert.equal(tenstorrent.amount, null);
  assert.equal(tenstorrent.evBasis, "program_max");
  assert.equal(tenstorrent.maxReward, 3000);
  assert.equal(tenstorrent.ev, 0);
  assert.equal(tenstorrent.evAmountSource, "unpriced");

  const posted = row("posted-250");
  assert.equal(posted.evBasis, "priced");
  assert.equal(posted.evAmountSource, "job:$250 posted reward");
  // Grade 100, payer score 1, submitted: ev is one eighth of the posted 250.
  assert.equal(posted.ev, 31.25);
  assert.equal(posted.ev / 0.125, 250);
  assert.equal(posted.maxReward, undefined);

  const pool = row("posted-pool");
  assert.equal(pool.evBasis, "priced");
  assert.equal(pool.evAmountSource, "job:3000 USDC pool");
  // Grade 100, payer score 1, submitted: ev is one eighth of the posted 3000.
  assert.equal(pool.ev, 375);
  assert.equal(pool.ev / 0.125, 3000);
  assert.equal(pool.maxReward, undefined);

  const median = row("widget-cap");
  assert.equal(median.evBasis, "program_max");
  assert.equal(median.maxReward, 250000);
  assert.equal(median.evAmountSource, "program_median");
  // The Widget median is the $250 posted reward. The $250,000 lead pool is not in it.
  assert.equal(median.ev, 31.25);
  assert.equal(median.ev / 0.125, 250);

  const stored = book.state.claims.find((claim) => claim.id === "f2c0d228-93a9-479f-8ed9-90c380d85c95");
  assert.equal(stored.amount, null);
  assert.equal(stored.ev, undefined);
  assert.equal(stored.evBasis, undefined);
  assert.equal(stored.maxReward, undefined);
  assert.equal(stored.evAmountSource, undefined);
});

test("payer ratings are bounded weights for both claims and linked jobs", () => {
  const base = { id: "rated", jobId: "job", amount: "250", currency: "USD", status: "accepted", grade: { score: 80 } };
  for (const [payerScore, expected] of [[1, 40], ["2", 80], [3, 120], [null, 80], [0, 0], [0.2, 32], [99, 80], ["bad", 80]]) {
    assert.equal(claimExpectedValue({ ...base, payerScore }).ev, expected);
    assert.equal(claimExpectedValue(base, { jobs: [{ id: "job", payerScore }] }).ev, expected);
  }
});

test("unknown competition gets a provisional weight distinct from a measured zero", () => {
  const job = { id: "sample", amount: "250", currency: "USD", payLine: "$250 posted reward" };
  const weight = (competingProposals) => jobExpectedValues([{ ...job, competingProposals }])[0].p_win;
  for (const missing of [null, undefined, "", " ", false, -1, 0.1, "unknown"]) assert.equal(weight(missing), 0.5);
  assert.equal(weight(0), 1);
  assert.equal(weight("0"), 1);
  assert.equal(weight(3), 0.25);
  const missed = jobExpectedValues([job], { claims: [{ jobId: job.id, status: "released" }] })[0];
  assert.equal(missed.p_win, 0.25);
  assert.equal(missed.ev, 62.5);
});

test("external outcomes settle outstanding EV without changing internal acceptance or the ledger", async () => {
  const book = new GuildBook();
  const now = Date.parse("2026-12-12T15:00:00Z");
  const base = { status: "accepted", amount: "250", currency: "USD", grade: { score: 80 }, payerScore: 3,
    title: "Example & test", payer: "Example", claimedAt: now - 100_000_000, reviewedAt: now - 90_000_000 };
  book.state.claims.push({ ...base, id: "review" }, { ...base, id: "closed", undeliverableReason: "Closed" });
  const read = () => book.adminState({ now, jobs: [] });
  const change = async (outcome, details) => {
    const result = await book.recordPayoutOutcome({ claimId: "review", outcome, ...details });
    assert.equal(result.ok, true);
    return read();
  };
  const pending = await change("pending");
  assert.equal(pending.claims.find(c => c.id === "review").ev, 120);
  assert.equal(pending.claims.find(c => c.id === "closed").ev, 0);
  assert.deepEqual(pending.overview.delivery.ownerQueue.map(row => row.id), ["review"]);
  assert.match(renderAdmin({ state: pending, page: "outcomes" }), /Example &amp; test<\/a> · accepted/);
  for (const view of [await change("rejected"), await change("paid", { paidAmount: 90, paidCurrency: "USD" })]) {
    assert.ok(view.claims.every(c => c.status === "accepted" && c.ev === 0));
    assert.deepEqual(view.overview.delivery.ownerQueue, []);
    assert.deepEqual(view.ledger, []);
  }
  const paid = await read();
  assert.equal(paid.outcomes.paidUsdTotal, 90);
  assert.match(renderAdmin({ state: paid, page: "outcomes" }), /Recorded USD receipts total \$90/);
  assert.equal((await change("pending")).outcomes.paidUsdTotal, 0);
});

test("a stated reward floor prices a claim and a cap with no tier stays unpriced", async () => {
  const table = "Rewards by Threat Level Low Flat: $1,000 Critical Max: $10,000,000 Min: $150,000";
  const stripped = {
    id: "lead-sky",
    payLine: "up to $10,000,000",
    amount: "10000000",
    currency: "USD",
    payerName: "Sky",
    payerScore: 1,
    workBrief: "yes",
    reward: table,
  };
  const fromTable = annotateExpectedValues([{
    id: "from-table",
    status: "submitted",
    jobId: "draft-lead-sky",
    sourceJobId: "lead-sky",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
  }], [stripped])[0];
  assert.equal(fromTable.amount, null);
  assert.equal(fromTable.evBasis, "reward_floor");
  assert.equal(fromTable.maxReward, 10000000);
  assert.match(fromTable.evAmountSource, /^job:reward floor /);
  assert.match(fromTable.evAmountSource, /\$1,000/);
  assert.equal(fromTable.ev, 100);

  const fromBrief = annotateExpectedValues([{
    id: "from-brief",
    status: "submitted",
    jobId: "draft-lead-notes",
    sourceJobId: "lead-notes",
    payLine: "Private draft for review",
    amount: null,
    reviewBrief: "Scout notes: Critical $50K to $150K, High up to $50K, Medium $5K to $20K, Low $1K.",
    grade: { score: 100 },
    payerScore: 1,
  }], [{
    id: "lead-notes",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    workBrief: "yes",
  }])[0];
  assert.equal(fromBrief.evBasis, "reward_floor");
  assert.match(fromBrief.evAmountSource, /^claim:reward floor /);
  assert.match(fromBrief.evAmountSource, /\$1K/);
  assert.equal(fromBrief.ev, 125);
  assert.equal(fromBrief.maxReward, 150000);

  const storedOnly = annotateExpectedValues([{
    id: "stored-floor",
    status: "submitted",
    sourceJobId: "lead-stored",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [{
    id: "lead-stored",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    workBrief: "yes",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low $1,000" },
  }])[0];
  assert.equal(storedOnly.evBasis, "reward_floor");
  assert.equal(storedOnly.evAmountSource, "job:reward floor Low $1,000");
  assert.equal(storedOnly.ev, 100);

  const capOnly = claimExpectedValue({
    id: "cap-only",
    status: "submitted",
    sourceJobId: "lead-cap",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
  }, {
    jobs: [{ id: "lead-cap", payLine: "up to $10,000,000", amount: "10000000", currency: "USD" }],
  });
  assert.equal(capOnly.evBasis, "program_max");
  assert.equal(capOnly.ev, 0);

  const bare = claimExpectedValue({
    id: "bare",
    status: "submitted",
    payLine: "thanks for looking",
    grade: { score: 94 },
  });
  assert.equal(bare.evBasis, "unpriced");
  assert.equal(bare.ev, 0);

  const crypto = claimExpectedValue({
    id: "crypto-floor",
    status: "submitted",
    sourceJobId: "lead-eth",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
  }, {
    jobs: [{
      id: "lead-eth",
      payLine: "rewards on the program page",
      rewardFloor: { amount: "2", currency: "ETH", source: "low 2 ETH" },
    }],
  });
  assert.equal(crypto.evBasis, "unpriced");
  assert.equal(crypto.ev, 0);

  const posted = claimExpectedValue({
    id: "posted-wins",
    status: "submitted",
    sourceJobId: "lead-floor",
    amount: "250",
    currency: "USD",
    payLine: "$250 posted reward",
    grade: { score: 80 },
    payerScore: 1,
  }, {
    jobs: [{
      id: "lead-floor",
      payLine: "up to $150,000",
      amount: "150000",
      currency: "USD",
      reward: table,
    }],
  });
  assert.equal(posted.evBasis, "priced");
  assert.equal(posted.ev, 25);

  const floorBeatsMedian = annotateExpectedValues([
    {
      id: "sibling",
      status: "accepted",
      payer: "Widget",
      amount: "250",
      currency: "USD",
      payLine: "$250 posted reward",
      grade: { score: 100 },
    },
    {
      id: "capped",
      status: "submitted",
      payer: "Widget",
      sourceJobId: "lead-widget",
      payLine: "Private draft for review",
      amount: null,
      grade: { score: 100 },
      payerScore: 1,
    },
  ], [{
    id: "lead-widget",
    payerName: "Widget",
    payLine: "up to $10,000,000",
    amount: "10000000",
    currency: "USD",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low $1,000" },
  }]);
  const capped = floorBeatsMedian.find((row) => row.id === "capped");
  assert.equal(capped.evBasis, "reward_floor");
  assert.equal(capped.ev, 125);
  assert.equal(capped.maxReward, 10000000);

  const now = Date.parse("2026-12-16T05:25:00.000Z");
  const book = new GuildBook();
  book.state.claims.push(
    { id: "from-table", status: "submitted", sourceJobId: "lead-sky", payLine: "Private draft for review", amount: null, grade: { score: 80 }, submittedAt: 1 },
    { id: "bare", status: "submitted", payLine: "thanks for looking", grade: { score: 94 }, submittedAt: 2 },
    { id: "posted-wins", status: "submitted", amount: "250", currency: "USD", payLine: "$250 posted reward", grade: { score: 80 }, payerScore: 1, submittedAt: 3 },
  );
  const view = await book.adminState({ now, jobs: [stripped] });
  assert.equal(view.claims.find((row) => row.id === "from-table").evBasis, "reward_floor");
  assert.equal(book.state.claims.find((row) => row.id === "from-table").amount, null);
  assert.equal(book.state.claims.find((row) => row.id === "from-table").ev, undefined);
  assert.deepEqual(view.overview.evBasis, { priced: 1, reward_floor: 1, unpriced: 1 });
});

test("claims take a payer and a price from a stored listing or a title bounty", async () => {
  const listed = annotateExpectedValues([{
    id: "exp",
    status: "accepted",
    title: "Proposal draft: Sort the list",
    sourceJobId: "gh-expensify-102630",
    payLine: "Private draft for review",
    amount: null,
    offerMark: "$250 posted reward|250|USD\nDraft an offline plan.\n",
    grade: { score: 100 },
    payerScore: 1,
  }]);
  assert.equal(listed[0].evBasis, "job_program");
  assert.equal(listed[0].evAmountSource, "job_program");
  assert.equal(listed[0].payer, "Expensify");
  // $250 posted, grade 100, payer score 1, accepted: 250 * 1 * 0.25 * 0.8.
  assert.equal(listed[0].ev, 50);
  assert.equal(listed[0].amount, null);

  const tagged = annotateExpectedValues([{
    id: "tag",
    status: "accepted",
    title: "Proposal draft: [$1,250] Missing state",
    payLine: "Private draft for review",
    amount: "",
    grade: { score: 80 },
  }]);
  assert.equal(tagged[0].evBasis, "title_tag");
  assert.equal(tagged[0].evAmountSource, "title_tag");
  assert.equal(Boolean(tagged[0].payer), false);
  // $1,250 tag, grade 80, default payer score, accepted: 1250 * 0.8 * 0.5 * 0.8.
  assert.equal(tagged[0].ev, 400);

  const fromTitleOnJob = annotateExpectedValues([{
    id: "job-title",
    status: "accepted",
    title: "Proposal draft: Sort the list",
    sourceJobId: "gh-expensify-9",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 100 },
    payerScore: 1,
  }], [{
    id: "gh-expensify-9",
    title: "[$250] Sort the list",
    url: "/jobs/gh-expensify-9",
    programUrl: "https://github.com/Expensify/App/issues/9",
  }]);
  assert.equal(fromTitleOnJob[0].evBasis, "title_tag");
  assert.equal(fromTitleOnJob[0].ev, 50);
  assert.equal(fromTitleOnJob[0].payer, "Expensify");

  const research = annotateExpectedValues([{
    id: "sat",
    status: "accepted",
    title: "Research: 3-SAT benchmark: 8 variables, 34 clauses, batch 1",
    sourceJobId: "math-3sat-8-34-1",
    payLine: "Private draft for review",
    amount: "",
    offerMark: "Unpaid P versus NP research||\nRun the trial.\n",
    grade: { score: 100 },
  }]);
  assert.equal(research[0].evBasis, "unpriced");
  assert.equal(research[0].ev, 0);
  assert.equal(Boolean(research[0].payer), false);

  const cap = annotateExpectedValues([{
    id: "cap",
    status: "accepted",
    title: "Proposal draft: Sky bug bounty",
    sourceJobId: "lead-sky",
    payLine: "Private draft for review",
    amount: null,
    offerMark: "up to $10000000|10000000|USD\nnotes\n",
    grade: { score: 100 },
    payerScore: 1,
  }]);
  assert.equal(cap[0].evBasis, "program_max");
  assert.equal(cap[0].ev, 0);
  assert.equal(cap[0].maxReward, 10000000);

  const payerOnly = annotateExpectedValues([{
    id: "lead-claim",
    status: "accepted",
    title: "Proposal draft: Widget",
    sourceJobId: "lead-widget",
    payLine: "thanks",
    grade: { score: 80 },
  }], [{
    id: "lead-widget",
    payerName: "Widget",
    programUrl: "https://immunefi.com/bug-bounty/widget/information",
    url: "/jobs/lead-widget",
  }]);
  assert.equal(payerOnly[0].payer, "Widget");
  assert.equal(payerOnly[0].evBasis, "unpriced");
  assert.equal(payerOnly[0].ev, 0);

  const offers = jobExpectedValues([
    { id: "gh-expensify-1", title: "[$250] Sort", payLine: "", amount: "", currency: "" },
  ]);
  assert.equal(offers[0].evBasis, "unpriced");
  assert.equal(offers[0].ev, 0);

  const now = Date.parse("2026-12-16T09:46:00.000Z");
  const desk = new GuildBook();
  desk.state.claims.push({
    id: "row",
    status: "accepted",
    title: "Proposal draft: Sort the list",
    sourceJobId: "gh-expensify-102630",
    jobId: "draft-gh-expensify-102630",
    payLine: "Private draft for review",
    amount: "",
    currency: "",
    payer: null,
    url: "",
    deliverableUrl: "",
    offerMark: "$250 posted reward|250|USD\nbrief\n",
    grade: { score: 100 },
    payerScore: 1,
    memberId: "m1",
  }, {
    id: "open-research",
    status: "accepted",
    title: "Research: 3-SAT benchmark: 6 variables, 18 clauses, batch 1",
    sourceJobId: "math-3sat-6-18-1",
    payLine: "Private draft for review",
    amount: "",
    offerMark: "Unpaid P versus NP research||\nRun the trial.\n",
    grade: { score: 100 },
  });
  const savedAmount = desk.state.claims[0].amount;
  const savedPayer = desk.state.claims[0].payer;
  const admin = await desk.adminState({
    now,
    jobs: [{
      id: "gh-expensify-102630",
      title: "Sort the list",
      url: "/jobs/gh-expensify-102630",
      sourceUrl: "https://github.com/Expensify/App/issues/102630",
      programUrl: "https://github.com/Expensify/App/issues/102630",
      payerName: "Expensify",
    }],
  });
  const row = admin.claims.find((item) => item.id === "row");
  assert.equal(row.evBasis, "job_program");
  assert.equal(row.evAmountSource, "job_program");
  assert.equal(row.payer, "Expensify");
  assert.equal(row.ev, 50);
  assert.equal(row.url, "/jobs/gh-expensify-102630");
  assert.equal(row.offerMark, undefined);
  assert.equal(row.amount, null);
  assert.equal(admin.claims.find((item) => item.id === "open-research").evBasis, "unpriced");
  assert.equal(desk.state.claims[0].amount, savedAmount);
  assert.equal(desk.state.claims[0].payer, savedPayer);
  assert.equal(desk.state.claims[0].offerMark.includes("$250 posted reward"), true);
  assert.deepEqual(admin.overview.payerCounts, { "(none)": 1, Expensify: 1 });
});

test("a grade with no payable finding prices that claim at zero", async () => {
  assert.deepEqual([...NO_PAYABLE_FINDING_PHRASES], [
    "no vulnerability",
    "no bug found",
    "no bugs found",
    "no bugs confirmed",
    "no confirmed vulnerability",
    "no confirmed bug",
    "no exploitable bug",
    "no findings",
    "no finding",
    "no specific finding",
    "no-finding",
    "no valid findings",
    "no valid finding",
    "no payout",
    "already fixed",
    "bounty assigned",
    "known issue only",
  ]);

  const job = {
    id: "lead-chainlink",
    payerName: "Chainlink",
    payLine: "up to $3,000,000",
    amount: "3000000",
    currency: "USD",
    rewardFloor: { amount: "100000", currency: "USD", source: "Low $100,000" },
  };
  const chainlinkGrade = {
    score: 35,
    rationale: "Detailed single-file review but no bug found",
    flags: ["no vulnerability", "limited scope", "no PoC", "no tests run"],
  };
  const draft = {
    id: "chainlink",
    status: "submitted",
    title: "Proposal draft: Chainlink bug bounty",
    payer: "Chainlink",
    sourceJobId: "lead-chainlink",
    payLine: "Private draft for review",
    amount: null,
    payerScore: 1,
    grade: chainlinkGrade,
  };
  // Floor $100,000, grade 35, payer score 1, submitted: 100000 * 0.35 * 0.25 * 0.5.
  const priced = annotateExpectedValues([{
    ...draft,
    id: "payable",
    grade: { score: 35, rationale: "Possible issue in the report parser.", flags: ["limited scope", "no PoC", "no tests run"] },
    workResult: "no bug found",
  }], [job])[0];
  assert.equal(priced.ev, 4375);
  assert.equal(priced.evBasis, "reward_floor");
  assert.equal(priced.evNote, undefined);
  assert.equal(priced.grade.score, 35);

  const zeroed = annotateExpectedValues([draft], [job])[0];
  assert.equal(zeroed.ev, 0);
  assert.equal(zeroed.evNote, "no_payable_finding");
  assert.equal(zeroed.evBasis, "reward_floor");
  assert.equal(zeroed.grade.score, 35);
  assert.deepEqual(zeroed.grade.flags, chainlinkGrade.flags);
  assert.equal(zeroed.status, "submitted");
  assert.equal(claimExpectedValue(draft, { jobs: [job] }).ev, 0);

  for (const phrase of NO_PAYABLE_FINDING_PHRASES) {
    const byFlag = annotateExpectedValues([{
      ...draft,
      id: "flag",
      grade: { score: 35, rationale: "Reviewed the diff.", flags: [phrase.toUpperCase()] },
    }], [job])[0];
    assert.equal(byFlag.ev, 0, phrase);
    assert.equal(byFlag.evNote, "no_payable_finding", phrase);
    const byRationale = annotateExpectedValues([{
      ...draft,
      id: "why",
      grade: { score: 35, rationale: "Review note: " + phrase + ".", flags: ["limited scope"] },
    }], [job])[0];
    assert.equal(byRationale.ev, 0, phrase);
    assert.equal(byRationale.evNote, "no_payable_finding", phrase);
  }

  for (const phrase of ["no issue found", "limited scope", "no PoC", "no tests run"]) {
    const kept = annotateExpectedValues([{
      ...draft,
      grade: { score: 35, rationale: "Review note: " + phrase + ".", flags: [phrase] },
    }], [job])[0];
    assert.equal(kept.ev, 4375, phrase);
    assert.equal(kept.evNote, undefined, phrase);
    assert.equal(isNoPayableFinding({ ...draft, grade: { score: 35, rationale: "Review note: " + phrase + ".", flags: [phrase] } }), false, phrase);
  }

  for (const phrase of ["no bugs found", "no bugs confirmed", "no confirmed bug", "no finding", "no specific finding", "no valid findings", "no valid finding", "known issue only"]) {
    const flagged = { ...draft, grade: { score: 88, rationale: "Audit complete.", flags: [phrase.toUpperCase()] } };
    assert.equal(isNoPayableFinding(flagged), true, phrase);
    const zeroedPhrase = annotateExpectedValues([flagged], [job])[0];
    assert.equal(zeroedPhrase.ev, 0, phrase);
    assert.equal(zeroedPhrase.evNote, "no_payable_finding", phrase);
  }

  const realFinding = {
    ...draft,
    grade: {
      score: 88,
      rationale: "Confirmed a reentrancy bug in withdraw() with a local PoC.",
      flags: ["reentrancy", "needs owner review"],
    },
  };
  assert.equal(isNoPayableFinding(realFinding), false);
  assert.equal(annotateExpectedValues([realFinding], [job])[0].evNote, undefined);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 10, flags: ["submission failed", "no external work"] },
  }), true);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 80, flags: ["limited scope"] },
  }), false);
  assert.equal(isNoPayableFinding({
    ...draft,
    grade: { score: 35, rationale: "Closed as a no-finding disposition.", flags: ["limited scope"] },
  }), true);

  const numbered = annotateExpectedValues([{
    ...draft,
    grade: 35,
    workResult: "no vulnerability",
  }], [job])[0];
  assert.equal(numbered.evNote, undefined);
  assert.equal(numbered.evBasis, "reward_floor");

  const offered = jobExpectedValues([job], { claims: [draft] })[0];
  const offeredAlone = jobExpectedValues([job])[0];
  // A submitted draft graded no_payable_finding is a prior miss, so offer p_win halves.
  assert.equal(offered.p_win, offeredAlone.p_win / 2);
  assert.equal(offered.ev, offeredAlone.ev / 2);
  const released = { ...draft, status: "released" };
  const releasedPlain = { ...released, grade: { score: 35, rationale: "Returned.", flags: [] } };
  assert.equal(jobExpectedValues([job], { claims: [released] })[0].ev, jobExpectedValues([job], { claims: [releasedPlain] })[0].ev);

  const now = Date.parse("2026-12-16T10:50:00.000Z");
  const book = new GuildBook();
  book.state.claims.push(structuredClone(draft), {
    ...draft,
    id: "payable",
    grade: { score: 35, rationale: "Possible issue in the report parser.", flags: ["limited scope"] },
    submittedAt: 2,
  });
  const stored = structuredClone(book.state.claims);
  const view = await book.adminState({ now, jobs: [job] });
  assert.equal(view.overview.noPayableFinding, 1);
  assert.equal(view.claims.find((row) => row.id === "chainlink").ev, 0);
  assert.equal(view.claims.find((row) => row.id === "chainlink").evNote, "no_payable_finding");
  assert.equal(view.claims.find((row) => row.id === "payable").ev, 4375);
  assert.equal(view.claims.find((row) => row.id === "payable").evNote, undefined);
  assert.equal(view.overview.reviewQueue.totalEv, 4375);
  assert.deepEqual(book.state.claims, stored);
  assert.equal(book.state.ledger.length, 0);
  assert.equal(Object.hasOwn(emptyBook(), "noPayableFinding"), false);
  assert.deepEqual(Object.keys(book.state).sort(), Object.keys(emptyBook()).sort());
});

test("owner estimate omits QA and failed submissions but preserves real work and cash records", async () => {
  const desk = new GuildBook();
  const now = Date.parse("2026-12-16T15:00:00Z");
  const people = [
    { id: "qa", handle: "clanksmith_qa" },
    { id: "test", handle: "tester", isTest: true },
    { id: "preview", handle: "trial", previewOnly: true },
    { id: "internal", handle: "staff", funnel: { test: true } },
    { id: "real", handle: "real-person" },
  ];
  desk.state.members.push(...people.map(m => ({ ...m, status: "active", email: m.id + "@example.org" })));
  const draft = { status: "submitted", memberId: "real", submittedAt: now - 100, payer: "Widget",
    amount: "250", currency: "USD", grade: { score: 80 } };
  desk.state.claims.push(
    ...people.slice(0, 4).map(m => ({ ...draft, id: m.id, memberId: m.id, amount: "5000" })),
    { ...draft, id: "failed", grade: { score: 10, flags: ["no tests run", "Submission failed", "no external work"] } },
    { ...draft, id: "assigned", grade: { score: 85, flags: ["already assigned", "no reproduction", "correct skip recommendation"] } },
    { ...draft, id: "genuine", grade: { score: 80, flags: ["already assigned"], rationale: "Assigned to our team." } },
    { ...draft, id: "open-results", grade: { score: 80, flags: ["no external work"] } },
    { ...draft, id: "unpriced", amount: "", currency: "" },
    { ...draft, id: "qa-accepted", status: "accepted", memberId: "qa" },
    { ...draft, id: "unpaid", status: "accepted", sourceJobId: "math-3sat-6-18-1", research: true },
    { ...draft, id: "real-accepted", status: "accepted" },
    { ...draft, id: "commission", status: "accepted", commissioned: true, sourceJobId: "math-fixture" },
    { ...draft, id: "paid", status: "accepted", memberId: "qa", outcome: "paid", paidAmount: 50, paidCurrency: "USD" },
  );
  const before = structuredClone(desk.state.claims);
  const view = await desk.adminState({ jobs: [], now });
  const row = id => view.claims.find(c => c.id === id);
  for (const id of ["qa", "test", "preview", "internal", "qa-accepted"]) {
    assert.equal(row(id).ev, 0, id);
    assert.equal(row(id).evNote, "test_work");
  }
  for (const id of ["failed", "assigned"]) {
    assert.equal(row(id).ev, 0);
    assert.equal(row(id).evNote, "no_deliverable");
  }
  for (const id of ["genuine", "open-results", "unpriced"]) assert.equal(row(id).ev, 50, id);
  assert.equal(view.overview.reviewQueue.totalEv, 150);
  assert.equal(view.overview.reviewQueue.count, 7);
  assert.equal(view.overview.reviewQueue.noDeliverable, 2);
  assert.equal(view.overview.reviewQueue.noPayableFinding, 0);
  assert.equal(view.overview.counts.submitted, 9);
  assert.equal(view.outcomes.pending, 2);
  assert.equal(view.outcomes.paid, 1);
  assert.equal(view.outcomes.paidUsdTotal, 50);
  assert.deepEqual(desk.state.claims, before);
  assert.deepEqual(desk.state.ledger, []);
  const html = renderAdmin({ state: view, page: "claims" });
  const queue = html.slice(html.indexOf('id="queue"'));
  assert.match(html, /Test or preview work/);
  assert.match(queue, /2 submitted claims are hidden from this queue: 2 no deliverable/);
  assert.doesNotMatch(queue, /claim\?id=failed|claim\?id=assigned/);
});

test("all paid cohorts value a real submission after a failed attempt without inventing a receipt", async () => {
  const { guildAds } = await import("./attribution.mjs");
  const desk = new GuildBook();
  const requested = Date.parse("2026-12-15T10:00:00Z");
  const now = requested + 86400000;
  const cohort = { start: "2026-12-15", end: "2026-12-15" };
  for (const [ad, name] of guildAds) {
    desk.state.members.push({ id: name, status: "active", handle: "customer", funnel: { paid: true, ad, requested, events: {} } });
    desk.state.claims.push({ id: name, memberId: name, status: "submitted", claimedAt: requested + 1000,
      submittedAt: requested + 2000, amount: "250", currency: "USD",
      grade: { score: 10, flags: ["submission failed", "no external work"] } });
  }
  const read = () => desk.adminState({ now, jobs: [], cohort });
  const first = await read();
  assert.deepEqual(first.economics.rows.map(r => [r.requested, r.submitted, r.forecast]), Array.from(guildAds, () => [1,1,0]));
  for (const c of desk.state.claims) c.grade = { score: 80, flags: [] };
  const next = await read();
  for (const row of next.economics.rows) {
    assert.ok(Math.abs(row.forecast * next.economics.cadToUsd - 10) < 1e-8);
    assert.equal(row.receipts, 0);
  }
});

test("routine benchmark receipts cannot inflate a pending payer count", async () => {
  const { satTrial } = await import("../../lib/sat-trial.mjs");
  const desk = new GuildBook();
  const workResult = JSON.stringify(satTrial({ variables: 6, clauses: 26, seed: 1 }));
  for (let n = 1; n <= 165; n++) {
    desk.state.claims.push({ id: "trial-" + n, sourceJobId: "math-3sat-6-26-1-r" + n, status: "accepted",
      payLine: "Unpaid P versus NP research", reviewedAt: 1, workResult });
  }
  desk.state.claims.push({ id: "commercial", status: "accepted", payer: "Client", reviewedAt: 900 });
  const view = await desk.adminState({ now: 1000, jobs: [] });
  assert.equal(view.outcomes.pending, 1);
  assert.equal(view.outcomes.pendingAge.oldestMs, 100);
  assert.equal(view.outcomes.paid, 0);
  assert.equal(view.overview.counts.accepted, 1);
  assert.equal(desk.state.claims.length, 166);
});

test("unexecuted proposal-only drafts leave the review queue and keep real work", async () => {
  const unexecuted = [
    ["Hold memo, not a submission draft", "No technical evidence supplied"],
    ["no PoC files or results", "no reproduction command executed"],
    ["proposal-only status", "no PoC files or command"],
    ["proposal-only deliverable", "no code change performed", "no executed tests or lint/build results"],
    ["proposal-only deliverable", "repository not cloned", "no code changes made", "no tests executed", "no observed results"],
    ["no reproduction performed", "missing commit SHA", "no command transcript", "no observed outcome"],
    ["no reproduction performed", "missing SHA and commands", "all evidence proposed only"],
    ["no PoC files recorded", "no command recorded", "no observed result"],
    ["PoC files not supplied", "no command executed or recorded", "no execution result"],
    ["no executed proof of concept", "no file paths or command recorded", "no observed symptom or result"],
    ["proposal-only write-up", "no patch or diff provided", "no executed test results"],
    ["proposal-only", "no executed tests", "no repository changes applied"],
    ["commit SHA not recorded", "no commands executed", "no observed results", "proposed steps only"],
  ];
  for (const flags of unexecuted) {
    assert.equal(isNoDeliverable({ status: "submitted", grade: { score: 40, flags } }), true, flags.join(" | "));
  }
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 92, flags: ["decision state integrated rather than separately labeled"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 35, flags: ["limited scope", "no PoC", "no tests run"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 40, flags: ["no PoC"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 40, flags: ["no PoC", "proposal-only"] },
  }), true);
  assert.equal(isNoDeliverable({
    status: "submitted",
    commissioned: true,
    grade: { score: 40, flags: ["proposal-only", "no executed tests"] },
  }), false);
  assert.equal(isNoDeliverable({ status: "submitted" }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 10, flags: ["submission failed", "no external work"] },
  }), true);
  assert.equal(isNoDeliverable({ reviewScope: "triage" }), true);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: {
      score: 42,
      flags: ["no commit SHA recorded", "no source file path identified", "no executed command output", "reproduction unverified", "proposed commands only", "observed result missing"],
    },
  }), true);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: {
      score: 42,
      flags: ["commit SHA unverified", "no verified file path", "reproduction not executed", "no observed command output", "requested outcome not recorded", "submission channel not stated"],
    },
  }), true);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 42, flags: ["proposed commands only"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 42, flags: ["reproduction unverified"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    commissioned: true,
    grade: { score: 42, flags: ["no commit SHA recorded", "no executed command output", "proposed commands only"] },
  }), false);

  const hyphenated = {
    id: "hyphen-finding",
    status: "submitted",
    amount: "250",
    currency: "USD",
    grade: { score: 40, rationale: "Closed as a no-finding disposition.", flags: ["reviewed"] },
  };
  assert.equal(isNoPayableFinding(hyphenated), true);
  assert.equal(annotateExpectedValues([hyphenated], [])[0].ev, 0);
  assert.equal(annotateExpectedValues([hyphenated], [])[0].evNote, "no_payable_finding");

  const desk = new GuildBook();
  const now = Date.parse("2026-12-21T11:00:00Z");
  desk.state.members.push({ id: "real", handle: "ada", status: "active", email: "ada@example.org" });
  const draft = {
    status: "submitted",
    memberId: "real",
    submittedAt: now - 100,
    payer: "Widget",
    amount: "250",
    currency: "USD",
  };
  desk.state.claims.push(
    { ...draft, id: "proposal", grade: { score: 40, flags: ["proposal-only deliverable", "no code change performed", "no executed tests"] } },
    { ...draft, id: "hold-memo", grade: { score: 20, flags: ["Hold memo, not a submission draft", "No technical evidence supplied"] } },
    { ...draft, id: "no-repro", grade: { score: 30, flags: ["no reproduction performed", "missing commit SHA", "no observed outcome"] } },
    { ...draft, id: "genuine", grade: { score: 92, flags: ["decision state integrated rather than separately labeled"] } },
    { ...draft, id: "quality-notes", grade: { score: 35, rationale: "Possible issue in the report parser.", flags: ["limited scope", "no PoC", "no tests run"] } },
    { ...draft, id: "commissioned", commissioned: true, grade: { score: 40, flags: ["proposal-only", "no executed tests"] } },
    { ...draft, id: "ungraded" },
    hyphenated,
  );
  const before = structuredClone(desk.state.claims);
  const view = await desk.adminState({ jobs: [], now });
  const row = (id) => view.claims.find((claim) => claim.id === id);
  for (const id of ["proposal", "hold-memo", "no-repro"]) {
    assert.equal(row(id).ev, 0, id);
    assert.equal(row(id).evNote, "no_deliverable", id);
  }
  assert.equal(row("genuine").ev, 57.5);
  assert.equal(row("genuine").evNote, undefined);
  assert.ok(row("quality-notes").ev > 0);
  assert.equal(row("quality-notes").evNote, undefined);
  assert.equal(row("commissioned").evNote, undefined);
  assert.equal(row("ungraded").evNote, undefined);
  assert.equal(row("hyphen-finding").ev, 0);
  assert.equal(row("hyphen-finding").evNote, "no_payable_finding");
  assert.equal(view.overview.counts.submitted, 8);
  assert.equal(view.overview.reviewQueue.count, 4);
  assert.deepEqual(view.overview.reviewQueue.top.map((item) => item.id).sort(), ["commissioned", "genuine", "quality-notes", "ungraded"]);
  assert.equal(view.overview.reviewQueue.noDeliverable, 3);
  assert.equal(view.overview.reviewQueue.noPayableFinding, 1);
  assert.equal(view.overview.counts.needsVaughn, 4);
  assert.deepEqual(desk.state.claims, before);
  assert.deepEqual(desk.state.ledger, []);
  assert.deepEqual(Object.keys(desk.state).sort(), Object.keys(emptyBook()).sort());
});

test("Cosmos hold-memo flags with no specific finding leave EV and the owner review queue", async () => {
  const cosmosFlags = [
    "no specific finding identified",
    "affected files not supplied",
    "reproduction command not established",
    "no observed result or executed tests",
    "required PoC evidence absent",
    "bounty assignment unverified",
  ];
  const cosmos = {
    id: "92aa2671-6775-42b2-a59f-d6e8bf3886a4",
    status: "submitted",
    title: "Proposal draft: Cosmos bug bounty (Immunefi)",
    payer: "Immunefi",
    amount: "250",
    currency: "USD",
    grade: {
      score: 50,
      source: "model",
      model: "anthropic/claude-haiku-5.5",
      rationale: "Hold memo. No specific finding identified.",
      flags: cosmosFlags,
    },
  };
  assert.equal(isNoPayableFinding(cosmos), true);
  assert.equal(isNoDeliverable(cosmos), true);
  const zeroed = annotateExpectedValues([cosmos], [])[0];
  assert.equal(zeroed.ev, 0);
  assert.equal(zeroed.evNote, "no_deliverable");
  assert.equal(claimExpectedValue(cosmos).ev, 0);
  const queued = [zeroed].filter((claim) => !isNoPayableFinding(claim) && !isNoDeliverable(claim));
  assert.equal(reviewQueueSummary(queued).count, 0);

  const genuine = {
    id: "genuine-cosmos",
    status: "submitted",
    title: "Proposal draft: Cosmos bug bounty (Immunefi)",
    payer: "Immunefi",
    amount: "250",
    currency: "USD",
    grade: {
      score: 88,
      source: "model",
      rationale: "Confirmed a reentrancy bug in withdraw() at contracts/Vault.sol. Ran forge test and observed the drained balance.",
      flags: ["reentrancy", "needs owner review", "affected files supplied", "reproduction command established", "PoC evidence attached"],
    },
  };
  assert.equal(isNoPayableFinding(genuine), false);
  assert.equal(isNoDeliverable(genuine), false);
  const kept = annotateExpectedValues([genuine], [])[0];
  assert.equal(kept.ev, 55);
  assert.equal(kept.evNote, undefined);

  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 35, flags: ["limited scope", "no PoC", "no tests run"] },
  }), false);
  assert.equal(isNoDeliverable({
    status: "submitted",
    grade: { score: 42, flags: ["affected files not supplied"] },
  }), false);
  assert.equal(isNoPayableFinding({
    status: "submitted",
    grade: { score: 88, rationale: "The report names a specific finding in withdraw().", flags: ["specific finding"] },
  }), false);

  const desk = new GuildBook();
  const now = Date.parse("2026-12-21T14:20:00Z");
  desk.state.members.push({ id: "real", handle: "ada", status: "active", email: "ada@example.org" });
  desk.state.claims.push(
    { ...cosmos, memberId: "real", submittedAt: now - 100 },
    { ...genuine, memberId: "real", submittedAt: now - 50 },
  );
  const before = structuredClone(desk.state.claims);
  const view = await desk.adminState({ jobs: [], now });
  const row = (id) => view.claims.find((claim) => claim.id === id);
  assert.equal(row(cosmos.id).ev, 0);
  assert.equal(row(cosmos.id).evNote, "no_deliverable");
  assert.equal(row("genuine-cosmos").ev, 55);
  assert.equal(row("genuine-cosmos").evNote, undefined);
  assert.equal(view.overview.reviewQueue.count, 1);
  assert.deepEqual(view.overview.reviewQueue.top.map((item) => item.id), ["genuine-cosmos"]);
  assert.equal(view.overview.reviewQueue.noPayableFinding, 1);
  assert.equal(view.overview.reviewQueue.noDeliverable, 0);
  assert.equal(view.overview.counts.needsVaughn, 1);
  assert.deepEqual(desk.state.claims, before);
  assert.deepEqual(desk.state.ledger, []);
  assert.deepEqual(Object.keys(desk.state).sort(), Object.keys(emptyBook()).sort());
});

test("repo-backed paid jobs rank ahead of higher-EV repo-less program pages", async () => {
  const repoBacked = {
    id: "gh-expensify-108189",
    title: "[$250] Sort expenses",
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
    sourceUrl: "https://github.com/Expensify/App/issues/108189",
  };
  const repoLess = {
    id: "x2127809834158604789-4",
    title: "OnRe Immunefi",
    payLine: "$2000 posted reward",
    amount: "2000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/onre/information",
    url: "https://immunefi.com/bug-bounty/onre/information",
  };
  const githubLead = {
    id: "lead-github-repo",
    title: "Widget repo bounty",
    payLine: "$100 posted reward",
    amount: "100",
    currency: "USD",
    sourceUrl: "https://github.com/widget/app/issues/4",
  };
  const draft = {
    id: "draft-lead-widget-repo",
    sourceJobId: "lead-widget-repo",
    title: "Proposal draft: Widget repo bounty",
    payLine: "$80 posted reward",
    amount: "80",
    currency: "USD",
  };
  const catalogRepo = {
    id: "lead-widget-repo",
    title: "Widget repo bounty",
    payLine: "$80 posted reward",
    amount: "80",
    currency: "USD",
    sourceUrl: "https://github.com/widget/app/issues/9",
  };

  assert.ok(repoAccess(repoBacked) || storedTargets(repoBacked).repo);
  assert.equal(Boolean(repoAccess(repoLess) || storedTargets(repoLess).repo), false);
  assert.ok(storedTargets(githubLead).repo);
  assert.equal(Boolean(repoAccess(draft) || storedTargets(draft).repo), false);
  assert.ok(repoAccess(catalogRepo) || storedTargets(catalogRepo).repo);

  const ranked = orderJobsByExpectedValue([repoLess, repoBacked, githubLead]);
  assert.deepEqual(ranked.map((row) => row.job.id), [repoBacked.id, githubLead.id, repoLess.id]);
  assert.ok(ranked[0].ev < ranked[2].ev);
  assert.ok(ranked[1].ev < ranked[2].ev);
  assert.equal(jobExpectedValues([repoLess, repoBacked])[0].ev, 1000);
  assert.equal(jobExpectedValues([repoLess, repoBacked])[1].ev, 125);

  const inherited = orderJobsByExpectedValue([repoLess, draft], { jobs: [catalogRepo, repoLess] });
  assert.deepEqual(inherited.map((row) => row.job.id), [draft.id, repoLess.id]);

  const evMod = await import("./ev.mjs");
  const briefMod = await import("./repo-brief.mjs");
  assert.equal(typeof evMod.orderJobsByExpectedValue, "function");
  assert.equal(typeof briefMod.repoAccess, "function");
});

test("higher EV still wins within repo-backed jobs and within repo-less program pages", () => {
  const lowRepo = {
    id: "gh-expensify-106782",
    title: "[$80] Low repo bounty",
    payLine: "$80 posted reward",
    amount: "80",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const highRepo = {
    id: "gh-expensify-105153",
    title: "[$250] High repo bounty",
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const lowPage = {
    id: "lead-sky-page",
    title: "Sky Immunefi",
    payLine: "$400 posted reward",
    amount: "400",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
  };
  const highPage = {
    id: "lead-lido-page",
    title: "Lido Immunefi",
    payLine: "$900 posted reward",
    amount: "900",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/lido/information",
  };
  const ranked = orderJobsByExpectedValue([lowRepo, lowPage, highPage, highRepo]);
  assert.deepEqual(ranked.map((row) => row.job.id), [highRepo.id, lowRepo.id, highPage.id, lowPage.id]);
  assert.ok(ranked[0].ev > ranked[1].ev);
  assert.ok(ranked[2].ev > ranked[3].ev);
  assert.ok(ranked[1].ev < ranked[2].ev);
});

test("commissioned jobs and Proximity Prize jobs stay ranked with repo-backed jobs", () => {
  const repoBacked = {
    id: "gh-expensify-108189",
    title: "[$250] Sort expenses",
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const commissioned = {
    id: "commission-owner-1",
    title: "Owner commission",
    commissioned: true,
    payLine: "800 USD agreed fee",
    amount: "800",
    currency: "USD",
  };
  const proximity = {
    id: "prox-upper-family-search-1",
    title: "Proximity Prize search",
    research: true,
    researchKind: "proximity",
    proximityKind: "upper-family-search",
    proximityEvUsd: 300,
  };
  const repoLess = {
    id: "lead-zama-page",
    title: "Zama Immunefi",
    payLine: "$2000 posted reward",
    amount: "2000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/zama/information",
  };
  assert.equal(Boolean(repoAccess(commissioned) || storedTargets(commissioned).repo), false);
  assert.equal(Boolean(repoAccess(proximity) || storedTargets(proximity).repo), false);

  const ranked = orderJobsByExpectedValue([repoLess, repoBacked, proximity, commissioned]);
  assert.deepEqual(ranked.map((row) => row.job.id), [
    commissioned.id,
    proximity.id,
    repoBacked.id,
    repoLess.id,
  ]);
  assert.ok(ranked[3].ev > ranked[0].ev);
});

test("zero-EV jobs remain after all positive-EV jobs, including a high-cap zero-EV offer", () => {
  const zeroFirst = {
    id: "math-3sat-6-18-1",
    title: "3-SAT benchmark",
    research: true,
    payLine: "Unpaid P versus NP research",
    amount: "",
    currency: "",
  };
  const repoLess = {
    id: "lead-cosmos-page",
    title: "Cosmos Immunefi",
    payLine: "$2000 posted reward",
    amount: "2000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/cosmos/information",
  };
  const zeroSecond = {
    id: "math-3sat-6-18-2",
    title: "3-SAT benchmark 2",
    research: true,
    payLine: "Unpaid P versus NP research",
    amount: "",
    currency: "",
  };
  const repoBacked = {
    id: "gh-expensify-106782",
    title: "[$80] Invalidate sign-on",
    payLine: "$80 posted reward",
    amount: "80",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const ranked = orderJobsByExpectedValue([zeroFirst, repoLess, zeroSecond, repoBacked]);
  assert.deepEqual(ranked.map((row) => row.job.id), [
    repoBacked.id,
    repoLess.id,
    zeroFirst.id,
    zeroSecond.id,
  ]);
  assert.equal(ranked[2].ev, 0);
  assert.equal(ranked[3].ev, 0);

  const highCap = {
    id: "lead-sky-cap",
    title: "Sky Immunefi",
    payLine: "up to $10,000,000",
    amount: "10000000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
  };
  const smallPosted = {
    id: "gh-expensify-small",
    title: "[$80] Small posted reward",
    payLine: "$80 posted reward",
    amount: "80",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const ahead = orderJobsByExpectedValue([highCap, smallPosted]);
  assert.deepEqual(ahead.map((row) => row.job.id), [smallPosted.id, highCap.id]);
  assert.ok(ahead[0].ev > 0);
  assert.equal(ahead[1].ev, 0);
  assert.equal(jobExpectedValues([highCap])[0].ev, 0);
  assert.equal(jobExpectedValues([highCap])[0].evBasis, "program_max");
});

test("zero-EV actionable offers rank ahead of repo-less program pages", () => {
  const repoLessCap = {
    id: "lead-sky-page",
    title: "Sky Immunefi",
    payLine: "up to $10,000,000",
    amount: "10000000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
  };
  const verifiedRepo = {
    id: "lead-282b31ca9230c8fe",
    title: "Mezzanine bug bounty on Sherlock",
    payLine: "up to $250,000",
    amount: "250000",
    currency: "USD",
    repo: "https://github.com/mezzanine-finance/smart-contracts",
    sourceUrl: "https://github.com/mezzanine-finance/smart-contracts",
  };
  const commissioned = {
    id: "commission-zero-1",
    title: "Owner commission",
    commissioned: true,
    payLine: "Unpaid owner commission",
    amount: "",
    currency: "",
  };
  const proximity = {
    id: "prox-upper-family-search-zero",
    title: "Proximity Prize search",
    research: true,
    researchKind: "proximity",
    proximityKind: "upper-family-search",
    proximityEvUsd: 0,
  };
  assert.ok(repoAccess(verifiedRepo) || storedTargets(verifiedRepo).repo);
  assert.equal(Boolean(repoAccess(repoLessCap) || storedTargets(repoLessCap).repo), false);

  const ranked = orderJobsByExpectedValue([repoLessCap, verifiedRepo, commissioned, proximity]);
  // Proximity offers keep p_win 1. Commissioned jobs keep competition p_win.
  // Unfloored program_max bug bounties take the discovery weight.
  assert.deepEqual(ranked.map((row) => row.job.id), [
    proximity.id,
    commissioned.id,
    verifiedRepo.id,
    repoLessCap.id,
  ]);
  for (const row of ranked) assert.equal(row.ev, 0, row.job.id);
  assert.equal(ranked[0].p_win, 1);
  assert.equal(ranked[1].p_win, 0.5);
  assert.equal(ranked[2].p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(ranked[3].p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);

  const draft = {
    id: "draft-lead-osero",
    sourceJobId: "lead-0c06eacd40c74bc9",
    title: "Proposal draft: Osero Sherlock bug bounty",
    payLine: "up to $15,000",
    amount: "15000",
    currency: "USD",
  };
  const catalogRepo = {
    id: "lead-0c06eacd40c74bc9",
    title: "Osero Sherlock bug bounty",
    payLine: "up to $15,000",
    amount: "15000",
    currency: "USD",
    repo: "https://github.com/osero-io/kit",
  };
  assert.equal(Boolean(repoAccess(draft) || storedTargets(draft).repo), false);
  const inherited = orderJobsByExpectedValue([repoLessCap, draft], { jobs: [catalogRepo, repoLessCap] });
  assert.deepEqual(inherited.map((row) => row.job.id), [draft.id, repoLessCap.id]);
  assert.equal(inherited[0].ev, 0);
  assert.equal(inherited[1].ev, 0);
});

test("zero-EV offers rank a fresh p_win ahead of a prior miss", () => {
  const missed = {
    id: "lead-osero-missed",
    title: "Osero Sherlock bug bounty",
    payLine: "up to $15,000",
    amount: "15000",
    currency: "USD",
    repo: "https://github.com/osero-io/kit",
  };
  const fresh = {
    id: "lead-mezzanine-fresh",
    title: "Mezzanine bug bounty on Sherlock",
    payLine: "up to $250,000",
    amount: "250000",
    currency: "USD",
    repo: "https://github.com/mezzanine-finance/smart-contracts",
  };
  const claims = [{ jobId: "draft-" + missed.id, sourceJobId: missed.id, status: "released" }];
  const priced = Object.fromEntries(jobExpectedValues([missed, fresh], { claims }).map((row) => [row.id, row]));
  assert.equal(priced[missed.id].ev, 0);
  assert.equal(priced[fresh.id].ev, 0);
  assert.equal(priced[missed.id].p_win, 0.25 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(priced[fresh.id].p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);

  const ranked = orderJobsByExpectedValue([missed, fresh], { claims });
  assert.deepEqual(ranked.map((row) => row.job.id), [fresh.id, missed.id]);
  assert.equal(ranked[0].p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(ranked[1].p_win, 0.25 * OPEN_ENDED_DISCOVERY_WEIGHT);
});

test("zero-EV offers with equal tier and p_win rank by USD maxReward, then incoming order", () => {
  const missing = {
    id: "lead-unpriced-page",
    title: "Unpriced program page",
    payLine: "thanks for looking",
    amount: "",
    currency: "",
    programUrl: "https://immunefi.com/bug-bounty/unpriced/information",
  };
  const lowCap = {
    id: "lead-low-cap",
    title: "Low cap program",
    payLine: "up to $15,000",
    amount: "15000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/low/information",
  };
  const highCap = {
    id: "lead-high-cap",
    title: "High cap program",
    payLine: "up to $250,000",
    amount: "250000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/high/information",
  };
  const cadCap = {
    id: "lead-cad-cap",
    title: "CAD cap program",
    payLine: "up to $20,000 CAD",
    amount: "20000",
    currency: "CAD",
    programUrl: "https://immunefi.com/bug-bounty/cad/information",
  };
  const tiedFirst = {
    id: "lead-tied-a",
    title: "Tied cap A",
    payLine: "up to $50,000",
    amount: "50000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/tied-a/information",
  };
  const tiedSecond = {
    id: "lead-tied-b",
    title: "Tied cap B",
    payLine: "up to $50,000",
    amount: "50000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/tied-b/information",
  };
  const ranked = orderJobsByExpectedValue([missing, lowCap, cadCap, highCap, tiedSecond, tiedFirst]);
  // Unpriced pages keep competition p_win. Unfloored program_max caps take the
  // discovery weight, then still rank among themselves by USD maxReward.
  assert.deepEqual(ranked.map((row) => row.job.id), [
    missing.id,
    highCap.id,
    tiedSecond.id,
    tiedFirst.id,
    lowCap.id,
    cadCap.id,
  ]);
  for (const row of ranked) {
    assert.equal(row.ev, 0, row.job.id);
    assert.equal(row.p_win, row.job.id === missing.id ? 0.5 : 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT, row.job.id);
  }

  const inherited = {
    id: "draft-lead-high-cap",
    sourceJobId: highCap.id,
    title: "Proposal draft: High cap program",
    payLine: "",
    amount: "",
    currency: "",
  };
  const fromCatalog = orderJobsByExpectedValue([lowCap, inherited], { jobs: [highCap, lowCap] });
  assert.deepEqual(fromCatalog.map((row) => row.job.id), [inherited.id, lowCap.id]);
  assert.equal(jobExpectedValues([highCap])[0].ev, 0);
  assert.equal(jobExpectedValues([cadCap])[0].ev, 0);
});

test("failed, expired, and rejected attempts halve offer p_win so a fresh job ranks first", () => {
  const job = (id) => ({
    id,
    title: "[$250] " + id,
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  });
  const fresh = job("gh-expensify-fresh");
  const failed = job("gh-expensify-108189");
  const expired = job("gh-expensify-expired");
  const rejected = job("gh-expensify-105153");
  const submitted = job("gh-expensify-submitted");
  const declined = job("gh-expensify-declined");
  const removed = job("gh-expensify-removed");
  const claim = (target, extra) => ({
    jobId: "draft-" + target.id,
    sourceJobId: target.id,
    ...extra,
  });
  const claims = [
    claim(failed, { status: "failed" }),
    claim(expired, { status: "expired" }),
    claim(rejected, { status: "rejected" }),
    claim(submitted, { status: "submitted" }),
    claim(declined, { status: "released", declined: true, note: "Released. The worker declined: Not this one." }),
    claim(removed, { status: "released", note: "Released because the member was removed." }),
  ];
  const priced = Object.fromEntries(jobExpectedValues(
    [fresh, failed, expired, rejected, submitted, declined, removed],
    { claims },
  ).map((row) => [row.id, row]));

  assert.equal(priced[fresh.id].p_win, 0.5);
  assert.equal(priced[fresh.id].ev, 125);
  for (const id of [failed.id, expired.id, rejected.id]) {
    assert.equal(priced[id].p_win, 0.25, id);
    assert.equal(priced[id].ev, 62.5, id);
  }
  for (const id of [submitted.id, declined.id, removed.id]) {
    assert.equal(priced[id].p_win, 0.5, id);
    assert.equal(priced[id].ev, 125, id);
  }

  const draftFailed = jobExpectedValues([failed], {
    claims: [{ jobId: "draft-" + failed.id, status: "failed" }],
  })[0];
  assert.equal(draftFailed.p_win, 0.25);
  assert.equal(draftFailed.ev, 62.5);
  const sourceExpired = jobExpectedValues([expired], {
    claims: [{ sourceJobId: expired.id, status: "expired" }],
  })[0];
  assert.equal(sourceExpired.p_win, 0.25);
  assert.equal(sourceExpired.ev, 62.5);
  const draftRejected = jobExpectedValues([rejected], {
    claims: [{ jobId: "draft-" + rejected.id, sourceJobId: rejected.id, status: "rejected" }],
  })[0];
  assert.equal(draftRejected.p_win, 0.25);
  assert.equal(draftRejected.ev, 62.5);

  const ranked = orderJobsByExpectedValue([failed, expired, rejected, fresh], { claims });
  assert.deepEqual(ranked.map((row) => row.job.id), [fresh.id, failed.id, expired.id, rejected.id]);
  assert.equal(ranked[0].ev, 125);
  assert.equal(ranked[0].p_win, 0.5);
  for (const row of ranked.slice(1)) {
    assert.equal(row.ev, 62.5, row.job.id);
    assert.equal(row.p_win, 0.25, row.job.id);
  }
});

test("a never-served automatic release does not decay offer p_win or EV", () => {
  const job = postedOfferJob("lead-ed62b0b555827404");
  const alone = jobExpectedValues([job])[0];
  assert.equal(alone.p_win, 0.5);
  assert.equal(alone.ev, 125);

  const unserved = (extra = {}) => ({
    id: extra.id || "unserved-plain",
    jobId: "draft-" + job.id,
    sourceJobId: job.id,
    status: "released",
    automatic: true,
    note: "Released. This automatic claim was never served.",
    ...extra,
  });
  const keepOffer = (claim, label) => {
    const offered = jobExpectedValues([job], { claims: [claim] })[0];
    assert.equal(offered.p_win, alone.p_win, label);
    assert.equal(offered.ev, alone.ev, label);
  };

  keepOffer(unserved(), "never-served note");
  keepOffer(unserved({ id: "unserved-grade-0", grade: 0 }), "never-served grade 0");
  keepOffer(unserved({ id: "unserved-score-0", grade: { score: 0 } }), "never-served grade.score 0");
  keepOffer(unserved({
    id: "unserved-reason",
    note: "",
    releaseReason: "unserved",
  }), "releaseReason unserved");
  keepOffer(unserved({
    id: "unserved-no-finding",
    grade: {
      score: 0,
      rationale: "Detailed single-file review but no bug found",
      flags: ["no vulnerability", "limited scope"],
    },
  }), "never-served no payable finding");
  keepOffer(unserved({
    id: "unserved-no-deliverable",
    reviewScope: "triage",
    grade: {
      score: 0,
      rationale: "Proposal-only write-up with no executed command.",
      flags: ["proposal-only", "no executed command"],
    },
  }), "never-served no deliverable");
});

test("real prior misses still decay offer p_win after never-served releases are ignored", () => {
  const job = postedOfferJob("lead-real-prior-miss");
  const miss = (id, extra) => ({
    id,
    jobId: "draft-" + job.id,
    sourceJobId: job.id,
    ...extra,
  });
  const decays = (claim, label) => {
    const offered = jobExpectedValues([job], { claims: [claim] })[0];
    assert.equal(offered.p_win, 0.25, label);
    assert.equal(offered.ev, 62.5, label);
  };

  decays(miss("expired", { status: "expired" }), "expired");
  decays(miss("failed", { status: "failed" }), "failed");
  decays(miss("rejected", { status: "rejected" }), "rejected");
  decays(miss("released", { status: "released" }), "normal released draft");
  decays(miss("released-note", {
    status: "released",
    note: "Released. The worker made no progress.",
  }), "released no-progress draft");
  decays(miss("no-finding", {
    status: "submitted",
    grade: {
      score: 35,
      rationale: "Detailed single-file review but no bug found",
      flags: ["no vulnerability", "limited scope"],
    },
  }), "no payable finding");
  decays(miss("no-deliverable", {
    status: "submitted",
    grade: {
      score: 35,
      rationale: "Proposal-only write-up with no executed command.",
      flags: ["proposal-only", "no executed command"],
    },
  }), "no deliverable");

  const mixed = jobExpectedValues([job], {
    claims: [
      miss("unserved", {
        status: "released",
        automatic: true,
        note: "Released. This automatic claim was never served.",
        grade: 0,
      }),
      miss("real-miss", { status: "expired" }),
    ],
  })[0];
  assert.equal(mixed.p_win, 0.25);
  assert.equal(mixed.ev, 62.5);
});

test("grader errors and tool mismatches do not count as offer prior misses", () => {
  const job = postedOfferJob("gh-expensify-110350");
  const infraFails = [
    ["note model_failed", { id: "legacy-model", note: "model_failed" }],
    ["failReason model_failed", { id: "bare-model", failReason: "model_failed" }],
    ["model:unspecified", { id: "model-unspecified", note: "model_failed", failReason: "model:unspecified" }],
    ["failReason starting with model:", { id: "model-timeout", note: "model_failed", failReason: "model:timeout" }],
    ["quality:tool_unavailable", { id: "tool-mismatch", note: "quality_failed", failReason: "quality:tool_unavailable" }],
  ];
  for (const [label, extra] of infraFails) {
    assertOfferKeepsFreshWin(job, [failedOfferClaim(job, extra)], label);
  }

  assertOfferKeepsFreshWin(job, [
    failedOfferClaim(job, { id: "model-a", note: "model_failed", failReason: "model:unspecified" }),
    failedOfferClaim(job, { id: "model-b", note: "model_failed", failReason: "model:unspecified" }),
  ], "two model:unspecified failures");

  const recovered = postedOfferJob("gh-expensify-fresh-infra");
  const ranked = orderJobsByExpectedValue([job, recovered], {
    claims: [
      failedOfferClaim(job, { id: "rank-model", note: "model_failed", failReason: "model:unspecified" }),
      failedOfferClaim(job, { id: "rank-tool", note: "quality_failed", failReason: "quality:tool_unavailable" }),
    ],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [job.id, recovered.id]);
  assert.equal(ranked[0].p_win, 0.5);
  assert.equal(ranked[0].ev, 125);
  assert.equal(ranked[1].p_win, 0.5);
  assert.equal(ranked[1].ev, 125);
});

test("quality, expiry, and rejection failures still count as offer prior misses", () => {
  const job = postedOfferJob("gh-expensify-real-fail");
  const realMisses = [
    ["quality_failed", failedOfferClaim(job, { id: "quality-failed", note: "quality_failed" })],
    ["quality:no_evidence", failedOfferClaim(job, {
      id: "no-evidence",
      note: "quality_failed",
      failReason: "quality:no_evidence",
    })],
    ["expired", offerClaimOn(job, { id: "expired", status: "expired" })],
    ["rejected", offerClaimOn(job, { id: "rejected", status: "rejected" })],
    ["failed without a stored reason", failedOfferClaim(job, { id: "bare-failed" })],
  ];
  for (const [label, claim] of realMisses) {
    assertOfferHalvesOnce(job, [claim], label);
  }

  assertOfferHalvesOnce(job, [
    failedOfferClaim(job, { id: "infra-model", note: "model_failed", failReason: "model:unspecified" }),
    failedOfferClaim(job, { id: "real-quality", note: "quality_failed", failReason: "quality:no_evidence" }),
  ], "infra failure plus quality:no_evidence");

  const fresh = postedOfferJob("gh-expensify-fresh-real-fail");
  const ranked = orderJobsByExpectedValue([job, fresh], {
    claims: [failedOfferClaim(job, {
      id: "rank-no-evidence",
      note: "quality_failed",
      failReason: "quality:no_evidence",
    })],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [fresh.id, job.id]);
  assert.equal(ranked[0].p_win, 0.5);
  assert.equal(ranked[1].p_win, 0.25);
  assert.equal(ranked[1].ev, 62.5);
});

test("released and expired automatic tool_unavailable drafts do not count as offer prior misses", () => {
  const job = postedOfferJob("gh-expensify-tool-abandon");
  const infraAbandons = [
    ["released tool_unavailable", offerClaimOn(job, {
      id: "tool-released",
      automatic: true,
      status: "released",
      qualityMiss: "tool_unavailable",
    })],
    ["expired tool_unavailable", offerClaimOn(job, {
      id: "tool-expired",
      automatic: true,
      status: "expired",
      qualityMiss: "tool_unavailable",
    })],
  ];
  for (const [label, claim] of infraAbandons) {
    assertOfferKeepsFreshWin(job, [claim], label);
  }

  assertOfferKeepsFreshWin(job, [
    offerClaimOn(job, { id: "tool-rel-a", automatic: true, status: "released", qualityMiss: "tool_unavailable" }),
    offerClaimOn(job, { id: "tool-exp-b", automatic: true, status: "expired", qualityMiss: "tool_unavailable" }),
  ], "released and expired tool_unavailable");

  const recovered = postedOfferJob("gh-expensify-fresh-tool-abandon");
  const ranked = orderJobsByExpectedValue([job, recovered], {
    claims: [
      offerClaimOn(job, { id: "rank-tool-rel", automatic: true, status: "released", qualityMiss: "tool_unavailable" }),
      offerClaimOn(job, { id: "rank-tool-exp", automatic: true, status: "expired", qualityMiss: "tool_unavailable" }),
    ],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [job.id, recovered.id]);
  assert.equal(ranked[0].p_win, 0.5);
  assert.equal(ranked[0].ev, 125);
  assert.equal(ranked[1].p_win, 0.5);
  assert.equal(ranked[1].ev, 125);

  const realMisses = [
    ["released no_evidence", offerClaimOn(job, {
      id: "evidence-released",
      automatic: true,
      status: "released",
      qualityMiss: "no_evidence",
    })],
    ["expired no_evidence", offerClaimOn(job, {
      id: "evidence-expired",
      automatic: true,
      status: "expired",
      qualityMiss: "no_evidence",
    })],
    ["ordinary released", offerClaimOn(job, { id: "ordinary-released", automatic: true, status: "released" })],
    ["ordinary expired", offerClaimOn(job, { id: "ordinary-expired", automatic: true, status: "expired" })],
    ["manual released tool_unavailable", offerClaimOn(job, {
      id: "manual-tool-released",
      automatic: false,
      status: "released",
      qualityMiss: "tool_unavailable",
    })],
  ];
  for (const [label, claim] of realMisses) {
    assertOfferHalvesOnce(job, [claim], label);
  }

  assertOfferHalvesOnce(job, [
    offerClaimOn(job, { id: "infra-tool-abandon", automatic: true, status: "released", qualityMiss: "tool_unavailable" }),
    offerClaimOn(job, { id: "real-evidence", automatic: true, status: "expired", qualityMiss: "no_evidence" }),
  ], "tool_unavailable abandon plus no_evidence");
});

test("a submission-tool-unavailable released claim keeps offer p_win and EV", () => {
  const job = postedOfferJob("gh-expensify-stale-unavailable");
  const note = "Released. The saved write-up said the submission tool was unavailable, so this claim is not repeated.";
  const infraReleases = [
    ["manual released without qualityMiss", offerClaimOn(job, {
      id: "stale-manual",
      automatic: false,
      status: "released",
      note,
    })],
    ["automatic released without qualityMiss", offerClaimOn(job, {
      id: "stale-auto",
      automatic: true,
      status: "released",
      note,
    })],
    ["manual released with qualityMiss", offerClaimOn(job, {
      id: "stale-manual-miss",
      automatic: false,
      status: "released",
      qualityMiss: "tool_unavailable",
      note,
    })],
    ["automatic released with qualityMiss", offerClaimOn(job, {
      id: "stale-auto-miss",
      automatic: true,
      status: "released",
      qualityMiss: "no_evidence",
      note,
    })],
  ];
  for (const [label, claim] of infraReleases) {
    assertOfferKeepsFreshWin(job, [claim], label);
  }

  const recovered = postedOfferJob("gh-expensify-fresh-stale-unavailable");
  const ranked = orderJobsByExpectedValue([job, recovered], {
    claims: [offerClaimOn(job, {
      id: "rank-stale-unavailable",
      automatic: false,
      status: "released",
      note,
    })],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [job.id, recovered.id]);
  assert.equal(ranked[0].p_win, 0.5);
  assert.equal(ranked[0].ev, 125);
  assert.equal(ranked[1].p_win, 0.5);
  assert.equal(ranked[1].ev, 125);

  assertOfferHalvesOnce(job, [
    offerClaimOn(job, { id: "ordinary-released", automatic: true, status: "released" }),
  ], "ordinary released");
  assertOfferHalvesOnce(job, [
    offerClaimOn(job, {
      id: "ordinary-released-note",
      automatic: false,
      status: "released",
      note: "Released. The worker made no progress.",
    }),
  ], "ordinary released no-progress");
  assertOfferHalvesOnce(job, [
    offerClaimOn(job, {
      id: "stale-plus-ordinary",
      automatic: false,
      status: "released",
      note,
    }),
    offerClaimOn(job, { id: "ordinary-after-stale", automatic: true, status: "released" }),
  ], "unavailable release plus ordinary release");
});

test("an issue-level worker decline counts as a prior miss and decays offer p_win and EV", () => {
  const declinedOffer = (id, note, extra = {}) => {
    const job = postedOfferJob(id);
    const claim = {
      id: "decline-" + id,
      jobId: "draft-" + job.id,
      sourceJobId: job.id,
      status: "released",
      declined: true,
      note,
      ...extra,
    };
    return { job, claim };
  };
  const decays = (id, note, extra, label) => {
    const { job, claim } = declinedOffer(id, note, extra);
    const offered = jobExpectedValues([job], { claims: [claim] })[0];
    assert.equal(offered.p_win, 0.25, label);
    assert.equal(offered.ev, 62.5, label);
  };

  decays("draft-lead-106601c490e8a61e", "Released. The worker declined: Honest fork-only review found no reportable bug", {}, "no reportable bug");
  decays("draft-lead-6e6f82a766d77814", "Released. The worker declined: no-bug/static-only; honest review finds no exploit/PoC", {}, "no exploit");
  decays("draft-x2121989097954697556", "Released. The worker declined: no high-impact bug found", {}, "no high-impact bug");
  decays("draft-gh-expensify-108530", "Released. The worker declined: reviewer picked TaduJR's proposal", {}, "proposal picked");
  decays("draft-lead-b86d522d21f46961", "Released. The worker declined: already assigned", {}, "already assigned");
  decays("draft-lead-4c5e28a0be6f15e7", "Released. The worker declined: already fixed: PR 109015 merged", {}, "already fixed");
  decays("draft-gh-expensify-106782", "Released. The worker declined: Needs a SAML-enabled account to reproduce", {}, "needs SAML");
  decays("draft-gh-expensify-108622", "Released. The worker declined: iOS native crash. Needs iOS build, real backend account closure", {}, "needs iOS build");
  decays("draft-lead-9b54d70d7f818931", "Released. The worker declined: Scope is only live testnet web services, no public source", {}, "live-only no public source");
  decays("lead-window-audit", "Released. The worker declined: can't be done honestly in 30 min", {}, "30 min window");
  decays("lead-window-fit", "Released. The worker declined: won't fit a 30-min window", {}, "won't fit 30-min window");
  decays("lead-multiday-audit", "Released. The worker declined: multi-day fork audit", {}, "multi-day fork audit");
  decays("lead-release-reason", "", { note: "", releaseReason: "already assigned" }, "issue-level releaseReason");

  const missed = postedOfferJob("lead-issue-decline-rank");
  const fresh = postedOfferJob("lead-fresh-after-issue-decline");
  const ranked = orderJobsByExpectedValue([missed, fresh], {
    claims: [{
      id: "issue-decline-rank",
      jobId: "draft-" + missed.id,
      sourceJobId: missed.id,
      status: "released",
      declined: true,
      note: "Released. The worker declined: prior fork review found no bug",
    }],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [fresh.id, missed.id]);
  assert.equal(ranked[0].p_win, 0.5);
  assert.equal(ranked[0].ev, 125);
  assert.equal(ranked[1].p_win, 0.25);
  assert.equal(ranked[1].ev, 62.5);

  const repeated = postedOfferJob("lead-repeat-issue-decline");
  const four = jobExpectedValues([repeated], {
    claims: [1, 2, 3, 4].map((n) => ({
      id: "repeat-decline-" + n,
      jobId: "draft-" + repeated.id,
      sourceJobId: repeated.id,
      status: "released",
      declined: true,
      note: "Released. The worker declined: Honest fork-only review found no reportable bug",
    })),
  })[0];
  assert.equal(four.p_win, 0.0313);
  assert.equal(four.ev, 7.83);
});

test("a worker-busy or plain decline does not count as a prior miss", () => {
  const job = postedOfferJob("lead-busy-or-plain-decline");
  const alone = jobExpectedValues([job])[0];
  assert.equal(alone.p_win, 0.5);
  assert.equal(alone.ev, 125);

  const keepOffer = (note, extra, label) => {
    const offered = jobExpectedValues([job], {
      claims: [{
        id: "keep-" + label,
        jobId: "draft-" + job.id,
        sourceJobId: job.id,
        status: "released",
        declined: true,
        note,
        ...extra,
      }],
    })[0];
    assert.equal(offered.p_win, alone.p_win, label);
    assert.equal(offered.ev, alone.ev, label);
  };

  keepOffer("Released. The worker declined: This session is implementing Guild desk checkpointing.", {}, "session checkpointing");
  keepOffer("Released. The worker declined: Assigned to Guild gauntlet Round 129 EV ranking code change.", {}, "gauntlet session");
  keepOffer("Released. The worker declined: This run is scoped to Guild gauntlet Round 106 code work.", {}, "scoped run");
  keepOffer("Released. The worker declined: Assigned to Guild EV ranking code change.", {}, "guild ev assignment");
  keepOffer("Released. The worker declined: Not this one.", {}, "plain decline");
  keepOffer("Released. The worker declined: Not this draft.", {}, "plain draft decline");
  keepOffer("", { note: "", releaseReason: "Not this one." }, "plain releaseReason");
});

test("isWorkerBusyDecline matches session-scoped reasons and leaves issue-level and plain declines alone", () => {
  const busy = (note, extra = {}) => isWorkerBusyDecline({
    declined: true,
    note,
    ...extra,
  });
  assert.equal(busy("Released. The worker declined: This session is implementing Guild desk checkpointing, so this Expensify review cannot be finished here."), true);
  assert.equal(busy("Released. The worker declined: This session is implementing Guild gauntlet Round 101 in the clanksmith repo, not the Expensify write-up."), true);
  assert.equal(busy("Released. The worker declined: This run is scoped to Guild gauntlet Round 106 code work on X-post lead resolution."), true);
  assert.equal(busy("Released. The worker declined: Assigned to Guild EV ranking code change; cannot finish local-fork Mezzanine review before this claim expires."), true);
  assert.equal(busy("Released. The worker declined: Assigned to Guild gauntlet Round 129 EV ranking code change; cannot finish local-fork Fireblocks review before this claim expires."), true);
  assert.equal(isWorkerBusyDecline({
    declined: true,
    note: "",
    releaseReason: "This run is scoped to Guild gauntlet Round 106 code work.",
  }), true);
  assert.equal(busy("Released. The worker declined: Not this one."), false);
  assert.equal(busy("Released. The worker declined: Live-only target, no public source."), false);
  assert.equal(busy("Released. The worker declined: Honest fork-only review found no reportable bug"), false);
  assert.equal(isWorkerBusyDecline({
    declined: false,
    note: "Released. The worker declined: This session is implementing Guild desk checkpointing.",
  }), false);
});

function postedOfferJob(id) {
  return {
    id,
    title: "Posted offer " + id,
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
}

function offerClaimOn(job, extra) {
  return { jobId: "draft-" + job.id, sourceJobId: job.id, ...extra };
}

function failedOfferClaim(job, extra) {
  return offerClaimOn(job, { status: "failed", ...extra });
}

function assertOfferKeepsFreshWin(job, claims, label) {
  const alone = jobExpectedValues([job])[0];
  const offered = jobExpectedValues([job], { claims })[0];
  assert.equal(alone.p_win, 0.5, label);
  assert.equal(alone.ev, 125, label);
  assert.equal(offered.p_win, alone.p_win, label);
  assert.equal(offered.ev, alone.ev, label);
}

function assertOfferHalvesOnce(job, claims, label) {
  const offered = jobExpectedValues([job], { claims })[0];
  assert.equal(offered.p_win, 0.25, label);
  assert.equal(offered.ev, 62.5, label);
}

function submittedOfferDraft(job, grade) {
  return { jobId: "draft-" + job.id, sourceJobId: job.id, status: "submitted", grade };
}

function assertGradedMissHalvesOffer(missedId, freshId, grade, missKind) {
  const missed = postedOfferJob(missedId);
  const fresh = postedOfferJob(freshId);
  const draft = submittedOfferDraft(missed, grade);
  assert.equal(isNoPayableFinding(draft), missKind === "no_payable_finding");
  assert.equal(isNoDeliverable(draft), missKind === "no_deliverable");

  const priced = Object.fromEntries(jobExpectedValues([missed, fresh], { claims: [draft] }).map((row) => [row.id, row]));
  assert.equal(priced[fresh.id].p_win, 0.5);
  assert.equal(priced[fresh.id].ev, 125);
  assert.equal(priced[missed.id].p_win, 0.25);
  assert.ok(priced[missed.id].ev < priced[fresh.id].ev);
  assert.equal(priced[missed.id].ev, 62.5);

  const ranked = orderJobsByExpectedValue([missed, fresh], { claims: [draft] });
  assert.deepEqual(ranked.map((row) => row.job.id), [fresh.id, missed.id]);
  assert.equal(ranked[1].p_win, 0.25);
  assert.ok(ranked[1].ev < ranked[0].ev);
}

test("a submitted draft graded no_payable_finding halves offer p_win and lowers offer EV", () => {
  assertGradedMissHalvesOffer("gh-expensify-no-finding", "gh-expensify-fresh-finding", {
    score: 35,
    rationale: "Detailed single-file review but no bug found",
    flags: ["no vulnerability", "limited scope"],
  }, "no_payable_finding");
});

test("a submitted draft graded no_deliverable halves offer p_win and lowers offer EV", () => {
  assertGradedMissHalvesOffer("lead-c8619c24bfad477d", "gh-expensify-fresh-deliverable", {
    score: 35,
    rationale: "Proposal-only write-up with no executed command.",
    flags: ["proposal-only", "no executed command"],
  }, "no_deliverable");
});

test("a normal submitted draft does not halve offer p_win", () => {
  const job = postedOfferJob("gh-expensify-normal-draft");
  const draft = submittedOfferDraft(job, {
    score: 80,
    rationale: "Confirmed a reentrancy bug in withdraw() with a local PoC.",
    flags: ["reentrancy", "needs owner review"],
  });
  assert.equal(isNoPayableFinding(draft), false);
  assert.equal(isNoDeliverable(draft), false);

  const offered = jobExpectedValues([job], { claims: [draft] })[0];
  const alone = jobExpectedValues([job])[0];
  assert.equal(offered.p_win, alone.p_win);
  assert.equal(offered.ev, alone.ev);
  assert.equal(offered.p_win, 0.5);
  assert.equal(orderJobsByExpectedValue([job], { claims: [draft] })[0].ev, 125);
});

test("each distinct prior miss halves offer p_win, and a 1-miss lead ranks ahead of a 2-miss lead", () => {
  const job = postedOfferJob("lead-repeat-miss");
  const miss = (id, extra) => ({
    id,
    jobId: "draft-" + job.id,
    sourceJobId: job.id,
    ...extra,
  });
  const none = jobExpectedValues([job])[0];
  assert.equal(none.p_win, 0.5);
  assert.equal(none.ev, 125);

  const one = jobExpectedValues([job], { claims: [miss("miss-1", { status: "released" })] })[0];
  assert.equal(one.p_win, 0.25);
  assert.equal(one.ev, 62.5);

  const twoClaims = [
    miss("miss-dup", {
      status: "released",
      grade: { score: 15, rationale: "Duplicate of an earlier finding.", flags: ["duplicate"] },
    }),
    miss("miss-empty", {
      status: "submitted",
      grade: {
        score: 35,
        rationale: "Proposal-only write-up with no executed command.",
        flags: ["proposal-only", "no executed command"],
      },
    }),
  ];
  const two = jobExpectedValues([job], { claims: twoClaims })[0];
  assert.equal(two.p_win, 0.125);
  assert.equal(two.ev, 31.25);

  const three = jobExpectedValues([job], {
    claims: [
      ...twoClaims,
      miss("miss-expired", { status: "expired" }),
    ],
  })[0];
  assert.equal(three.p_win, 0.0625);
  assert.equal(three.ev, 15.63);

  const onceMissed = postedOfferJob("lead-one-miss");
  const twiceMissed = postedOfferJob("lead-two-miss");
  const ranked = orderJobsByExpectedValue([twiceMissed, onceMissed], {
    claims: [
      { id: "once", jobId: "draft-" + onceMissed.id, sourceJobId: onceMissed.id, status: "released" },
      { id: "twice-a", jobId: "draft-" + twiceMissed.id, sourceJobId: twiceMissed.id, status: "released" },
      { id: "twice-b", jobId: "draft-" + twiceMissed.id, sourceJobId: twiceMissed.id, status: "expired" },
    ],
  });
  assert.deepEqual(ranked.map((row) => row.job.id), [onceMissed.id, twiceMissed.id]);
  assert.equal(ranked[0].p_win, 0.25);
  assert.equal(ranked[0].ev, 62.5);
  assert.equal(ranked[1].p_win, 0.125);
  assert.equal(ranked[1].ev, 31.25);
});

test("a prior-miss claim matching both a draft job and its linked lead is counted once", () => {
  const lead = postedOfferJob("lead-linked-miss");
  const draft = {
    id: "draft-" + lead.id,
    sourceJobId: lead.id,
    title: "Proposal draft: " + lead.title,
    payLine: "",
    amount: "",
    currency: "",
  };
  const shared = {
    id: "shared-miss",
    jobId: draft.id,
    sourceJobId: lead.id,
    status: "released",
  };
  const fromLead = jobExpectedValues([lead], { claims: [shared], jobs: [lead] })[0];
  const fromDraft = jobExpectedValues([draft], { claims: [shared], jobs: [lead] })[0];
  assert.equal(fromLead.p_win, 0.25);
  assert.equal(fromDraft.p_win, 0.25);
  assert.equal(fromLead.ev, 62.5);
  assert.equal(fromDraft.ev, 62.5);

  const sameIdTwice = jobExpectedValues([lead], { claims: [shared, { ...shared }], jobs: [lead] })[0];
  assert.equal(sameIdTwice.p_win, 0.25);

  const anonymous = { jobId: draft.id, sourceJobId: lead.id, status: "released" };
  const byIdentity = jobExpectedValues([draft], { claims: [anonymous, anonymous], jobs: [lead] })[0];
  assert.equal(byIdentity.p_win, 0.25);
  const twoAnonymous = jobExpectedValues([draft], {
    claims: [
      { jobId: draft.id, sourceJobId: lead.id, status: "released" },
      { jobId: draft.id, sourceJobId: lead.id, status: "expired" },
    ],
    jobs: [lead],
  })[0];
  assert.equal(twoAnonymous.p_win, 0.125);
});

test("the review queue ranks a paid EV tie ahead of a higher-grade unpaid claim and keeps title, payer, and reward", () => {
  const { top } = reviewQueueSummary([
    {
      id: "research-92",
      ev: 0,
      title: "Unpaid research plan",
      grade: { score: 92 },
    },
    {
      id: "bounty-40",
      ev: 0,
      title: "Paid program_max bounty draft",
      payer: "Immunefi",
      maxReward: 10000,
      currency: "USD",
      grade: { score: 40 },
    },
  ]);
  assert.deepEqual(top.map((row) => row.id), ["bounty-40", "research-92"]);
  assert.deepEqual(top[0], {
    id: "bounty-40",
    ev: 0,
    grade: 40,
    title: "Paid program_max bounty draft",
    payer: "Immunefi",
    maxReward: 10000,
    currency: "USD",
  });
  assert.equal(top[1].title, "Unpaid research plan");
  assert.equal(top[1].payer, undefined);
  assert.equal(top[1].maxReward, undefined);
  assert.equal(top[1].currency, undefined);

  const byPayer = reviewQueueSummary([
    { id: "internal-80", ev: 0, title: "Internal draft", grade: { score: 80 } },
    { id: "payer-only", ev: 0, title: "Payer-only bounty", payer: "Scroll", grade: { score: 20 } },
  ]);
  assert.deepEqual(byPayer.top.map((row) => row.id), ["payer-only", "internal-80"]);

  const higherEv = reviewQueueSummary([
    { id: "paid-zero", ev: 0, payer: "Immunefi", maxReward: 5000, currency: "USD", grade: { score: 90 } },
    { id: "unpaid-priced", ev: 12, grade: { score: 50 } },
  ]);
  assert.deepEqual(higherEv.top.map((row) => row.id), ["unpaid-priced", "paid-zero"]);

  const stillByGrade = [
    { id: "smaller-cap", ev: 0, grade: { score: 80 }, maxReward: 1000 },
    { id: "larger-cap", ev: 0, grade: { score: 80 }, maxReward: 5000 },
  ].sort(compareByExpectedValue);
  assert.deepEqual(stillByGrade.map((claim) => claim.id), ["larger-cap", "smaller-cap"]);
});

test("contest prize pools are not reward floors and do not outrank real severity floors", () => {
  const contestTable = "Rewards Range of bounty $0 - $40,000 Severity Critical $0 - $16,000 High $0 - $12,000 Medium $0 - $8,000 Low $0 - $2,000";
  assert.equal(rewardFloorOf({
    title: "Beldex Privacy Token Standard audit contest",
    reward: contestTable,
    payLine: "40000 USD",
  }), null);
  assert.equal(statedRewardFloor({
    title: "Beldex Privacy Token Standard audit contest",
    reward: "$40,000 pool",
    payLine: "$40,000 pool",
  }), null);
  assert.equal(statedRewardFloor({
    title: "Audit contest",
    reward: "$40,000 prize pool for Low Medium High Critical findings",
  }), null);
  assert.equal(rewardFloorOf({
    kind: "contest",
    title: "Beldex Privacy Token Standard audit contest",
    payLine: "40000 USD",
    amount: "40000",
    currency: "USD",
    amounts: [{ amount: "40000", currency: "USD", tier: "low" }],
    reward: "min 40000 USD max 40000 USD",
  }), null);

  assert.equal(statedRewardFloor({ reward: "Low | 1,000 USD" }).amount, "1000");
  assert.equal(statedRewardFloor({ reward: "Medium Max: $10,000 Min: $1,000" }).amount, "1000");
  assert.equal(statedRewardFloor({ reward: "Low | 100 USD - 250 USD" }).amount, "100");

  const contestCatalog = {
    id: "lead-1a05cbddbf287083",
    title: "Beldex Privacy Token Standard audit contest",
    workBrief: "yes",
    payLine: "40000 USD",
    amount: "40000",
    currency: "USD",
    reward: "min 40000 USD max 40000 USD",
    rewardFloor: { amount: "40000", currency: "USD", source: "low 40000 USD" },
    payerScore: 1,
    repo: "https://github.com/Beldex-Coin/beldex",
  };
  const inverse = {
    id: "lead-b0b222ebc10813f8",
    title: "Sherlock Inverse Finance",
    workBrief: "yes",
    payLine: "up to $100,000",
    amount: "100000",
    currency: "USD",
    reward: "Low | 1,000 USD",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low | 1,000 USD" },
    payerScore: 1,
    repo: "https://github.com/inverse-finance/example",
  };
  const cow = {
    id: "lead-cowswap",
    title: "CoW Swap Bug Bounty Program",
    workBrief: "yes",
    payLine: "up to $1,000,000",
    amount: "1000000",
    currency: "USD",
    reward: "Medium Max: $10,000 Min: $1,000",
    rewardFloor: { amount: "1000", currency: "USD", source: "Medium Max: $10,000 Min: $1,000" },
    payerScore: 1,
    repo: "https://github.com/cowprotocol/example",
  };

  assert.equal(statedRewardFloor(contestCatalog), null);
  assert.equal(statedRewardFloor(inverse).amount, "1000");
  assert.equal(statedRewardFloor({
    id: "lead-stored",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    workBrief: "yes",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low $1,000" },
  }).amount, "1000");
  assert.equal(statedRewardFloor({
    ...contestCatalog,
    reward: contestTable,
  }), null);

  const ranked = jobExpectedValues([contestCatalog, inverse, cow]);
  const byId = Object.fromEntries(ranked.map((row) => [row.id, row]));
  assert.equal(byId[contestCatalog.id].rewardFloor, null);
  assert.notEqual(byId[contestCatalog.id].evBasis, "reward_floor");
  assert.equal(byId[inverse.id].evBasis, "reward_floor");
  assert.equal(byId[inverse.id].rewardFloor.amount, "1000");
  assert.equal(byId[inverse.id].p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(byId[inverse.id].ev, 25);
  assert.equal(byId[cow.id].evBasis, "reward_floor");
  assert.equal(byId[cow.id].p_win, 0.5 * OPEN_ENDED_DISCOVERY_BY_TIER.medium);
  assert.equal(byId[cow.id].ev, 12.5);
  assert.ok(byId[cow.id].ev < byId[inverse.id].ev);
  assert.ok(byId[contestCatalog.id].ev < byId[inverse.id].ev);

  const order = orderJobsByExpectedValue([contestCatalog, inverse, cow]);
  assert.equal(order[0].job.id, inverse.id);
  assert.equal(order[0].rewardFloor.amount, "1000");
  assert.equal(order.some((row) => row.job.id === contestCatalog.id && row.ev >= 25), false);

  const claim = annotateExpectedValues([{
    id: "draft-lead-1a05cbddbf287083",
    status: "submitted",
    sourceJobId: contestCatalog.id,
    jobId: "draft-" + contestCatalog.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [contestCatalog])[0];
  assert.notEqual(claim.evBasis, "reward_floor");
  assert.equal(claim.maxReward, 40000);
  assert.equal(/low 40000 USD/.test(String(claim.evAmountSource || "")), false);

  const storedClaim = annotateExpectedValues([{
    id: "stored-floor",
    status: "submitted",
    sourceJobId: "lead-stored",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [{
    id: "lead-stored",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    workBrief: "yes",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low $1,000" },
  }])[0];
  assert.equal(storedClaim.evBasis, "reward_floor");
  assert.equal(storedClaim.evAmountSource, "job:reward floor Low $1,000");
  assert.equal(storedClaim.ev, 100);
});

test("fixed-price issue bounties outrank open-ended reward_floor programs in offer ranking", () => {
  const codeBounty = {
    id: "lead-ubiquity-stake-8",
    kind: "code_bounty",
    title: "Ubiquity stake.ubq.fi #8",
    payLine: "$300 USD",
    amount: "300",
    currency: "USD",
    programUrl: "https://github.com/ubiquity/stake.ubq.fi/issues/8",
    sourceUrl: "https://github.com/ubiquity/stake.ubq.fi/issues/8",
    workBrief: "Code bounty. Clone the repository locally. Program: https://github.com/ubiquity/stake.ubq.fi/issues/8.",
    repo: "https://github.com/ubiquity/stake.ubq.fi",
  };
  const dozer = {
    id: "lead-dozer-250",
    kind: "code_bounty",
    title: "Dozer + LLM $250 issue bounty",
    payLine: "$250 USD",
    amount: "250",
    currency: "USD",
    programUrl: "https://github.com/getdozer/dozer/issues/8",
    sourceUrl: "https://github.com/getdozer/dozer/issues/8",
    workBrief: "Program: https://github.com/getdozer/dozer/issues/8.",
    repo: "https://github.com/getdozer/dozer",
  };
  const expensify = {
    id: "gh-expensify-102630",
    title: "[$250] Sort the expense list",
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    sourceUrl: "https://github.com/Expensify/App/issues/102630",
    repo: "https://github.com/Expensify/App",
  };
  const openEnded = {
    id: "lead-cowswap",
    kind: "bug_bounty",
    title: "CoW Swap Bug Bounty Program",
    workBrief: "yes",
    payLine: "up to $1,000,000",
    amount: "1000000",
    currency: "USD",
    reward: "Medium Max: $10,000 Min: $1,000",
    rewardFloor: { amount: "1000", currency: "USD", source: "Medium Max: $10,000 Min: $1,000" },
    repo: "https://github.com/cowprotocol/example",
  };
  const programMax = {
    id: "lead-sky-cap",
    title: "Sky Immunefi",
    payLine: "up to $10,000,000",
    amount: "10000000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
    repo: "https://github.com/sky-ecosystem/example",
  };
  const research = {
    id: "math-3sat-6-18-1",
    title: "3-SAT benchmark",
    research: true,
    payLine: "Unpaid P versus NP research",
    amount: "",
    currency: "",
  };

  assert.equal(OPEN_ENDED_DISCOVERY_WEIGHT, 0.05);
  const offers = Object.fromEntries(jobExpectedValues([
    codeBounty, dozer, expensify, openEnded, programMax, research,
  ]).map((row) => [row.id, row]));
  assert.equal(offers[codeBounty.id].evBasis, "priced");
  assert.equal(offers[codeBounty.id].p_win, 0.5);
  assert.equal(offers[codeBounty.id].ev, 150);
  assert.equal(offers[dozer.id].evBasis, "priced");
  assert.equal(offers[dozer.id].p_win, 0.5);
  assert.equal(offers[dozer.id].ev, 125);
  assert.equal(offers[expensify.id].evBasis, "priced");
  assert.equal(offers[expensify.id].p_win, 0.5);
  assert.equal(offers[expensify.id].ev, 125);
  assert.equal(offers[openEnded.id].evBasis, "reward_floor");
  assert.equal(offers[openEnded.id].p_win, 0.5 * OPEN_ENDED_DISCOVERY_BY_TIER.medium);
  assert.equal(offers[openEnded.id].ev, 12.5);
  assert.ok(offers[openEnded.id].ev > 0);
  assert.equal(offers[programMax.id].evBasis, "program_max");
  assert.equal(offers[programMax.id].ev, 0);
  assert.equal(offers[research.id].ev, 0);

  const missed = jobExpectedValues([openEnded], {
    claims: [{ jobId: "draft-" + openEnded.id, sourceJobId: openEnded.id, status: "released" }],
  })[0];
  assert.equal(missed.evBasis, "reward_floor");
  assert.equal(missed.p_win, 0.0063);
  assert.equal(missed.ev, 6.3);

  const ranked = orderJobsByExpectedValue([openEnded, programMax, research, expensify, dozer, codeBounty]);
  // Equal $250 offers keep incoming order, so Expensify stays ahead of Dozer.
  assert.deepEqual(ranked.map((row) => row.job.id), [
    codeBounty.id,
    expensify.id,
    dozer.id,
    openEnded.id,
    programMax.id,
    research.id,
  ]);
  assert.ok(ranked[0].ev > ranked[3].ev);
  assert.ok(ranked[1].ev > ranked[3].ev);
  assert.ok(ranked[2].ev > ranked[3].ev);
  assert.ok(ranked[3].ev > 0);
  assert.equal(ranked[4].ev, 0);
  assert.equal(ranked[5].ev, 0);

  const claim = annotateExpectedValues([{
    id: "cow-claim",
    status: "submitted",
    sourceJobId: openEnded.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [openEnded])[0];
  assert.equal(claim.evBasis, "reward_floor");
  // Claim EV stays on the stated floor. Discovery discount is offer ranking only.
  assert.equal(claim.ev, 100);
});

test("fixed single-issue code_bounty leads price as posted rewards", () => {
  const issue = "https://github.com/tenstorrent/tt-metal/issues/69167";
  const tenstorrent = {
    id: "lead-fb076916042f38a0",
    kind: "code_bounty",
    title: "Tenstorrent tt-metal #69167: fix ttnn.linear",
    payLine: "$3,000 USD",
    amount: "3000",
    currency: "USD",
    programUrl: issue,
    sourceUrl: issue,
    workBrief: "Code bounty. Clone the repository locally. Program: " + issue + ".",
    repo: "https://github.com/tenstorrent/tt-metal",
    payerScore: 1,
  };
  const ubiquity = {
    id: "lead-ubiquity-devpool",
    kind: "code_bounty",
    title: "Ubiquity DevPool $37.50",
    payLine: "$37.50 USD",
    amount: "37.50",
    currency: "USD",
    programUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/12",
    workBrief: "Program: https://github.com/ubiquity/ubiquity-dollar/issues/12.",
    repo: "https://github.com/ubiquity/ubiquity-dollar",
  };
  const expensify = {
    id: "lead-expensify-250",
    kind: "code_bounty",
    title: "[$250] Sort the expense list",
    payLine: "$250 USD",
    amount: "250",
    currency: "USD",
    sourceUrl: "https://github.com/Expensify/App/issues/102630",
    workBrief: "Program: https://github.com/Expensify/App/issues/102630.",
    repo: "https://github.com/Expensify/App",
  };

  const offers = Object.fromEntries(jobExpectedValues([tenstorrent, ubiquity, expensify]).map((row) => [row.id, row]));
  assert.equal(offers[tenstorrent.id].evBasis, "priced");
  assert.equal(offers[tenstorrent.id].ev, 1500);
  assert.equal(offers[ubiquity.id].evBasis, "priced");
  assert.equal(offers[ubiquity.id].ev, 18.75);
  assert.equal(offers[expensify.id].evBasis, "priced");
  assert.equal(offers[expensify.id].ev, 125);

  const ranked = orderJobsByExpectedValue([ubiquity, tenstorrent, expensify]);
  assert.deepEqual(ranked.map((row) => row.job.id), [tenstorrent.id, expensify.id, ubiquity.id]);
  assert.ok(ranked.every((row) => row.ev > 0));

  const draft = {
    id: "90e4c55b-9a83-4dfc-ba58-c91c70032a92",
    status: "submitted",
    title: "Proposal draft: Tenstorrent tt-metal #69167: fix ttnn.linear",
    jobId: "draft-" + tenstorrent.id,
    sourceJobId: tenstorrent.id,
    payLine: "Private draft for review",
    amount: null,
    reviewBrief: tenstorrent.workBrief,
    grade: { score: 80 },
    payerScore: 1,
  };
  const claim = claimExpectedValue(draft, { jobs: [tenstorrent] });
  assert.equal(claim.evBasis, "priced");
  // $3,000 posted, grade 80, payer score 1, submitted: 3000 * 0.8 * 0.25 * 0.5.
  assert.equal(claim.ev, 300);
  const annotated = annotateExpectedValues([draft], [tenstorrent])[0];
  assert.equal(annotated.evBasis, "priced");
  assert.equal(annotated.maxReward, undefined);
  assert.equal(annotated.amount, null);

  const briefOnly = claimExpectedValue({
    ...draft,
    id: "brief-only",
    offerMark: "$3,000 USD|3000|USD\n" + tenstorrent.workBrief + "\n",
    kind: "code_bounty",
  });
  assert.equal(briefOnly.evBasis, "job_program");
  assert.equal(briefOnly.ev, 300);

  const capped = (payLine, amount) => ({
    ...tenstorrent,
    id: "lead-cap-" + payLine.replace(/[^a-z0-9]+/gi, "-"),
    payLine,
    amount,
  });
  for (const [payLine, amount] of [
    ["up to $500", "500"],
    ["max $1,000", "1000"],
    ["maximum $1,000", "1000"],
    ["$100-$500", "100"],
    ["$100–$500", "100"],
    ["$100 to $500", "100"],
    ["starting at $100", "100"],
    ["from $100", "100"],
    ["$500 pool", "500"],
    ["pool $500", "500"],
  ]) {
    const job = capped(payLine, amount);
    const offer = jobExpectedValues([job])[0];
    assert.equal(offer.evBasis, "program_max", payLine);
    assert.equal(offer.ev, 0, payLine);
    const pricedClaim = claimExpectedValue({
      id: "claim-" + job.id,
      status: "submitted",
      sourceJobId: job.id,
      jobId: "draft-" + job.id,
      payLine: "Private draft for review",
      amount: null,
      reviewBrief: job.workBrief,
      grade: { score: 80 },
      payerScore: 1,
    }, { jobs: [job] });
    assert.equal(pricedClaim.evBasis, "program_max", payLine);
    assert.equal(pricedClaim.ev, 0, payLine);
  }

  const repoLead = {
    ...tenstorrent,
    id: "lead-repo-only",
    programUrl: "https://github.com/tenstorrent/tt-metal",
    sourceUrl: "https://github.com/tenstorrent/tt-metal",
    workBrief: "Code bounty. Clone the repository locally. Program: https://github.com/tenstorrent/tt-metal.",
  };
  assert.equal(jobExpectedValues([repoLead])[0].evBasis, "program_max");
  assert.equal(jobExpectedValues([repoLead])[0].ev, 0);
  assert.equal(claimExpectedValue({
    id: "repo-claim",
    status: "submitted",
    sourceJobId: repoLead.id,
    payLine: "Private draft for review",
    amount: null,
    reviewBrief: repoLead.workBrief,
    grade: { score: 80 },
  }, { jobs: [repoLead] }).evBasis, "program_max");

  for (const kind of ["bug_bounty", "contest"]) {
    const job = { ...tenstorrent, id: "lead-" + kind, kind, payLine: "$3,000 USD" };
    assert.equal(jobExpectedValues([job])[0].evBasis, "program_max", kind);
    assert.equal(jobExpectedValues([job])[0].ev, 0, kind);
    assert.equal(claimExpectedValue({
      id: "claim-" + kind,
      status: "submitted",
      sourceJobId: job.id,
      payLine: "Private draft for review",
      amount: null,
      reviewBrief: job.workBrief,
      grade: { score: 80 },
    }, { jobs: [job] }).evBasis, "program_max", kind);
  }
});

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

function storedLead(overrides = {}) {
  const issue = overrides.programUrl || "https://github.com/tenstorrent/tt-metal/issues/69167";
  return {
    id: "lead-admin-kind",
    keys: ["url:" + issue],
    kind: "code_bounty",
    title: "Fixed GitHub issue bounty",
    open: true,
    openToAll: true,
    payerName: "Tenstorrent",
    payLine: "$3,000 USD",
    amount: "3000",
    currency: "USD",
    amounts: [{ amount: "3000", currency: "USD", tier: "" }],
    workBrief: "Code bounty. Clone the repository locally. Program: " + issue + ".",
    validUntil: Date.UTC(2100, 0, 1),
    repo: "https://github.com/tenstorrent/tt-metal",
    programUrl: issue,
    sourceUrl: issue,
    sourcePostUrl: "",
    task: "Fixed GitHub issue bounty",
    scope: "",
    platform: "github",
    payerScore: 1,
    createdAt: Date.parse("2026-12-22T00:00:00.000Z"),
    testMode: "local",
    ...overrides,
  };
}

test("GET /guild/admin JSON forwards lead kind so fixed code_bounty claims price as posted rewards", async () => {
  const token = "review-secret";
  const book = new GuildBook();
  const kv = memoryKv();
  const env = {
    GUILD: kv,
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: token,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    GUILD_FETCH: async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } }),
  };
  const now = Date.now();
  book.state.members.push({
    id: "m-admin-kind",
    status: "active",
    email: "kind@example.com",
    handle: "kindworker",
    workLimit: "continuous",
    allowResearch: false,
  });

  const posted = storedLead({
    id: "lead-tenstorrent-69167",
    title: "Tenstorrent tt-metal #69167: fix ttnn.linear",
    programUrl: "https://github.com/tenstorrent/tt-metal/issues/69167",
    sourceUrl: "https://github.com/tenstorrent/tt-metal/issues/69167",
  });
  const openPosted = storedLead({
    id: "lead-dozer-250",
    title: "Dozer $250 issue bounty",
    payLine: "$250 USD",
    amount: "250",
    amounts: [{ amount: "250", currency: "USD", tier: "" }],
    payerName: "Dozer",
    programUrl: "https://github.com/getdozer/dozer/issues/8",
    sourceUrl: "https://github.com/getdozer/dozer/issues/8",
    repo: "https://github.com/getdozer/dozer",
    workBrief: "Program: https://github.com/getdozer/dozer/issues/8.",
  });
  const ubiquity = storedLead({
    id: "lead-ubiquity-242",
    title: "Ubiquity DevPool $37.50",
    payLine: "$37.50 USD",
    amount: "37.50",
    amounts: [{ amount: "37.50", currency: "USD", tier: "" }],
    payerName: "Ubiquity",
    programUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/242",
    sourceUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/242",
    repo: "https://github.com/ubiquity/ubiquity-dollar",
    workBrief: "Program: https://github.com/ubiquity/ubiquity-dollar/issues/242.",
  });
  const capped = storedLead({
    id: "lead-code-cap",
    title: "Capped code bounty",
    payerName: "CappedCo",
    payLine: "up to $500 USD",
    amount: "500",
    amounts: [{ amount: "500", currency: "USD", tier: "" }],
    programUrl: "https://github.com/example/capped/issues/1",
    sourceUrl: "https://github.com/example/capped/issues/1",
    repo: "https://github.com/example/capped",
    workBrief: "Program: https://github.com/example/capped/issues/1.",
  });
  const ranged = storedLead({
    id: "lead-code-range",
    title: "Range code bounty",
    payerName: "RangeCo",
    payLine: "$100-$500 USD",
    amount: "100",
    amounts: [{ amount: "100", currency: "USD", tier: "" }],
    programUrl: "https://github.com/example/range/issues/2",
    sourceUrl: "https://github.com/example/range/issues/2",
    repo: "https://github.com/example/range",
    workBrief: "Program: https://github.com/example/range/issues/2.",
  });
  const rangedClaimed = storedLead({
    id: "lead-code-range-claimed",
    title: "Range code bounty claimed",
    payerName: "RangeCo",
    payLine: "$100-$500 USD",
    amount: "100",
    amounts: [{ amount: "100", currency: "USD", tier: "" }],
    programUrl: "https://github.com/example/range/issues/12",
    sourceUrl: "https://github.com/example/range/issues/12",
    repo: "https://github.com/example/range",
    workBrief: "Program: https://github.com/example/range/issues/12.",
  });
  const multi = storedLead({
    id: "lead-code-multi",
    title: "Multi-tier code bounty",
    payerName: "MultiCo",
    payLine: "$100 USD",
    amount: "100",
    amounts: [
      { amount: "100", currency: "USD", tier: "low" },
      { amount: "500", currency: "USD", tier: "high" },
    ],
    reward: "Low $100 USD. High $500 USD.",
    programUrl: "https://github.com/example/multi/issues/3",
    sourceUrl: "https://github.com/example/multi/issues/3",
    repo: "https://github.com/example/multi",
    workBrief: "Program: https://github.com/example/multi/issues/3.",
  });
  const multiClaimed = storedLead({
    id: "lead-code-multi-claimed",
    title: "Multi-tier code bounty claimed",
    payerName: "MultiCo",
    payLine: "$100 USD",
    amount: "100",
    amounts: [
      { amount: "100", currency: "USD", tier: "low" },
      { amount: "500", currency: "USD", tier: "high" },
    ],
    reward: "Low $100 USD. High $500 USD.",
    programUrl: "https://github.com/example/multi/issues/13",
    sourceUrl: "https://github.com/example/multi/issues/13",
    repo: "https://github.com/example/multi",
    workBrief: "Program: https://github.com/example/multi/issues/13.",
  });
  const bug = storedLead({
    id: "lead-bug-fixed",
    kind: "bug_bounty",
    title: "Fixed-looking bug bounty",
    payerName: "BugCo",
    payLine: "$3,000 USD",
    amount: "3000",
    programUrl: "https://github.com/example/bugs/issues/4",
    sourceUrl: "https://github.com/example/bugs/issues/4",
    repo: "https://github.com/example/bugs",
    workBrief: "Program: https://github.com/example/bugs/issues/4.",
  });

  await writeLeadJobs(kv, [posted, openPosted, ubiquity, capped, ranged, rangedClaimed, multi, multiClaimed, bug]);
  await kv.put("guild:imported", "1");
  for (const job of await guildJobs(env)) {
    if (!String(job.id || "").startsWith("lead-")) book.state.closedJobs[job.id] = { reason: "deadline", at: 1 };
  }

  book.state.claims.push({
    id: "claim-tenstorrent-draft",
    memberId: "m-admin-kind",
    status: "submitted",
    title: "Proposal draft: Tenstorrent tt-metal #69167: fix ttnn.linear",
    jobId: "draft-" + posted.id,
    sourceJobId: posted.id,
    payLine: "Private draft for review",
    amount: null,
    currency: "",
    payer: "Tenstorrent",
    reviewBrief: posted.workBrief,
    grade: { score: 80 },
    submittedAt: now - 1000,
  }, {
    id: "1e579bf5",
    memberId: "m-admin-kind",
    status: "accepted",
    title: "Proposal draft: Ubiquity DevPool $37.50",
    jobId: "draft-" + ubiquity.id,
    sourceJobId: ubiquity.id,
    payLine: "Private draft for review",
    amount: null,
    currency: "",
    payer: "Ubiquity",
    reviewBrief: ubiquity.workBrief,
    grade: { score: 80 },
    submittedAt: now - 2000,
    reviewedAt: now - 1000,
  }, {
    id: "claim-code-cap",
    memberId: "m-admin-kind",
    status: "submitted",
    title: "Proposal draft: Capped code bounty",
    jobId: "draft-" + capped.id,
    sourceJobId: capped.id,
    payLine: "Private draft for review",
    amount: null,
    payer: "CappedCo",
    reviewBrief: capped.workBrief,
    grade: { score: 80 },
    submittedAt: now - 1500,
  }, {
    id: "claim-bug-fixed",
    memberId: "m-admin-kind",
    status: "submitted",
    title: "Proposal draft: Fixed-looking bug bounty",
    jobId: "draft-" + bug.id,
    sourceJobId: bug.id,
    payLine: "Private draft for review",
    amount: null,
    payer: "BugCo",
    reviewBrief: bug.workBrief,
    grade: { score: 80 },
    submittedAt: now - 1600,
  }, {
    id: "claim-code-range",
    memberId: "m-admin-kind",
    status: "submitted",
    title: "Proposal draft: Range code bounty",
    jobId: "draft-" + rangedClaimed.id,
    sourceJobId: rangedClaimed.id,
    payLine: "Private draft for review",
    amount: null,
    payer: "RangeCo",
    reviewBrief: rangedClaimed.workBrief,
    grade: { score: 80 },
    submittedAt: now - 1700,
  }, {
    id: "claim-code-multi",
    memberId: "m-admin-kind",
    status: "submitted",
    title: "Proposal draft: Multi-tier code bounty",
    jobId: "draft-" + multiClaimed.id,
    sourceJobId: multiClaimed.id,
    payLine: "Private draft for review",
    amount: null,
    payer: "MultiCo",
    reviewBrief: multiClaimed.workBrief,
    grade: { score: 80 },
    submittedAt: now - 1800,
  });

  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { authorization: "Bearer " + token },
  }), env);
  assert.equal(admin.status, 200);
  const body = await admin.json();

  const draft = body.claims.find((row) => row.id === "claim-tenstorrent-draft");
  assert.equal(draft.evBasis, "priced");
  assert.equal(draft.maxReward, undefined);
  // $3,000 posted, grade 80, payer score 1 (factor 0.25), submitted: 3000 * 0.8 * 0.25 * 0.5.
  assert.equal(draft.ev, 300);

  const accepted = body.claims.find((row) => row.id === "1e579bf5");
  assert.equal(accepted.evBasis, "priced");
  assert.equal(accepted.maxReward, undefined);
  // $37.50 posted, grade 80, payer score 1 (factor 0.25), accepted: 37.50 * 0.8 * 0.25 * 0.8.
  assert.equal(accepted.ev, 6);

  assert.equal(body.claims.find((row) => row.id === "claim-code-cap").evBasis, "program_max");
  assert.equal(body.claims.find((row) => row.id === "claim-code-range").evBasis, "program_max");
  assert.equal(body.claims.find((row) => row.id === "claim-code-multi").evBasis, "reward_floor");
  assert.equal(body.claims.find((row) => row.id === "claim-bug-fixed").evBasis, "program_max");
  assert.equal(body.overview.evBasis.priced, 2);
  assert.equal(body.overview.evBasis.program_max, 3);
  assert.equal(body.overview.evBasis.reward_floor, 1);

  const ranked = body.overview.nextJobOrder.find((row) => row.id === openPosted.id);
  assert.ok(ranked, "fixed code_bounty lead should rank in nextJobOrder");
  // $250 posted times unknown-competition p_win 0.5.
  assert.equal(ranked.ev, 125);
  const postedIndex = body.overview.nextJobOrder.findIndex((row) => row.id === openPosted.id);
  for (const id of [ranged.id, multi.id]) {
    const row = body.overview.nextJobOrder.find((item) => item.id === id);
    assert.ok(row, id + " should remain eligible");
    assert.ok(row.ev < ranked.ev, id);
    assert.ok(postedIndex < body.overview.nextJobOrder.findIndex((item) => item.id === id), id);
  }

  const queued = body.overview.delivery.ownerQueue.find((row) => row.id === "1e579bf5");
  assert.ok(queued, "accepted fixed code_bounty claim should appear in ownerQueue");
  assert.equal(queued.ev, 6);
  assert.equal(queued.maxReward, null);

  const catalog = await guildJobs(env);
  assert.equal(catalog.find((job) => job.id === posted.id).kind, "code_bounty");
  assert.equal(catalog.find((job) => job.id === bug.id).kind, "bug_bounty");
});

test("open-ended discovery weight scales with reward floor severity tier", () => {
  assert.equal(OPEN_ENDED_DISCOVERY_WEIGHT, 0.05);
  assert.deepEqual({ ...OPEN_ENDED_DISCOVERY_BY_TIER }, {
    informational: 0.05,
    low: 0.05,
    medium: 0.025,
    high: 0.01,
    critical: 0.005,
  });

  const floorJob = (id, source, extra = {}) => ({
    id,
    kind: "bug_bounty",
    title: id,
    workBrief: "yes",
    payLine: "up to $100,000",
    amount: "100000",
    currency: "USD",
    rewardFloor: { amount: "1000", currency: "USD", source },
    repo: "https://github.com/example/" + id,
    ...extra,
  });

  const informational = floorJob("lead-floor-informational", "Informational | 1,000 USD");
  const low = floorJob("lead-floor-low", "Low | 1,000 USD");
  const medium = floorJob("lead-floor-medium", "Medium | 1,000 USD");
  const high = floorJob("lead-floor-high", "High | 1,000 USD");
  const critical = floorJob("lead-floor-critical", "Critical Flat: $1,000");
  const offers = Object.fromEntries(jobExpectedValues([
    informational, low, medium, high, critical,
  ]).map((row) => [row.id, row]));

  for (const [job, tier] of [
    [informational, "informational"],
    [low, "low"],
    [medium, "medium"],
    [high, "high"],
    [critical, "critical"],
  ]) {
    assert.equal(offers[job.id].evBasis, "reward_floor", tier);
    assert.equal(offers[job.id].p_win, 0.5 * OPEN_ENDED_DISCOVERY_BY_TIER[tier], tier);
    assert.equal(offers[job.id].ev, 1000 * 0.5 * OPEN_ENDED_DISCOVERY_BY_TIER[tier], tier);
    assert.equal(openEndedDiscoveryWeight(offers[job.id].rewardFloor), OPEN_ENDED_DISCOVERY_BY_TIER[tier], tier);
  }
  assert.ok(offers[low.id].ev > offers[medium.id].ev);
  assert.ok(offers[medium.id].ev > offers[high.id].ev);
  assert.ok(offers[high.id].ev > offers[critical.id].ev);

  const rankedTiers = orderJobsByExpectedValue([critical, high, medium, low]);
  assert.deepEqual(rankedTiers.map((row) => row.job.id), [low.id, medium.id, high.id, critical.id]);

  const plyra = floorJob("lead-ca601f504aef5f52", "Critical Flat: $1,000");
  const inverse = floorJob("lead-b0b222ebc10813f8", "Low | 1,000 USD");
  const codeBounty = {
    id: "lead-code-bounty-300",
    kind: "code_bounty",
    title: "Fixed $300 issue bounty",
    payLine: "$300 USD",
    amount: "300",
    currency: "USD",
    programUrl: "https://github.com/example/bounty/issues/9",
    sourceUrl: "https://github.com/example/bounty/issues/9",
    workBrief: "Program: https://github.com/example/bounty/issues/9.",
    repo: "https://github.com/example/bounty",
    competingProposals: 26,
  };
  const missedCritical = jobExpectedValues([plyra], {
    claims: [{ id: "plyra-miss", jobId: "draft-" + plyra.id, sourceJobId: plyra.id, status: "released" }],
  })[0];
  const lowOffer = jobExpectedValues([inverse])[0];
  const codeOffer = jobExpectedValues([codeBounty])[0];
  assert.equal(missedCritical.evBasis, "reward_floor");
  assert.ok(missedCritical.ev < lowOffer.ev);
  assert.ok(missedCritical.ev < codeOffer.ev);
  const rankedLive = orderJobsByExpectedValue([plyra, inverse, codeBounty], {
    claims: [{ id: "plyra-miss", jobId: "draft-" + plyra.id, sourceJobId: plyra.id, status: "released" }],
  });
  assert.equal(rankedLive[0].job.id, inverse.id);
  assert.ok(rankedLive.findIndex((row) => row.job.id === codeBounty.id) < rankedLive.findIndex((row) => row.job.id === plyra.id));
  assert.equal(rankedLive[rankedLive.length - 1].job.id, plyra.id);

  const unlabeled = floorJob("lead-floor-unlabeled", "Minimum bounty $1,000");
  const unlabeledOffer = jobExpectedValues([unlabeled])[0];
  assert.equal(openEndedDiscoveryWeight(unlabeledOffer.rewardFloor), OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(unlabeledOffer.p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(unlabeledOffer.ev, 25);
  assert.equal(openEndedDiscoveryWeight({ source: "Critical and Low $1,000" }), OPEN_ENDED_DISCOVERY_BY_TIER.low);
  assert.equal(openEndedDiscoveryWeight({ tier: "High", source: "Low | 1,000 USD" }), OPEN_ENDED_DISCOVERY_BY_TIER.high);

  const claim = annotateExpectedValues([{
    id: "critical-claim",
    status: "submitted",
    sourceJobId: critical.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [critical])[0];
  assert.equal(claim.evBasis, "reward_floor");
  // Claim EV stays on the stated floor. Discovery discount is offer ranking only.
  assert.equal(claim.ev, 100);
  assert.equal(claimExpectedValue({
    id: "critical-claim",
    status: "submitted",
    sourceJobId: critical.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }, { jobs: [critical] }).ev, 100);
});

test("unfloored open-ended bug bounty offers take the discovery weight in pre-claim ranking", () => {
  const fireblocks = {
    id: "lead-fireblocks-cap",
    kind: "bug_bounty",
    title: "Fireblocks bug bounty",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/fireblocks/information",
    repo: "https://github.com/fireblocks/example",
  };
  const mezzanine = {
    id: "lead-mezzanine-cap",
    kind: "bug_bounty",
    title: "Mezzanine bug bounty on Sherlock",
    payLine: "up to $250,000",
    amount: "250000",
    currency: "USD",
    programUrl: "https://audits.sherlock.xyz/contests/mezzanine",
    repo: "https://github.com/mezzanine-finance/smart-contracts",
  };
  const unpricedIssue = {
    id: "lead-unpriced-issue",
    kind: "code_bounty",
    title: "Unpriced single-issue code bounty",
    payLine: "bounty for this issue",
    amount: "",
    currency: "",
    programUrl: "https://github.com/example/repo/issues/4",
    sourceUrl: "https://github.com/example/repo/issues/4",
    workBrief: "Program: https://github.com/example/repo/issues/4.",
    repo: "https://github.com/example/repo",
    competingProposals: 2,
  };

  const fireblocksOffer = jobExpectedValues([fireblocks])[0];
  const mezzanineOffer = jobExpectedValues([mezzanine])[0];
  const issueOffer = jobExpectedValues([unpricedIssue])[0];
  assert.equal(fireblocksOffer.evBasis, "program_max");
  assert.equal(fireblocksOffer.ev, 0);
  assert.equal(fireblocksOffer.rewardFloor, null);
  assert.equal(fireblocksOffer.p_win, 0.025);
  assert.equal(mezzanineOffer.evBasis, "program_max");
  assert.equal(mezzanineOffer.ev, 0);
  assert.equal(mezzanineOffer.p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(issueOffer.evBasis, "unpriced");
  assert.equal(issueOffer.ev, 0);
  assert.equal(issueOffer.p_win, 0.3333);
  const ranked = orderJobsByExpectedValue([fireblocks, unpricedIssue, mezzanine]);
  assert.equal(ranked[0].job.id, unpricedIssue.id);
  assert.ok(ranked.findIndex((row) => row.job.id === unpricedIssue.id)
    < ranked.findIndex((row) => row.job.id === fireblocks.id));
  assert.ok(ranked.findIndex((row) => row.job.id === unpricedIssue.id)
    < ranked.findIndex((row) => row.job.id === mezzanine.id));

  const postedSibling = {
    id: "lead-acme-posted",
    kind: "bug_bounty",
    title: "Acme posted finding",
    payerName: "Acme",
    payLine: "$1,000 posted reward",
    amount: "1000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/acme/information",
  };
  const acmeCap = {
    id: "lead-acme-cap",
    kind: "bug_bounty",
    title: "Acme bug bounty",
    payerName: "Acme",
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
    programUrl: "https://immunefi.com/bug-bounty/acme/information",
    repo: "https://github.com/acme/example",
  };
  const medianOffer = jobExpectedValues([acmeCap], { jobs: [postedSibling, acmeCap] })[0];
  assert.equal(medianOffer.evBasis, "program_max");
  assert.equal(medianOffer.rewardFloor, null);
  assert.equal(medianOffer.p_win, 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);
  assert.equal(medianOffer.ev, 1000 * 0.5 * OPEN_ENDED_DISCOVERY_WEIGHT);

  const priced = {
    id: "gh-expensify-priced",
    title: "[$250] Sort expenses",
    payLine: "$250 posted reward",
    amount: "250",
    currency: "USD",
    repo: "https://github.com/Expensify/App",
  };
  const pricedCode = {
    id: "lead-priced-code",
    kind: "code_bounty",
    title: "Fixed $300 issue bounty",
    payLine: "$300 USD",
    amount: "300",
    currency: "USD",
    programUrl: "https://github.com/example/bounty/issues/9",
    sourceUrl: "https://github.com/example/bounty/issues/9",
    workBrief: "Program: https://github.com/example/bounty/issues/9.",
    repo: "https://github.com/example/bounty",
  };
  const cappedCode = {
    id: "lead-capped-code",
    kind: "code_bounty",
    title: "Capped single-issue code bounty",
    payLine: "up to $500",
    amount: "500",
    currency: "USD",
    programUrl: "https://github.com/example/bounty/issues/11",
    sourceUrl: "https://github.com/example/bounty/issues/11",
    workBrief: "Program: https://github.com/example/bounty/issues/11.",
    repo: "https://github.com/example/bounty",
  };
  const commissioned = {
    id: "commission-open-cap",
    kind: "bug_bounty",
    title: "Owner commission",
    commissioned: true,
    payLine: "up to $150,000",
    amount: "150000",
    currency: "USD",
  };
  const proximity = {
    id: "prox-upper-family-search-keep",
    title: "Proximity Prize search",
    research: true,
    researchKind: "proximity",
    proximityKind: "upper-family-search",
    proximityEvUsd: 300,
  };
  const kept = Object.fromEntries(jobExpectedValues([
    priced, pricedCode, unpricedIssue, cappedCode, commissioned, proximity,
  ]).map((row) => [row.id, row]));
  assert.equal(kept[priced.id].evBasis, "priced");
  assert.equal(kept[priced.id].p_win, 0.5);
  assert.equal(kept[pricedCode.id].evBasis, "priced");
  assert.equal(kept[pricedCode.id].p_win, 0.5);
  assert.equal(kept[unpricedIssue.id].p_win, 0.3333);
  assert.equal(kept[cappedCode.id].evBasis, "program_max");
  assert.equal(kept[cappedCode.id].p_win, 0.5);
  assert.equal(kept[commissioned.id].p_win, 0.5);
  assert.equal(kept[proximity.id].p_win, 1);

  const claim = annotateExpectedValues([{
    id: "fireblocks-claim",
    status: "submitted",
    sourceJobId: fireblocks.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [fireblocks])[0];
  assert.equal(claim.evBasis, "program_max");
  assert.equal(claim.ev, 0);
  assert.equal(claim.maxReward, 150000);
  const medianClaim = annotateExpectedValues([{
    id: "acme-claim",
    status: "submitted",
    sourceJobId: acmeCap.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }], [postedSibling, acmeCap])[0];
  assert.equal(medianClaim.evBasis, "program_max");
  // $1,000 program median, grade 80, payer score 1, submitted: 1000 * 0.8 * 0.25 * 0.5.
  assert.equal(medianClaim.ev, 100);
  assert.equal(claimExpectedValue({
    id: "fireblocks-claim",
    status: "submitted",
    sourceJobId: fireblocks.id,
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    payerScore: 1,
  }, { jobs: [fireblocks] }).ev, 0);
});
