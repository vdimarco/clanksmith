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

test("hold memo with only an https URL filename is not a work path", () => {
  for (const text of [
    "Hold memo for the paid program review. Program page: https://example.com/security.html. No local checkout was inspected.",
    "Hold memo for the paid repository review. Source: https://github.com/org/repo/blob/main/README.md. No local file was opened.",
    "Hold memo for the paid site review. Landing page: https://example.com/index.html. No local checkout was inspected.",
    "Hold memo for the paid program review. Policy: http://example.com/docs/security.json. No local file was opened.",
  ]) {
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /concrete|evidence/i);
  }
});

test("hold memo with negated or unexecuted repro is not evidence", () => {
  for (const text of [
    "Hold memo for the paid bounty review. No repro performed. The candidate remains unverified.",
    "Hold memo for the paid bounty review. No repro was performed, so the claim stays on hold.",
    "Hold memo for the paid bounty review. Reproduction steps not executed. Awaiting a local run.",
    "Hold memo for the paid bounty review. Reproduction steps were not executed on this machine.",
    "Hold memo for the paid bounty review. Could not repro locally, so no finding is ready.",
    "Hold memo for the paid bounty review. Wrote the note without running reproduction steps.",
  ]) {
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /concrete|evidence/i);
  }
});

test("hold memo with negated or unexecuted test runner is not evidence", () => {
  for (const text of [
    "Hold memo for the paid bounty review. Did not run npm test. The draft stays unverified.",
    "Hold memo for the paid bounty review. Unable to run pytest in this environment.",
    "Hold memo for the paid bounty review. Cargo test not executed on the local checkout.",
    "Hold memo for the paid bounty review. Cannot run vitest locally for this assignment.",
    "Hold memo for the paid bounty review. Jest was skipped, so no suite output is attached.",
  ]) {
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /concrete|evidence/i);
  }
});

test("local paths, positive repro steps, and executed test runners still pass", () => {
  for (const text of [
    "Reviewed README.md beside the program page https://github.com/org/repo/blob/main/README.md.",
    "Reviewed src/app.ts after opening https://example.com/index.html for the live page.",
    "Checked ./worker/guild/quality.mjs next to https://example.com/security.html.",
    "The save button stays disabled after submit. Repro: click save, then reload the form.",
    "Reproduction steps: open the funded account, submit the form, and watch the button.",
    "I ran npm test on the local checkout. The suite finished with the handler still failing.",
    "pytest output from the local run shows the auth case still failing on reload.",
    "No issue found after reviewing worker/guild/quality.mjs at commit abc1234. I read the gate.",
  ]) {
    assert.equal(submissionQuality(text).ok, true, text);
  }
});

test("proposal-only repro, test-runner, and Actual mentions are not evidence", () => {
  for (const text of [
    "Hold memo for the paid bounty review. Proposed steps to reproduce: open the form and submit.",
    "Hold memo for the paid bounty review. Unexecuted reproduction steps: click save, then reload.",
    "Hold memo for the paid bounty review. Planned command: npm test. No checkout was performed.",
    "Hold memo for the paid bounty review. Suggested pytest (unexecuted) would confirm the failure.",
    "Hold memo for the paid bounty review. I would run npm test after implementing the patch.",
    "Hold memo for the paid bounty review. Plan to run cargo test once the repo is cloned.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: not yet observed.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: proposed.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: unexecuted.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: not observed.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: not yet run.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: not yet executed.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: not reproduced.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: pending execution.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: cannot observe.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: unable to observe.",
    "The save control stays disabled after submit. Expected: the button re-enables. Actual: would be disabled.",
  ]) {
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /concrete|evidence/i);
  }
});

test("executed repro steps, test commands, and observed Actual values still pass", () => {
  for (const text of [
    "The save button stays disabled after submit. Repro: click save, then reload the form.",
    "Reproduction steps: open the funded account, submit the form, and watch the button.",
    "I ran npm test on the local checkout. The suite finished with the handler still failing.",
    "pytest output from the local run shows the auth case still failing on reload.",
    "The save control stays disabled after a successful submit. Expected: the button re-enables. Actual: the button stays disabled.",
    "Reviewed worker/guild/quality.mjs at commit abc1234. function hasEvidence still accepts a real path.",
  ]) {
    assert.equal(submissionQuality(text).ok, true, text);
  }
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
