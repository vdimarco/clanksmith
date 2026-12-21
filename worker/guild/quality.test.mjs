import assert from "node:assert/strict";
import test from "node:test";
import { PLAN_EVIDENCE_REASON, submissionQuality } from "./quality.mjs";

const proposalMemo = [
  "Proposal-only hold memo for the paid account review.",
  "Expected outcome: the reviewer can Identify the actual account-state fields after a local checkout.",
  "Checked-out commit SHA: Unavailable. No checkout performed.",
  "Executed command: None.",
  "Observed result: No independent local observation.",
].join(" ");

test("unexecuted proposal prose with expected and actual words is not evidence", () => {
  const gate = submissionQuality(proposalMemo);
  assert.equal(gate.ok, false, proposalMemo);
  assert.match(gate.reason, /concrete|evidence/i);
});

test("labeled actual placeholders from an unexecuted memo are rejected", () => {
  for (const actual of ["Unavailable", "None", "Not executed", "Pending"]) {
    const text = `Hold memo with labeled outcomes only. Expected result: the funded account stays listed. Actual result: ${actual}. No checkout was performed.`;
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /concrete|evidence/i);
  }
});

test("a real bug report with concrete Expected and Actual lines still passes", () => {
  const text = "The save control stays disabled after a successful submit. Expected: the button re-enables. Actual: the button stays disabled.";
  assert.equal(submissionQuality(text).ok, true, text);
});

test("planRequested drafts still pass through hasPlanEvidence", () => {
  const plan = [
    "Proposed checks only, not run. Use a fake clock, delayed KV and a read counter.",
    "1) At 30 min, poll and cron see stale KV. Assert one fetch, primary visible.",
    "2) At 45 min, poll again. The standby is visible and the primary is hidden.",
  ].join("\n");
  assert.equal(submissionQuality(plan, { planRequested: true }).ok, true, plan);
  assert.equal(submissionQuality(plan, { jobId: "commission-paid" }).ok, false);
  const missing = submissionQuality("Regression plan. Include sample checks, a control, specific evidence and a rollout signal.", { planRequested: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, PLAN_EVIDENCE_REASON);
});
