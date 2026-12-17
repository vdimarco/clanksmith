import test from "node:test";
import assert from "node:assert/strict";
import { satTrial } from "../../lib/sat-trial.mjs";
import { exampleProofReceipt, proofTarget, sha256Hex, verifyProofReceipt } from "../../worker/guild/proof.mjs";
import { verifyMath } from "./review-math.mjs";

function claim(sourceJobId, receipt) {
  return { sourceJobId, jobId: "draft-" + sourceJobId, workResult: JSON.stringify(receipt) };
}

const batch = satTrial({ variables: 6, clauses: 18, seed: 1 });
const satId = "math-3sat-6-18-1";
const double = "math-proof-double-add";
const reverse = "math-proof-reverse-twice";

function proof(jobId, tactic) {
  const target = proofTarget(jobId);
  const solutionLean = target.challenge.replace("  sorry\n", "  " + tactic + "\n");
  return {
    protocol: "clanksmith-proof-v1", jobId, polarity: "proof",
    mathlib: "none", toolchain: "leanprover/lean4:v4.36.0",
    challengeSha256: target.challengeSha256, solutionSha256: sha256Hex(solutionLean), solutionLean,
    writeup: "Synthetic receipt for a local test of the locked source and proof hashes.",
  };
}

test("all 36 supported SAT batches agree with independent enumeration, including repetitions", () => {
  for (const variables of [6, 8, 10]) {
    for (const clauses of [3 * variables, Math.round(4.25 * variables), 5 * variables]) {
      for (let seed = 1; seed <= 4; seed++) {
        const receipt = satTrial({ variables, clauses, seed });
        const id = ["math-3sat", variables, clauses, seed].join("-") + "-r3";
        const result = verifyMath(claim(id, receipt));
        assert.equal(result.ok, true, id);
        assert.equal(result.kind, "sat");
        assert.equal(result.jobId, id);
        assert.equal(result.hasTrailingText, false);
        assert.ok(result.note.includes(receipt.formulaAndModelCountSha256));
        for (const key of Object.keys(receipt)) assert.equal(result[key], receipt[key]);
      }
    }
  }
});

test("pretty-printed and legacy SAT JSON are supported without certifying appended prose", () => {
  const { jobId, workResult } = claim(satId, batch);
  assert.equal(verifyMath({ jobId, workResult: JSON.stringify(batch, null, 2) }).ok, true);
  const legacy = workResult + "\n\nReproduction: Synthetic text for this test.\nSome more notes.";
  const result = verifyMath({ sourceJobId: satId, workResult: legacy });
  assert.equal(result.ok, true);
  assert.equal(result.hasTrailingText, true);
  assert.equal(result.writeupVerified, false);
  assert.doesNotMatch(result.note, /Synthetic/);
  for (const raw of [workResult + "\nunrelated", legacy + "\n" + workResult, workResult + "\n[]"])
    assert.deepEqual(verifyMath({ jobId, workResult: raw }), { ok: false });
});

test("unsupported SAT parameters, altered fields, extra fields and inconsistent assignments fail", () => {
  for (const id of ["math-3sat-12-36-1", "math-3sat-6-17-1", "math-3sat-6-18-0",
    "math-3sat-6-18-2", "math-3sat-6-18-5", satId + "-r0", satId + "x"])
    assert.deepEqual(verifyMath(claim(id, batch)), { ok: false });
  for (const field of [...Object.keys(batch), "extra"])
    assert.deepEqual(verifyMath(claim(satId, { ...batch, [field]: null })), { ok: false });
  for (const fields of [{ jobId: "other" }, { sourceJobId: "other" }, { proof: {} }])
    assert.deepEqual(verifyMath({ ...claim(satId, batch), ...fields }), { ok: false });
});

test("the exact two offline kernel checks bind source, toolchain, hashes and observed axioms", () => {
  for (const [id, tactic, axioms] of [[double, "omega", ["propext", "Quot.sound"]], [reverse, "simp", ["propext"]]]) {
    const receipt = proof(id, tactic);
    const data = claim(id, { ...receipt, axioms: [...axioms].reverse() });
    const stored = verifyProofReceipt(data.workResult, id).record;
    const result = verifyMath({ ...data, proof: stored });
    assert.equal(result.ok, true);
    assert.equal(result.kind, "proof");
    assert.equal(result.jobId, id);
    assert.equal(result.checkerToolchain, receipt.toolchain);
    assert.equal(result.leanCommit, "611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9");
    assert.equal(result.challengeSha256, receipt.challengeSha256);
    assert.equal(result.solutionSha256, receipt.solutionSha256);
    assert.equal(result.writeupVerified, false);
    assert.equal(result.declaredAxiomsMatch, true);
    assert.deepEqual(result.axioms, axioms);
    assert.match(result.note, /offline Lean 4\.36\.0/);
    assert.doesNotMatch(result.note, /Synthetic/);
    result.axioms.pop();
    const undeclared = verifyMath(claim(id, receipt));
    assert.deepEqual(undeclared.axioms, axioms);
    assert.equal(undeclared.declaredAxiomsMatch, null);
  }
});

test("a static pass, even with matching hashes, cannot substitute for a pinned source", () => {
  const example = JSON.parse(exampleProofReceipt(double));
  example.toolchain = proof(double, "omega").toolchain;
  for (const receipt of [example, proof(double, "omega "), proof(reverse, "simp\n-- extra"),
    proof("math-proof-append-nil", "simp")]) {
    const data = claim(receipt.jobId, receipt);
    assert.equal(verifyProofReceipt(data.workResult, receipt.jobId).ok, true);
    assert.deepEqual(verifyMath(data), { ok: false });
  }
});

test("inconsistent proof fields, declared axioms or stored records leave a claim unverified", () => {
  const receipt = proof(double, "omega");
  const data = claim(double, receipt);
  const stored = verifyProofReceipt(data.workResult, double).record;
  assert.deepEqual(verifyMath(claim(reverse, receipt)), { ok: false });
  for (const override of [
    { protocol: "other" }, { polarity: "disproof" }, { toolchain: "leanprover/lean4:v4.35.0" },
    { checker: "unverified" }, { comparator: { ok: true } },
    { mathlib: "v4.36.0" }, { challengeSha256: "a".repeat(64) }, { solutionSha256: "b".repeat(64) },
    { solutionLean: receipt.solutionLean + "\n" }, { writeup: "" }, { axioms: ["propext"] },
    { axioms: ["propext", "Quot.sound", "propext"] }, { axioms: null },
  ]) assert.deepEqual(verifyMath(claim(double, { ...receipt, ...override })), { ok: false });
  for (const override of [{ static: "fail" }, { kernel: "fail" }, { solutionSha256: "" },
    { jobId: reverse }, { theorem: "other" }, { axioms: ["Classical.choice"] }])
    assert.deepEqual(verifyMath({ ...data, proof: { ...stored, ...override } }), { ok: false });
});

test("malformed, unsupported or oversized input stays unverified", () => {
  for (const input of [undefined, null, {}, claim("other", batch), claim(satId, null), claim(double, [])])
    assert.deepEqual(verifyMath(input), { ok: false });
  for (const workResult of [null, batch, "null", "[", "x".repeat(32001), " ".repeat(32000) + JSON.stringify(batch)])
    assert.deepEqual(verifyMath({ sourceJobId: satId, workResult }), { ok: false });
});
