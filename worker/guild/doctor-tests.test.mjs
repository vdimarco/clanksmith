import assert from "node:assert/strict";
import test from "node:test";
import { doctorTests } from "./doctor-tests.mjs";

const repo = "https://github.com/example/project";
const draftSource = { kind: "issue", repo, ref: "main", issueUrl: repo + "/issues/123" };
const commit = "a".repeat(40);
const at = Date.UTC(2026, 11, 30, 14);
const proposal = "Private proposal. This content must not appear in the job summary.";
const marker = "\n\nGuild Doctor checked out commit " + commit + " and supplied source excerpts. ";
const observed = "Isolated test observation: ";
const node = "node --test on an offline source snapshot (src/private/name.test.js, more.test.js) ";
const end = ". These counts alone do not establish reproduction.";
const partial = {coverage:"partial", summary:"The selected tests passed. Their totals alone cannot establish whether the reported behavior occurred."};
const success = node + "exited 0. Runner reported 2 tests, 2 passed, 0 failed" + end;
const focused = "Worker-authored offline fixture. Ran node --test --test-concurrency=1 --test-reporter=tap 123.test.cjs. Both checks passed. Private observations stay in the draft.";

function sample(status = observed + success) {
  return { automatic: true, status: "rejected", draftSource, submittedAt: at, workResult: proposal + marker + status };
}
const parse = text => doctorTests(sample(observed + text));

test("only a fixed set of worker-reported test fields leaves a submitted draft", () => {
  for (const status of ["submitted", "rejected", "accepted", "verified"]) {
    const claim = { ...sample(), status, privateNote: "private", hasPrivateResult: true };
    assert.deepEqual(doctorTests(Object.freeze(claim)), { runner: "node", status: "passed", total: 2, passed: 2, failed: 0, ...partial, commit, at });
  }
  const stats = parse(focused);
  assert.deepEqual(stats, { runner: "node", status: "passed", total: 2, passed: 2, failed: 0,
    coverage: "partial", summary: "These focused checks did not verify the reported behavior in the application.", commit, at });
  assert.doesNotMatch(JSON.stringify(stats), /private|123|fixture|\.cjs|github/i);
  assert.equal(parse(focused.replace("123", "456")), undefined);
  assert.equal(parse(focused.replace("Both checks passed.", "OK")), undefined);
});

test("timeouts, missing results and partially skipped runs do not count as passes", () => {
  assert.deepEqual(doctorTests(sample("It did not run the project’s tests.")), { status: "skipped", commit, at });
  assert.deepEqual(doctorTests(sample("No isolated test result could be verified.")), { status: "unavailable", commit, at });
  assert.deepEqual(parse(node + "timed out. No result verified."), { runner: "node", status: "timeout", commit, at });
  assert.deepEqual(parse(node + "exited 2. No reliable test totals. This does not verify reproduction."),
    { runner: "node", status: "unverified", commit, at });
  assert.equal(parse(success.replace("2 passed", "1 passed")).status, "unverified");
  assert.equal(parse(success.replace("exited 0", "exited 1")).status, "failed");
});

test("separate runner failures from the Guild's draft decision", () => {
  const fail = "exited 1. Runner reported 1 test, 0 passed, 1 failed (possible setup failure)" + end;
  const failure = parse(node + fail);
  assert.equal(failure.status, "failed");
  assert.equal(failure.failed, 1);
  assert.match(failure.summary, /setup/);
  const wrap = "Worker-authored fixture. node --test on an offline source snapshot (123.test.cjs) " + fail + " No reproduction confirmed.";
  assert.deepEqual(parse(wrap), failure);
  assert.equal(parse(wrap.replace("123", "987")), undefined);
  const python = "Python unittest on an offline source snapshot (test_x.py) ";
  assert.deepEqual(parse(python + "exited 1. Runner reported 3 tests, 1 passed, 1 failed, 1 errors" + end),
    { runner: "python", status: "failed", total: 3, passed: 1, failed: 1, errors: 1, commit, at });
  const jest = "Jest on an offline source snapshot (foo.test.ts) ";
  assert.deepEqual(parse(jest + "exited 0. Runner reported 1 test, 1 passed, 0 failed, 0 errors" + end),
    { runner: "jest", status: "passed", total: 1, passed: 1, failed: 0, errors: 0, ...partial, commit, at });
  const errors = "exited 1. Jest reported 3 suite loading or runtime errors. No reproduction established.";
  assert.deepEqual(parse(jest + errors), { runner: "jest", status: "failed", errors: 3, commit, at,
    summary: "Jest reported a loading or runtime error." });
  assert.equal(parse(python + errors), undefined);
});

test("ignore private, manual, in-progress and non-issue claims", () => {
  for (const changes of [
    { status: "open" }, { status: "failed" }, { workResult: undefined }, { automatic: false },
    { private: true }, { hidden: true }, { ownerOnly: true }, { reviewStatus: { ownerOnly: true } },
    { nexusReview: { state: "restricted" } }, { nexusReview: { state: "private" } }, { practice: true },
    { experiment: {} }, { research: true }, { researchKind: "proof" }, { prizeProject: "private" }, { fairGame: true },
    { commissioned: true }, { railwayWorker: true }, { marketDraft: true }, { jobId: "draft-market-sample" },
    { sourceJobId: "internal-fairgame-backup-coordination-v1" }, { draftSource: null },
    { draftSource: { ...draftSource, issueUrl: "https://other.example.test/issues/123" } },
    { draftSource: { ...draftSource, kind: "contest" } }, { draftSource: { ...draftSource, ref: "b".repeat(40) } },
  ]) assert.equal(doctorTests({ ...sample(), ...changes }), undefined);
});

test("reject malformed, overlong and contradictory receipts without copying text", () => {
  const { workResult } = sample();
  for (const value of [null, {}, workResult.slice(proposal.length), workResult + "\nextra",
    workResult + "\n", workResult + " private", workResult.replace(commit, "private"),
    workResult.replace(observed, ""), "x".repeat(6000) + workResult, workResult.replace(marker, marker.trimStart())]) {
    assert.equal(doctorTests({ ...sample(), workResult: value }), undefined);
  }
  for (const text of [focused + "x".repeat(600), focused + "\u0000", success.replace("src/", "../"),
    success.replace("src/", "x".repeat(241)), success.replace("node --test", "other"),
    success.replace("0 failed", "1 failed"), success.replace("2 passed", "3 passed"),
    success.replace("2 tests", "1000000 tests"), success.replace("2 tests", "1 tests"),
    success.replace("exited 0", "exited 124"), success.replace("exited 0", "exited 200"),
    success.replace("2 tests", "2 test"), success.replace("2 passed", "02 passed"),
    success.replace("0 failed", "0 failed, 0 errors"), success.replace("node --test", "Jest")]) {
    assert.equal(parse(text), undefined);
  }
});

test("issue-specific gaps apply only to the intended repository and fixture", () => {
  const base = "https://github.com/Expensify/App";
  for (const [id, gap] of [["110837",/CSV/], ["110918",/React/], ["111264",/iPhone/], ["110350",/browser/]]) {
    const claim = sample(observed + focused.replace("123",id));
    const report = (repo,ref="main") => doctorTests({...claim, draftSource:{kind:"issue", repo, issueUrl:repo+"/issues/"+id,ref}});
    assert.match(report(base).summary,gap);
    assert.equal(report(base).coverage,"partial");
    assert.equal(report(base).passed,2);
    assert.doesNotMatch(report(base).summary,/Private observations/);
    assert.doesNotMatch(report(repo).summary,gap);
    assert.doesNotMatch(report(base,"other").summary,gap);
  }
});
