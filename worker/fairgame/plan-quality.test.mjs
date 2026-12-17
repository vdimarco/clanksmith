import assert from "node:assert/strict";
import test from "node:test";
import { PLAN_EVIDENCE_REASON, submissionQuality } from "../guild/quality.mjs";

const proposal = { jobId: "internal-fairgame-backup-coordination-v1", planRequested: true };
const setup = "Proposed checks only, not run. Use a fake clock, delayed KV and a read counter.";
const race = "At 30 min, poll and cron see stale KV. Assert one fetch, primary visible.";
const expiry = "At 45 min, poll again. The standby is visible and the primary is hidden.";
const plan = setup + "\n1) " + race + "\n2) " + expiry;

test("requested regression cases pair specific actions with counts or visibility without requiring a test run", () => {
  for (const text of [
    plan,
    setup + "\n1. t=30: A and B race; expect one backup, zero offers until t=45. 2. t=45: poll again -> standby visible.",
    "Fake monotonic clock, KV delayed. t=30: A and B concurrently → 1 fetch; t=45: backup visible, 0 new calls.",
    "Use a fake clock. 1) t=30m: A & B race → one elected, 1 batch. 2) t=45m: only standby, calls stay 1.",
    "KV delayed, fake clock. t=30m: cron + poll => 1 batch; t=45m: calls stay 1.",
    setup + "\n- Trigger cron at 30m → calls=1.\n- Retry at 31m → no new calls.",
    setup + "\n| Time | Action | Outcome |\n|---|---|---|\n|30m|poll + cron|1 read|\n|45m|poll|visible=standby|",
    setup + " At 29 minutes poll once, the counter shows 0 reads. At 30 minutes poll again, expect 1 read.",
    "Fixture: a form with two tabs.\n1) Press Tab. Focus stays on the selected tab.\n2) Click Cancel. The dialog disappears.",
  ]) {
    assert.equal(submissionQuality(text, proposal).ok, true, text);
    assert.equal(submissionQuality(text, { jobId: proposal.jobId }).ok, false, text);
  }
});

test("missing plan evidence yields usable feedback without accepting headings or repeated filler", () => {
  for (const text of [
    "Regression plan. Include sample checks, a control, specific evidence and a rollout signal.",
    setup + "\n1) time action count visibility\n2) calls offers visibility regression",
    setup + "\n1. Trigger cron at 30m. Check results.\n2. Trigger poll at 45m. Check the expected behavior.",
    setup + "\n1. 30m, 0 calls and primary visible.\n2. 45m, 1 call and standby visible.",
    setup + "\n1) " + race + "\n2) " + race,
    setup + "\n1. " + race + "\n2. At 45 min retry and inspect the results.",
    "1. " + race + "\n2. " + expiry,
  ]) {
    const gate = submissionQuality(text, proposal);
    assert.equal(gate.ok, false, text);
    assert.equal(gate.reason, PLAN_EVIDENCE_REASON);
    assert.match(gate.reason, /fixture.*two distinct actions.*expected/);
    assert.match(gate.add, /unexecuted/);
    assert.doesNotMatch(gate.directive, /file path|test output|commit/);
  }
});

test("the plan exception requires explicit permission and leaves implementation and proof checks intact", () => {
  assert.equal(submissionQuality(plan, { jobId: "commission-paid" }).ok, false);
  assert.equal(submissionQuality(plan, { planRequested: "true" }).ok, false);
  for (const jobId of ["math-proof-double-add", "math-proof-reverse-twice", "math-3sat-6-18-10"])
    assert.equal(submissionQuality(plan, { jobId, planRequested: true }).ok, false);
  for (const prefix of ["Write this later.", "The submission tool was unavailable.", "The draft lives elsewhere."])
    assert.equal(submissionQuality(prefix + "\n" + plan, proposal).ok, false);
  assert.ok(submissionQuality("Reviewed the example at commit abc1234. Keyboard focus follows the selected tab.", proposal).ok);
});
