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

test("proposal-only and no-checkout write-ups stay held even with a path or repro heading", () => {
  for (const text of [
    "Proposal-only write-up for src/swap/router.sol. Repository not cloned or inspected. Reproduction steps: clone the repo and run the candidate check. No executed test results.",
    "The draft for contracts/Vault.sol is proposal-only. No checkout, test run, or commit SHA exists. Proposed checks: read the withdraw path.",
    "Scroll bug bounty notes for src/scroll.sol. PoC files not supplied. No command executed or recorded. No execution result. Verification steps are prospective only.",
    "Hold memo for the paid bounty review. See worker/guild/quality.mjs. Repo not cloned. No tests executed.",
    "Candidate defect in src/app.ts. Did not clone the repository. Reproduction steps: open the form and submit.",
    "Notes on contracts/Token.sol. Without cloning, I list proposed checks only. No observed result.",
    "Unable to clone the target. The likely file is src/auth.js. Reproduction steps are listed for later.",
    "Paid review of worker/guild/book.mjs. No commands executed. Verification steps are prospective only.",
  ]) {
    const gate = submissionQuality(text);
    assert.equal(gate.ok, false, text);
    assert.match(gate.reason, /not checked out|no command was executed/i);
    assert.match(gate.directive, /still held/);
    assert.match(gate.directive, /finish_guild_work/);
    assert.match(gate.directive, /next_guild_work/);
    assert.match(gate.add, /Check out the repository/);
    assert.match(gate.add, /commit SHA/);
    assert.equal(gate.directive.includes("\u2014") || gate.directive.includes("\u2013"), false);
  }
});

test("plan, practice, market, live scope, and executed reviews still pass", () => {
  const proposalWithPath = "Proposal-only write-up for src/swap/router.sol. Repository not cloned. Reproduction steps: clone the repo later.";
  const plan = [
    "Proposed checks only, not run. Use a fake clock, delayed KV and a read counter.",
    "1) At 30 min, poll and cron see stale KV. Assert one fetch, primary visible.",
    "2) At 45 min, poll again. The standby is visible and the primary is hidden.",
    "This plan is proposal-only. Repository not cloned.",
  ].join("\n");
  assert.equal(submissionQuality(plan, { planRequested: true }).ok, true, plan);
  assert.equal(submissionQuality(proposalWithPath, { planRequested: true }).ok, true, proposalWithPath);
  assert.equal(submissionQuality("Practice checklist. Connected the agent. No checkout is required.", { practice: true }).ok, true);
  const marketId = "market-" + "a".repeat(32);
  assert.equal(submissionQuality(proposalWithPath, { jobId: marketId, marketTask: "csv-to-json" }).ok, true, proposalWithPath);
  const live = "This target is live-only and has no public source. I did not test a production site. There is no repository to fork.";
  assert.equal(submissionQuality(live).scopeReview, true, live);
  assert.equal(submissionQuality("No issue found after reviewing src/foo.sol at commit abc1234. I read the withdraw path.").ok, true);
  assert.equal(submissionQuality("I ran npm test on the local checkout. The suite finished with 12 passed and the handler still failing.").ok, true);
  assert.equal(submissionQuality("Reviewed src/libs/ReportUtils.ts at commit abc1234. Repro: open the report preview. No tests were run on CI, but the crash still happens locally.").ok, true);
  assert.equal(submissionQuality("Checked out commit abc1234 and ran npm test. 4 passed. One optional fuzz check was skipped.").ok, true);
  assert.equal(submissionQuality("The save control stays disabled after submit. Expected: the button re-enables. Actual: the button stays disabled. One optional mobile check was skipped.").ok, true);
  const sat = JSON.stringify({
    protocol: "clanksmith-3sat-v1",
    formulaAndModelCountSha256: "a".repeat(64),
    note: "proposal-only padding so the receipt stays long enough to review",
  });
  assert.equal(submissionQuality(sat).ok, true, sat);
});
