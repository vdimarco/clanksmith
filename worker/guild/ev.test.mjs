import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { claimExpectedValue } from "./ev.mjs";
import { renderAdmin } from "./pages.mjs";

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
  assert.equal(fromJob.ev, 100);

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
  assert.equal(row("priced-score").ev, 400);
  assert.equal(row("priced-score").evBasis, "priced");
  assert.equal(row("priced-high").ev, 200);
  assert.equal(row("job-priced").ev, 100);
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
    totalEv: 745,
    top: [
      { id: "priced-score", ev: 400, grade: 100 },
      { id: "priced-high", ev: 200, grade: 80 },
      { id: "job-priced", ev: 100, grade: 80 },
      { id: "median-claim", ev: 25, grade: 50 },
      { id: "tie-high-grade", ev: 10, grade: 80 },
    ],
  });

  const html = renderAdmin({ state: view, notice: "" });
  const queue = html.slice(html.indexOf('id="queue"'));
  const titles = ["Payer score bounty", "Plain bounty", "Job bounty", "Median bounty", "Tied high grade", "Tied low grade", "Unpriced bounty"];
  let at = 0;
  for (const title of titles) {
    const next = queue.indexOf(title, at);
    assert.ok(next > at, title);
    at = next;
  }
  assert.match(queue, /Expected value 400 USD/);
  assert.match(html, /Review queue expected value 745 USD/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
});
