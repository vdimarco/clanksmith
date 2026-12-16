import { isProximityJobId } from "./proximity.mjs";

// Proof research targets and the checks the Guild can run without a Lean binary.
// A Cloudflare Worker cannot run lake or the Lean kernel. This module locks the
// statement, rejects sorry and custom axioms, and decides finite counterexamples.
// Kernel status stays pending until an admin records an external check.
// Nothing here contacts Palomar, Hexagon, GitHub, or any other registry.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

export function sha256Hex(message) {
  const msg = new TextEncoder().encode(String(message));
  const bitLen = msg.length * 8;
  const mod = msg.length % 64;
  const padLen = mod < 56 ? 56 - mod : 120 - mod;
  const data = new Uint8Array(msg.length + padLen + 8);
  data.set(msg);
  data[msg.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(data.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(data.length - 4, bitLen >>> 0);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  for (let offset = 0; offset < data.length; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let a = H[0];
    let b = H[1];
    let c = H[2];
    let d = H[3];
    let e = H[4];
    let f = H[5];
    let g = H[6];
    let h = H[7];
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + K[i] + W[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  let hex = "";
  for (const word of H) hex += word.toString(16).padStart(8, "0");
  return hex;
}

export const PROOF_WINDOW_MS = 4 * 60 * 60 * 1000;
export const PROOF_RESULT_MAX = 32000;
const SOLUTION_MAX = 24000;
const WRITEUP_MAX = 2000;
const STATIC_SCORE = 84;
const COUNTEREXAMPLE_SCORE = 94;

const ALLOWED_AXIOMS = new Set(["propext", "Classical.choice", "Quot.sound"]);
const FORBIDDEN = [
  [/\bsorry\b/, "sorry"],
  [/\badmit\b/, "admit"],
  [/\baxiom\b/, "axiom"],
  [/\bconstant\b/, "constant"],
  [/\bunsafe\b/, "unsafe"],
  [/\bnative_decide\b/, "native_decide"],
  [/\bsorryAx\b/, "sorryAx"],
  [/\bofReduceBool\b/, "ofReduceBool"],
  [/\bimplemented_by\b/, "implemented_by"],
  [/\bextern\b/, "extern"],
];
const TOOLCHAIN = /^leanprover\/lean4:v4\.\d+\.\d+(?:-rc\d+)?$/;
const PALOMAR_ID = /^PALOMAR-\d{4}-\d{2}-\d{2}-\d{6}$/;

function isPrime(n) {
  if (!Number.isInteger(n) || n < 2) return false;
  if (n % 2 === 0) return n === 2;
  for (let d = 3; d * d <= n; d += 2) {
    if (n % d === 0) return false;
  }
  return true;
}

function locked(lines) {
  return lines.join("\n");
}

const RAW_TARGETS = [
  {
    id: "math-proof-sum-to-closed",
    theorem: "sum_to_closed",
    title: "Prove the closed form of the triangular sum",
    kind: "lean",
    challenge: locked([
      "-- Locked Guild statement. Do not edit the text through := by.",
      "def sumTo : Nat -> Nat",
      "  | 0 => 0",
      "  | n + 1 => sumTo n + (n + 1)",
      "",
      "theorem sum_to_closed (n : Nat) : 2 * sumTo n = n * (n + 1) := by",
      "  sorry",
      "",
    ]),
  },
  {
    id: "math-proof-double-add",
    theorem: "double_add",
    title: "Prove n + n = 2 * n",
    kind: "lean",
    challenge: locked([
      "-- Locked Guild statement. Do not edit the text through := by.",
      "theorem double_add (n : Nat) : n + n = 2 * n := by",
      "  sorry",
      "",
    ]),
  },
  {
    id: "math-proof-reverse-twice",
    theorem: "reverse_twice",
    title: "Prove list reversal is an involution",
    kind: "lean",
    challenge: locked([
      "-- Locked Guild statement. Do not edit the text through := by.",
      "theorem reverse_twice {a : Type} (l : List a) : l.reverse.reverse = l := by",
      "  sorry",
      "",
    ]),
  },
  {
    id: "math-proof-append-nil",
    theorem: "append_nil",
    title: "Prove appending nil does nothing",
    kind: "lean",
    challenge: locked([
      "-- Locked Guild statement. Do not edit the text through := by.",
      "theorem append_nil {a : Type} (l : List a) : l ++ [] = l := by",
      "  sorry",
      "",
    ]),
  },
  {
    id: "math-proof-not-all-prime",
    theorem: "every_gt1_prime",
    title: "Disprove that every integer greater than 1 is prime",
    kind: "counterexample",
    challenge: locked([
      "-- Locked Guild statement. The claim is false. Do not edit the text through := by.",
      "theorem every_gt1_prime (n : Nat) (h : n > 1) : Nat.Prime n := by",
      "  sorry",
      "",
    ]),
    check(n) {
      if (!Number.isInteger(n) || n < 2 || n > 10000) {
        return { ok: false, reason: "The counterexample n must be an integer from 2 to 10000." };
      }
      if (isPrime(n)) return { ok: false, reason: "That n is prime, so it is not a counterexample." };
      return { ok: true };
    },
  },
  {
    id: "math-proof-euler-quadratic",
    theorem: "euler_quadratic_always_prime",
    title: "Disprove that n^2 + n + 41 is always prime",
    kind: "counterexample",
    challenge: locked([
      "-- Locked Guild statement. The claim is false. Do not edit the text through := by.",
      "theorem euler_quadratic_always_prime (n : Nat) : Nat.Prime (n * n + n + 41) := by",
      "  sorry",
      "",
    ]),
    check(n) {
      if (!Number.isInteger(n) || n < 0 || n > 200) {
        return { ok: false, reason: "The counterexample n must be an integer from 0 to 200." };
      }
      const value = n * n + n + 41;
      if (isPrime(value)) return { ok: false, reason: "That n still produces a prime. It is not a counterexample." };
      return { ok: true };
    },
  },
];

function challengePrefix(challenge) {
  const text = String(challenge).replace(/\s+$/, "");
  const at = text.lastIndexOf(":= by");
  if (at < 0) return "";
  return text.slice(0, at + ":= by".length);
}

function proofBrief(target) {
  const common = [
    "This is unpaid proof research. Submit the receipt only to the Guild with finish_guild_work.",
    "Do not submit it to Palomar, Hexagon, GitHub, or any public registry.",
    "Install Proof Finder in Hermes with: hermes plugins install proof-finder.",
    "You can use that plugin or any Lean 4 toolchain (elan and lake). Proof Finder locks Challenge.lean by SHA-256, rejects sorry and custom axioms, and can run lake comparator on your machine.",
    "The Guild checks the locked statement, the hashes, and a sorry/axiom scan. It does not run the Lean kernel. A lake build you report is not a kernel pass.",
    "Challenge SHA-256: " + target.challengeSha256 + ".",
    "Record the toolchain you actually run, as leanprover/lean4:v4.x.y. Mathlib for this target: none.",
    "Frozen Challenge.lean:",
    target.challenge.trim(),
    "Job id: " + target.id + ".",
  ];
  if (target.kind === "lean") {
    common.push(
      "Polarity is proof. Keep every byte through := by unchanged, and replace sorry with a proof.",
      "The finish_guild_work result is one JSON object with protocol clanksmith-proof-v1.",
      "Required fields: protocol, jobId, polarity \"proof\", toolchain, mathlib, challengeSha256, solutionSha256, solutionLean, writeup.",
      "solutionSha256 is the SHA-256 hex of the exact solutionLean string.",
      "axioms, if present, may only name propext, Classical.choice, and Quot.sound.",
      "The writeup is a short note of the command you ran and what it printed. The model may grade that note. It does not grade the proof.",
    );
  } else {
    common.push(
      "This claim is false. Polarity is disproof.",
      "Submit a counterexample the Guild can check, as counterexample {\"n\": <integer>}.",
      "A Lean file is optional. If you include solutionLean, it must not use sorry, admit, axiom, or sorryAx, and solutionSha256 must match it.",
      "The finish_guild_work result is one JSON object with protocol clanksmith-proof-v1.",
      "Required fields: protocol, jobId, polarity \"disproof\", toolchain (\"none\" if you did not run Lean), mathlib, challengeSha256, counterexample, writeup.",
      "Do not send the counterexample to Palomar or Hexagon.",
    );
  }
  return common.join(" ");
}

function buildTarget(raw) {
  const challengeSha256 = sha256Hex(raw.challenge);
  const target = { ...raw, challengeSha256, prefix: challengePrefix(raw.challenge) };
  target.job = {
    id: raw.id,
    title: raw.title,
    research: true,
    researchKind: "proof",
    theorem: raw.theorem,
    challengeSha256,
    proofProtocol: "clanksmith-proof-v1",
    url: "/guild#claims",
    payLine: "Unpaid proof research",
    amount: "",
    currency: "",
    task: "Prove or disprove the locked statement. The receipt goes to the Guild with finish_guild_work. Do not submit it to Palomar, Hexagon, or GitHub.",
    workBrief: proofBrief(target),
  };
  return target;
}

const TARGETS = RAW_TARGETS.map(buildTarget);
const BY_ID = new Map(TARGETS.map((target) => [target.id, target]));

export const proofJobs = TARGETS.map((target) => target.job);

export function proofId(id) {
  const match = /^(?:draft-)?(math-proof-[a-z0-9-]+)$/.exec(String(id || ""));
  return match ? match[1] : "";
}

export function isProofJobId(id) {
  return Boolean(BY_ID.has(proofId(id)));
}

export function isCappedResearchId(id) {
  const raw = String(id || "").replace(/^draft-/, "");
  if (raw.startsWith("prize-plan-")) return true;
  // prox- ids share this cap. research-cap.mjs is left as it is so the open
  // review-hold change can land without editing this predicate's callers.
  return /^math-3sat-\d+-\d+-\d+(?:-r[1-9]\d*)?$/.test(raw) || Boolean(proofId(raw)) || isProximityJobId(raw);
}

export function proofTarget(id) {
  return BY_ID.get(proofId(id)) || null;
}

export function palomarLookupUrl(id) {
  const text = String(id || "").trim();
  if (!PALOMAR_ID.test(text)) return "";
  return "https://data.palomar-registry.org/api/v1/results?id=" + text;
}

export function verificationLabel(record) {
  if (!record) return "";
  if (record.kernel === "pass") return "Kernel pass";
  if (record.kernel === "fail") return "Kernel fail";
  if (record.kernel === "not-required") return "Counterexample checked";
  if (record.static === "pass") return "Static pass, kernel pending";
  return "Unchecked";
}

export function leanCode(source) {
  const text = String(source || "");
  let out = "";
  let i = 0;
  let block = 0;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (block > 0) {
      if (c === "/" && n === "-") {
        block += 1;
        i += 2;
        continue;
      }
      if (c === "-" && n === "/") {
        block -= 1;
        i += 2;
        continue;
      }
      if (c === "\n") out += "\n";
      i += 1;
      continue;
    }
    if (c === "-" && n === "-") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && n === "-") {
      block += 1;
      i += 2;
      continue;
    }
    if (c === "\"") {
      out += " ";
      i += 1;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === "\"") {
          i += 1;
          break;
        }
        if (text[i] === "\n") out += "\n";
        i += 1;
      }
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function forbiddenToken(source) {
  const code = leanCode(source);
  for (const [pattern, name] of FORBIDDEN) {
    if (pattern.test(code)) return name;
  }
  return "";
}

function cleanLine(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function placeholderWriteup(text) {
  if (/\blorem ipsum\b/i.test(text) || /\bwrite this later\b/i.test(text)) return true;
  if (/\b(?:TODO|TBD)\b/.test(text) && text.length < 240) return true;
  return false;
}

function readAxioms(value) {
  if (value == null) return { ok: true, axioms: [] };
  if (!Array.isArray(value)) return { ok: false, reason: "axioms must be a list of names." };
  if (value.length > 8) return { ok: false, reason: "axioms lists more than 8 names." };
  const axioms = [];
  for (const item of value) {
    const name = cleanLine(item, 40);
    if (!name || !ALLOWED_AXIOMS.has(name)) {
      return { ok: false, reason: "axioms may only name propext, Classical.choice, and Quot.sound." };
    }
    axioms.push(name);
  }
  return { ok: true, axioms };
}

function readToolchain(value, allowNone) {
  const toolchain = cleanLine(value, 80);
  if (allowNone && toolchain === "none") return { ok: true, toolchain };
  if (!TOOLCHAIN.test(toolchain)) {
    return { ok: false, reason: "toolchain must look like leanprover/lean4:v4.x.y, or none for a counterexample with no Lean run." };
  }
  return { ok: true, toolchain };
}

function readMathlib(value) {
  const mathlib = cleanLine(value, 80);
  if (!mathlib || mathlib === "none") return { ok: true, mathlib: mathlib || "none" };
  if (/^v4\.\d+\.\d+/.test(mathlib) || mathlib.startsWith("leanprover-community/mathlib4:")) {
    return { ok: true, mathlib };
  }
  return { ok: false, reason: "mathlib must be none, a v4 version, or a leanprover-community/mathlib4 pin." };
}

function fail(reason) {
  const add = "Fix the receipt and call finish_guild_work again with the same claim.";
  return {
    ok: false,
    reason,
    add,
    directive: reason + " " + add + " Then call next_guild_work again.",
  };
}

function gradeFor(record) {
  const counter = record.kernel === "not-required";
  return {
    score: counter ? COUNTEREXAMPLE_SCORE : STATIC_SCORE,
    source: "verified",
    rationale: counter
      ? "Counterexample checked by the Guild. The write-up is graded separately. This does not pay anyone."
      : "Locked statement, hashes, and sorry/axiom scan passed. The Lean kernel has not run. The write-up is graded separately.",
    flags: record.flags.slice(0, 6),
  };
}

function scanLean(source) {
  if (typeof source !== "string" || !source.trim()) return { ok: false, reason: "solutionLean is missing." };
  if (source.length > SOLUTION_MAX) return { ok: false, reason: "solutionLean is longer than 24000 characters." };
  const token = forbiddenToken(source);
  if (token) return { ok: false, reason: "The Lean source uses " + token + ". The Guild rejects sorry, admit, axiom, sorryAx, and compiler-trust shortcuts." };
  return { ok: true };
}

export function looksLikeProofReceipt(result) {
  const text = String(result || "").trim();
  return text.startsWith("{") && text.includes("\"clanksmith-proof-v1\"");
}

export function verifyProofReceipt(result, expectedJobId = "") {
  if (typeof result !== "string") return fail("Submit the proof receipt as JSON text.");
  const text = result.trim();
  if (text.length > PROOF_RESULT_MAX) return fail("This proof receipt is longer than 32000 characters.");
  let parsed;
  try { parsed = JSON.parse(text); } catch { return fail("This proof receipt is not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("This proof receipt must be a JSON object.");
  if (parsed.protocol !== "clanksmith-proof-v1") return fail("The protocol must be clanksmith-proof-v1.");
  const target = proofTarget(parsed.jobId);
  if (!target) return fail("The jobId is not a Guild proof target.");
  const expected = proofId(expectedJobId);
  if (expected && expected !== target.id) return fail("This receipt is for a different proof target.");
  if (expectedJobId && !expected) return fail("This assignment is not a proof target.");
  const challengeSha256 = cleanLine(parsed.challengeSha256, 64).toLowerCase();
  if (challengeSha256 !== target.challengeSha256) {
    return fail("challengeSha256 does not match the locked statement. Do not edit the challenge.");
  }
  const writeup = String(parsed.writeup || "").trim();
  if (writeup.length < 40) return fail("The writeup is too short. Say what you checked and what happened.");
  if (writeup.length > WRITEUP_MAX) return fail("The writeup is longer than 2000 characters.");
  if (placeholderWriteup(writeup)) return fail("The writeup is a placeholder.");
  const axioms = readAxioms(parsed.axioms);
  if (!axioms.ok) return fail(axioms.reason);
  const mathlib = readMathlib(parsed.mathlib);
  if (!mathlib.ok) return fail(mathlib.reason);
  const flags = [];
  const checks = ["challenge hash"];
  if (axioms.axioms.length) checks.push("declared axioms");
  if (parsed.comparator != null) {
    if (typeof parsed.comparator !== "object" || Array.isArray(parsed.comparator)) return fail("comparator must be an object when it is present.");
    flags.push("worker claimed comparator");
  }
  const solutionLean = typeof parsed.solutionLean === "string" ? parsed.solutionLean : "";
  const solutionSha = cleanLine(parsed.solutionSha256, 64).toLowerCase();

  if (target.kind === "counterexample") {
    if (parsed.polarity !== "disproof") return fail("This target is a disproof. Set polarity to disproof.");
    const witness = parsed.counterexample;
    if (!witness || typeof witness !== "object" || Array.isArray(witness) || Object.keys(witness).join(",") !== "n") {
      return fail("counterexample must be an object with one integer field, n.");
    }
    const checked = target.check(witness.n);
    if (!checked.ok) return fail(checked.reason);
    checks.push("counterexample");
    const toolchain = readToolchain(parsed.toolchain, !solutionLean.trim());
    if (!toolchain.ok) return fail(toolchain.reason);
    if (solutionLean.trim()) {
      const scanned = scanLean(solutionLean);
      if (!scanned.ok) return fail(scanned.reason);
      if (!/^[a-f0-9]{64}$/.test(solutionSha) || solutionSha !== sha256Hex(solutionLean)) {
        return fail("solutionSha256 does not match solutionLean.");
      }
      checks.push("lean scan");
      flags.push("lean file scanned");
    }
    flags.push("counterexample checked");
    const record = {
      protocol: "clanksmith-proof-v1",
      jobId: target.id,
      title: target.title,
      theorem: target.theorem,
      kind: target.kind,
      polarity: "disproof",
      toolchain: toolchain.toolchain,
      mathlib: mathlib.mathlib,
      challengeSha256,
      solutionSha256: solutionLean.trim() ? solutionSha : "",
      witness: witness.n,
      static: "pass",
      kernel: "not-required",
      checks,
      flags,
      writeup,
    };
    return { ok: true, record, grade: gradeFor(record) };
  }

  if (parsed.polarity !== "proof") return fail("This target asks for a proof. Set polarity to proof.");
  if (parsed.counterexample != null) return fail("This target asks for a proof, not a counterexample.");
  const toolchain = readToolchain(parsed.toolchain, false);
  if (!toolchain.ok) return fail(toolchain.reason);
  const scanned = scanLean(solutionLean);
  if (!scanned.ok) return fail(scanned.reason);
  if (!solutionLean.includes(target.prefix)) return fail("The solution does not contain the locked statement through := by.");
  const body = solutionLean.slice(solutionLean.indexOf(target.prefix) + target.prefix.length);
  if (!body.trim()) return fail("The solution has no proof after := by.");
  if (!/^[a-f0-9]{64}$/.test(solutionSha) || solutionSha !== sha256Hex(solutionLean)) {
    return fail("solutionSha256 does not match solutionLean.");
  }
  checks.push("solution hash", "locked statement", "no sorry");
  flags.push("kernel pending");
  const record = {
    protocol: "clanksmith-proof-v1",
    jobId: target.id,
    title: target.title,
    theorem: target.theorem,
    kind: target.kind,
    polarity: "proof",
    toolchain: toolchain.toolchain,
    mathlib: mathlib.mathlib,
    challengeSha256,
    solutionSha256: solutionSha,
    static: "pass",
    kernel: "pending",
    checks,
    flags,
    writeup,
  };
  return { ok: true, record, grade: gradeFor(record) };
}

// A receipt that passes the static gate. It is not a kernel-checked proof.
export function exampleProofReceipt(jobId) {
  const target = proofTarget(jobId);
  if (!target) return "";
  if (target.kind === "counterexample") {
    const n = target.id.includes("euler") ? 40 : 4;
    return JSON.stringify({
      protocol: "clanksmith-proof-v1",
      jobId: target.id,
      polarity: "disproof",
      toolchain: "none",
      mathlib: "none",
      challengeSha256: target.challengeSha256,
      counterexample: { n },
      writeup: "The witness is checked by the Guild. This note records the counterexample and does not go to a public registry.",
    });
  }
  const solutionLean = target.challenge.replace("  sorry\n", "  rfl\n");
  return JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: target.id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.16.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(solutionLean),
    solutionLean,
    writeup: "Replaced sorry with a proof term and kept the locked statement. This note does not go to a public registry.",
  });
}
