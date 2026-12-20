import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { satTrial } from "../../lib/sat-trial.mjs";
import { PROOF_RESULT_MAX, proofTarget, verifyProofReceipt } from "../../worker/guild/proof.mjs";

const sha256 = text => createHash("sha256").update(text).digest("hex");

// Offline attestations for the exact locked source plus the indicated tactic.
// To refresh, run the fixed templates with lean --stdin followed by
// #print axioms <theorem> on the pinned build. Never run submitted code.
const checkerToolchain = "leanprover/lean4:v4.36.0";
const leanCommit = "611c117bfaf7b7ae1cfcf246ce6fba31e8f509e9";
const leanBinarySha256 = "db7f559d05795e7af52e42bc966c90240a39dcb9712161c54c97afa546e20c00";
const proofFields = new Set(["protocol", "jobId", "polarity", "toolchain", "mathlib", "challengeSha256",
  "solutionLean", "solutionSha256", "axioms", "writeup"]);
const proofs = new Map([
  ["math-proof-double-add", {
    theorem: "double_add", tactic: "omega",
    challengeSha256: "ba73e97a6018e4e679b34e72be3c492c81b9611ffe6f7dea8d0432a8da5fa001",
    solutionSha256: "f8676e872bd4041b89b4c6396d841135a80591831ae55b2c6ba95ab938d7da1d",
    axioms: ["propext", "Quot.sound"],
  }],
  ["math-proof-reverse-twice", {
    theorem: "reverse_twice", tactic: "simp",
    challengeSha256: "4aca0dfb8b9147b5739e7e9d06cfd1bfe2b8618a3a87dc23cf5be89969585eb7",
    solutionSha256: "db03f0f69ce440f0be5576e24712ca38a24f07b04894e2c90ab43c54dec118e9",
    axioms: ["propext"],
  }],
]);

function sameAxioms(actual, expected) {
  return Array.isArray(actual) && isDeepStrictEqual([...actual].sort(), [...expected].sort());
}

function checkProof(jobId, raw, stored) {
  const { theorem, tactic, challengeSha256, solutionSha256, axioms } = proofs.get(jobId);
  const target = proofTarget(jobId);
  if (target?.theorem !== theorem || sha256(target.challenge) !== challengeSha256) return { ok: false };
  const source = target.challenge.replace("  sorry\n", "  " + tactic + "\n");
  const receipt = JSON.parse(raw);
  if (Object.keys(receipt).some(key => !proofFields.has(key)) ||
      sha256(source) !== solutionSha256 || receipt.solutionLean !== source ||
      receipt.jobId !== jobId || receipt.challengeSha256 !== challengeSha256 ||
      receipt.solutionSha256 !== solutionSha256 || receipt.toolchain !== checkerToolchain ||
      receipt.mathlib !== "none" || typeof receipt.writeup !== "string" ||
      (Object.hasOwn(receipt, "axioms") && !sameAxioms(receipt.axioms, axioms))) return { ok: false };
  const { ok, record } = verifyProofReceipt(raw, jobId);
  if (!ok) return { ok: false };
  if (stored != null) {
    const fields = ["jobId", "static", "challengeSha256", "solutionSha256", "toolchain", "mathlib"];
    if (fields.some(key => stored[key] !== record[key]) ||
        ["theorem", "protocol", "kind", "polarity"].some(key => key in stored && stored[key] !== record[key]) ||
        ("kernel" in stored && !["pending", "pass"].includes(stored.kernel)) ||
        ("axioms" in stored && !sameAxioms(stored.axioms, axioms))) return { ok: false };
  }
  return {
    ok: true, kind: "proof", jobId, theorem, challengeSha256, solutionSha256,
    checker: "Lean 4.36.0 / offline template", checkerToolchain, leanCommit, leanBinarySha256,
    axioms: [...axioms], declaredAxiomsMatch: receipt.axioms ? true : null, writeupVerified: false,
    note: "Exact source matches the offline Lean 4.36.0 kernel check for " + theorem +
      ". SHA-256 " + solutionSha256 + ". Axioms " + axioms.join(", ") + ". Writeup unchecked.",
  };
}

// Independently enumerate each instance using bit sets of all assignments.
// This differs from the app's per-mask loop and DPLL witness checks.
function independentSAT(n, m, seed) {
  let state = seed + 1000 * n + 100000 * m;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  const all = (1n << BigInt(2 ** n)) - 1n;
  const masks = new Map();
  for (let v = 1; v <= n; v++) {
    let mask = 0n;
    for (let i = 0; i < 2 ** n; i++) if ((i >> (v - 1)) & 1) mask |= 1n << BigInt(i);
    masks.set(v, mask);
    masks.set(-v, all ^ mask);
  }
  let satisfiable = 0;
  const hash = createHash("sha256");
  for (let i = 0; i < 64; i++) {
    let models = all;
    const seen = new Set();
    const clauses = [];
    while (clauses.length < m) {
      const vars = [];
      while (vars.length < 3) {
        const v = Math.trunc(random() * n) + 1;
        if (!vars.includes(v)) vars.push(v);
      }
      const clause = vars.sort((a, b) => a - b).map(v => random() >= 0.5 ? -v : v);
      const key = clause.join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      clauses.push(clause);
      models &= masks.get(clause[0]) | masks.get(clause[1]) | masks.get(clause[2]);
    }
    const count = models.toString(2).split("1").length - 1;
    if (count > 0) satisfiable++;
    hash.update(JSON.stringify([clauses, count]) + "\n");
  }
  return { satisfiable, hash: hash.digest("hex") };
}

function checkSAT(jobId, raw) {
  const match = /^math-3sat-(6|8|10)-([1-9]\d?)-([1-4])(?:-r[1-9]\d*)?$/.exec(jobId);
  if (!match) return { ok: false };
  const [variables, clauses, seed] = match.slice(1).map(Number);
  if (![3 * variables, Math.round(4.25 * variables), 5 * variables].includes(clauses)) return { ok: false };
  let receipt;
  let hasTrailingText = false;
  try { receipt = JSON.parse(raw); }
  catch {
    // Legacy drafts append reproduction notes to a one-line JSON receipt.
    // The notes are neither executed nor covered by the verification.
    const [line, ...rest] = raw.trim().split("\n");
    if (!/^Reproduction:\s+\S/.test(rest.join("\n").trim()) ||
        rest.some(text => /^\s*[\[{]/.test(text))) return { ok: false };
    receipt = JSON.parse(line);
    hasTrailingText = true;
  }
  const expected = satTrial({ variables, clauses, seed });
  if (!isDeepStrictEqual(receipt, expected)) return { ok: false };
  const check = independentSAT(variables, clauses, seed);
  if (check.hash !== expected.formulaAndModelCountSha256 || check.satisfiable !== expected.satisfiable)
    return { ok: false };
  return {
    ok: true, kind: "sat", jobId, ...expected, hasTrailingText, writeupVerified: false,
    note: "Recomputed 64 instances with DPLL, witness checks and independent enumeration. " +
      expected.satisfiable + " SAT, " + expected.unsatisfiable + " UNSAT. SHA-256 " + check.hash +
      "." + (hasTrailingText ? " Reproduction notes unchecked." : ""),
  };
}

// The caller owns review eligibility and decisions. Unknown receipts stay unverified.
export function verifyMath(claim) {
  try {
    const jobId = claim.sourceJobId ?? claim.jobId?.replace(/^draft-/, "");
    const raw = claim.workResult;
    if (typeof jobId !== "string" || !jobId || jobId.length > 100 ||
        (claim.jobId != null && claim.jobId !== jobId && claim.jobId !== "draft-" + jobId) ||
        typeof raw !== "string" || !raw || raw.length > PROOF_RESULT_MAX) return { ok: false };
    if (proofs.has(jobId)) return checkProof(jobId, raw, claim.proof);
    return claim.proof == null ? checkSAT(jobId, raw) : { ok: false };
  } catch {
    return { ok: false };
  }
}
