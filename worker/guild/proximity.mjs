// Proximity Prize companion jobs for ABF26 Construction 6.9.
// The Worker stores a receipt and does not run Lean. An owner box polls the
// pending list and posts a verdict. Nothing here submits to better.codes,
// GitHub, or any other registry.
//
// The catalog stays off until GUILD_PROXIMITY_JOBS=true or the owner seeds it.
// Offer value stays 0 until GUILD_PROXIMITY_EV_USD is set.

import { createHash } from "node:crypto";

export const PROXIMITY_PROTOCOL = "clanksmith-proximity-v1";
export const PROXIMITY_SEED_KEY = "guild:proximity:seeded";
export const PROXIMITY_PIN = "92c55a617d91c0de13f02a846e6afde960d4424b";
export const PROXIMITY_TOOLCHAIN = "leanprover/lean4:v4.36.0";
export const PROXIMITY_REPO = "https://github.com/proximity-prize/proximity-prize";

// Same ceilings the pinned verifier uses at fetch time. Decoded file bytes.
export const PROXIMITY_LIMITS = Object.freeze({
  files: 1000,
  perFile: 8 * 1024 * 1024,
  total: 16 * 1024 * 1024,
});

// JSON envelope around those files. Guild MCP and /guild/work/finish use this.
export const PROXIMITY_RESULT_MAX = 18 * 1024 * 1024;

const KINDS = new Set(["upper-family-search", "lean-lemma", "lower-step", "cleanup"]);
const LEAN_KINDS = new Set(["lean-lemma", "lower-step"]);
const TEXT_FILES = new Set(["score.txt", "radius.txt", "unsafe-index.txt"]);
const ID_RE = /^prox-[a-z0-9-]{1,80}$/;

const REPO_LINE = "Repo " + PROXIMITY_REPO + " commit " + PROXIMITY_PIN + ". Toolchain " + PROXIMITY_TOOLCHAIN + ".";
const SUBMIT_LINE = "This is unpaid Proximity Prize research. Call finish_guild_work with one JSON object, protocol " + PROXIMITY_PROTOCOL + ". Submit the receipt only to the Guild. Do not open a GitHub issue, a pull request, or a better.codes submission. The Guild does not run Lean and does not submit anything externally.";

function sha256Hex(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

function byteLength(text) {
  return new TextEncoder().encode(String(text)).length;
}

export function isProximityJobId(id) {
  return ID_RE.test(String(id || "").replace(/^draft-/, ""));
}

export function isProximityRecord(record) {
  return record?.researchKind === "proximity" || KINDS.has(record?.proximityKind);
}

export function proximityEvUsd(env) {
  const raw = String(env?.GUILD_PROXIMITY_EV_USD ?? "").trim();
  if (!raw) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1000000) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function proximityOfferUsd(record) {
  if (!isProximityRecord(record)) return null;
  const raw = record.proximityEvUsd;
  if (raw == null || raw === "") return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export async function proximityEnabled(env) {
  if (String(env?.GUILD_PROXIMITY_JOBS || "").trim() === "true") return true;
  try {
    return (await env?.GUILD?.get?.(PROXIMITY_SEED_KEY)) === "1";
  } catch {
    return false;
  }
}

function job(fields) {
  return {
    research: true,
    researchKind: "proximity",
    draftCompatible: true,
    payLine: "Unpaid Proximity Prize research",
    amount: "",
    currency: "",
    repo: PROXIMITY_REPO,
    commit: PROXIMITY_PIN,
    url: "/guild#claims",
    proximityEvUsd: 0,
    ...fields,
  };
}

function brief(kind, body) {
  return [
    "Kind " + kind + ".",
    body,
    REPO_LINE,
    SUBMIT_LINE,
    "File limits on the owner box: at most " + PROXIMITY_LIMITS.files + " files, " + PROXIMITY_LIMITS.perFile + " bytes each, " + PROXIMITY_LIMITS.total + " bytes total.",
  ].join(" ");
}

// Statements are taken from the pinned tree: score.txt, unsafe-index.txt,
// TargetUpper.lean, Protocol6977.lean, MasterBridge6977.lean, AlphaDiscBreaker6418.lean.
const RAW_JOBS = [
  job({
    id: "prox-upper-koala-11613",
    proximityKind: "upper-family-search",
    track: "koala-upper",
    title: "Beat the Koala upper record at index 122369",
    task: "Propose a construction family, parameters, and a counting argument for ABF26 Construction 6.9. finish_guild_work stores the receipt for the owner box.",
    workBrief: brief("upper-family-search", [
      "Beat the Koala upper (attack) record of 116.13 bits.",
      "ProximityPrize/SubmissionUpper/score.txt is 11613 centibits.",
      "ProximityPrize/SubmissionUpper/unsafe-index.txt is 122369.",
      "The certificate is ProximityPrize.Benchmark.Upper.ProtocolClaimUpper on TargetUpper.lean.",
      "ABF26 identifies Definition 6.11's worst-case winning-set density with the soundness error of Construction 6.9.",
      "The Koala grid denominator is 262144 and the original index range is 1 through 131072.",
      "Return family, parameters, and a counting argument as Python or JSON.",
      "The Guild does not trust this count. The owner box runs the fixed checker.",
    ].join(" ")),
  }),
  job({
    id: "prox-upper-binary-10624",
    proximityKind: "upper-family-search",
    track: "binary-upper",
    title: "Search a binary upper family against 106.24 bits",
    task: "Propose a binary-profile construction family and counting argument. finish_guild_work stores the receipt for the owner box.",
    workBrief: brief("upper-family-search", [
      "Standing binary upper seed: ProximityPrize/SubmissionBinaryUpper/score.txt is 10624 centibits (106.24 bits).",
      "ProximityPrize/SubmissionBinaryUpper/unsafe-index.txt is 917441.",
      "Profile is BF64.Ext3, GF(2^64)[y]/(y^3+y+1), base field GF(2)[x]/(x^64+x^4+x^3+x+1), in BinaryIRSProfile.lean.",
      "Certificate: ProximityPrize.Benchmark.Binary.Upper.ProtocolClaimUpper.",
      "Return family, parameters, and a counting argument as Python or JSON.",
      "The owner box checker decides whether the count beats the seed. The Guild does not.",
    ].join(" ")),
  }),
  job({
    id: "prox-upper-koala-suffix",
    proximityKind: "upper-family-search",
    track: "koala-upper",
    title: "Count a Koala winning-set suffix for Construction 6.9",
    task: "Give a counting argument for a Koala unsafe suffix. finish_guild_work stores the receipt for the owner box.",
    workBrief: brief("upper-family-search", [
      "Upper track goal: for every admissible delta >= delta* = i/2^18, winningSetDensity(delta) > 2^(-128), and the spot-check score is minimized.",
      "The standing witness is 116.13 bits at unsafe index 122369.",
      "Propose one construction family and the parameters the checker should instantiate.",
      "Put the counting argument in counting or in a .py or .json file.",
    ].join(" ")),
  }),
  job({
    id: "prox-lemma-protocol-6977",
    proximityKind: "lean-lemma",
    track: "koala-lower",
    title: "Port the Koala6977 protocol cell toward the binary profile",
    task: "Return a bounded Lean stub for the Koala 69.77 protocol cell. finish_guild_work stores the .lean files for the owner box.",
    workBrief: brief("lean-lemma", [
      "Source: ProximityPrize/SubmissionLower/Protocol6977.lean, namespace Koala6977.Protocol.",
      "Standing lower score is 69.77 bits. SubmissionLower/score.txt is 6977.",
      "Agreement A = 179662. queryRadius = claimedRadius 174 553.",
      "Statements to carry: threshold (A <= s once the index card times (1 - radius) is at most s), first_cell (floor(queryRadius * 262144) = 82482), denominator_minimal (553 <= q).",
      "The binary profile is GF(2^64)^3 in BinaryIRSProfile.lean. A stub may target one profile only.",
      "Return .lean files. Close any sorry you include. The owner box runs Lean " + PROXIMITY_TOOLCHAIN + ".",
    ].join(" ")),
  }),
  job({
    id: "prox-lemma-master-bridge-6977",
    proximityKind: "lean-lemma",
    track: "koala-lower",
    title: "Close the Koala6977 master-bridge stub",
    task: "Return a bounded Lean stub for MasterBridge6977. finish_guild_work stores the .lean files for the owner box.",
    workBrief: brief("lean-lemma", [
      "Source: ProximityPrize/SubmissionLower/MasterBridge6977.lean, namespace Koala6977.Closing.",
      "Target theorem shape: ProximityPrize.Benchmark.ProtocolClaim 6977 174 553.",
      "Windows named in that file: LowWindow2370, Band2371Window, Band2429Window, Band2581Window.",
      "Agreement 179662 and height 33911. The file reuses the 69.78 foundation by monotonicity.",
      "Keep imports inside one submission root. Do not import SubmissionBinaryLower from a Koala file.",
      "Return .lean files with the sorry closed. The owner box runs Lean.",
    ].join(" ")),
  }),
  job({
    id: "prox-lemma-alpha-disc-6418",
    proximityKind: "lean-lemma",
    track: "binary-lower",
    title: "Close the binary AlphaDiscBreaker6418 inequality",
    task: "Return a bounded Lean stub for the binary 64.18 discriminant step. finish_guild_work stores the .lean files for the owner box.",
    workBrief: brief("lean-lemma", [
      "Source: ProximityPrize/SubmissionBinaryLower/AlphaDiscBreaker6418.lean.",
      "Binary lower score is 64.18 bits. SubmissionBinaryLower/score.txt is 6418.",
      "Inequality to close: 3 * (1048576 + φ) ≤ 3 * e + 3 * k + 2 * dp + 2 * dc + 14 * l - 12 * n3.",
      "Challenge field BF64.Ext3. The file upgrades the first-discriminant wall from 5/19 to 3/11.",
      "Return .lean files. The owner box runs Lean " + PROXIMITY_TOOLCHAIN + " and records axioms.",
    ].join(" ")),
  }),
  job({
    id: "prox-lower-koala-6977",
    proximityKind: "lower-step",
    track: "koala-lower",
    title: "Koala lower candidate tree for 69.77 bits",
    task: "Return a full Koala lower candidate tree after a lemma on this track is verified. finish_guild_work stores the files for the owner box.",
    workBrief: brief("lower-step", [
      "Offered only after a verified lean-lemma on track koala-lower.",
      "Export theorem ProximityPrize.Benchmark.candidate : ProximityPrize.Benchmark.ProtocolClaim 6977 174 553.",
      "That is the standing Koala lower of 69.77 bits, radius 174/553, as in SubmissionLower/Solution.lean.",
      "Return the candidate .lean files for one flat submission root.",
    ].join(" ")),
  }),
  job({
    id: "prox-lower-binary-6418",
    proximityKind: "lower-step",
    track: "binary-lower",
    title: "Binary lower candidate tree for 64.18 bits",
    task: "Return a full binary lower candidate tree after a lemma on this track is verified. finish_guild_work stores the files for the owner box.",
    workBrief: brief("lower-step", [
      "Offered only after a verified lean-lemma on track binary-lower.",
      "Standing binary lower is 64.18 bits (score.txt 6418) on BF64.Ext3.",
      "Export the binary candidate from ProximityPrize/SubmissionBinaryLower.",
      "Return the candidate .lean files. The owner box runs Lean.",
    ].join(" ")),
  }),
  job({
    id: "prox-cleanup-binary-lower",
    proximityKind: "cleanup",
    track: "binary-lower",
    title: "Split the binary lower tree under the verifier ceilings",
    task: "Split or drop binary-lower files so the root fits the verifier ceilings. finish_guild_work stores the .lean files for the owner box.",
    workBrief: brief("cleanup", [
      "At commit " + PROXIMITY_PIN + ", ProximityPrize/SubmissionBinaryLower holds 803 Lean files.",
      "The verifier admits at most 1000 files, 8 MiB each, and 16 MiB across the submission root.",
      "Split generated tables into small per-row definitions and drop files no import reaches.",
      "Return the .lean files that should remain. This does not change the 64.18 bit claim.",
    ].join(" ")),
  }),
];

export function seedProximityJobs(evUsd = 0) {
  const pinned = proximityOfferUsd({ researchKind: "proximity", proximityEvUsd: evUsd }) ?? 0;
  return RAW_JOBS.map((row) => ({ ...row, proximityEvUsd: pinned }));
}

const BY_ID = new Map(RAW_JOBS.map((row) => [row.id, row]));

export function proximityJob(id) {
  return BY_ID.get(String(id || "").replace(/^draft-/, "")) || null;
}

export function lemmaReady(claims, track) {
  const name = String(track || "");
  if (!name) return false;
  return (claims || []).some((claim) => {
    if (claim?.status !== "verified") return false;
    const kind = claim.proximity?.kind || claim.proximityKind;
    const claimTrack = claim.proximity?.track || claim.proximityTrack;
    return kind === "lean-lemma" && claimTrack === name;
  });
}

// Lower-step stays in the catalog for the admin page and is withheld from next_guild_work
// until a verified lean-lemma exists on the same track.
export function proximityAssignable(job, claims) {
  if (!isProximityRecord(job)) return true;
  if (job.proximityKind !== "lower-step") return true;
  return lemmaReady(claims, job.track);
}

export async function loadProximityJobs(env) {
  if (!(await proximityEnabled(env))) return [];
  return seedProximityJobs(proximityEvUsd(env));
}

function roundUsd(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function proximityOverview({ jobs = [], claims = [] } = {}) {
  const list = (jobs || []).filter((row) => isProximityRecord(row));
  const rows = (claims || []).filter((claim) => isProximityRecord(claim) || isProximityJobId(claim?.sourceJobId || claim?.jobId));
  const byKind = {};
  for (const kind of KINDS) byKind[kind] = list.filter((row) => row.proximityKind === kind).length;
  const knob = list.length ? (Number(list[0].proximityEvUsd) || 0) : 0;
  return {
    seeded: list.length > 0,
    knobUsd: roundUsd(knob),
    offerEv: roundUsd(list.reduce((sum, row) => sum + (Number(row.proximityEvUsd) || 0), 0)),
    claimEv: roundUsd(rows.reduce((sum, claim) => sum + (Number(claim.ev) || 0), 0)),
    pending: rows.filter((claim) => claim.status === "pending_verification").length,
    verified: rows.filter((claim) => claim.status === "verified").length,
    open: rows.filter((claim) => claim.status === "open").length,
    byKind,
    locked: list.filter((row) => row.proximityKind === "lower-step" && !lemmaReady(claims, row.track)).map((row) => row.id),
  };
}

export function proximityResultSummary(claim) {
  const files = Array.isArray(claim?.proximity?.files) ? claim.proximity.files.length : 0;
  const kind = claim?.proximity?.kind || claim?.proximityKind || "proximity";
  return "Proximity receipt stored for the owner box. Kind " + kind + ". " + files + " files. Status " + (claim?.status || "open") + ".";
}

export function looksLikeProximityReceipt(result) {
  const text = String(result || "").trim();
  return text.startsWith("{") && text.includes("\"" + PROXIMITY_PROTOCOL + "\"");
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

function cleanLine(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function extension(path) {
  const name = String(path || "");
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot).toLowerCase() : "";
}

const SORRY = /\b(?:sorry|admit|sorryAx)\b/;

function readFiles(value, kind) {
  if (!Array.isArray(value) || !value.length) return { ok: false, reason: "files must list at least one file." };
  if (value.length > PROXIMITY_LIMITS.files) return { ok: false, reason: "files lists more than 1000 files." };
  const files = [];
  const seen = new Set();
  let total = 0;
  for (const item of value) {
    const path = cleanLine(item?.path, 140);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(path) || path.includes("..")) {
      return { ok: false, reason: "Each file path must be a single name, with no directories." };
    }
    if (seen.has(path)) return { ok: false, reason: "files repeats " + path + "." };
    seen.add(path);
    const ext = extension(path);
    const lean = ext === ".lean";
    const text = TEXT_FILES.has(path);
    const upper = ext === ".py" || ext === ".json" || ext === ".md";
    if (kind === "upper-family-search" && !upper) return { ok: false, reason: "An upper-family file must end in .py, .json, or .md." };
    if (kind !== "upper-family-search" && !lean && !text) return { ok: false, reason: "This kind accepts .lean files plus score.txt, radius.txt, or unsafe-index.txt." };
    if (typeof item?.content !== "string" || !item.content.length) return { ok: false, reason: path + " is empty." };
    const bytes = byteLength(item.content);
    if (bytes > PROXIMITY_LIMITS.perFile) return { ok: false, reason: path + " is larger than 8 MiB." };
    total += bytes;
    if (total > PROXIMITY_LIMITS.total) return { ok: false, reason: "The files together are larger than 16 MiB." };
    if (LEAN_KINDS.has(kind) && lean && SORRY.test(item.content)) {
      return { ok: false, reason: path + " still contains sorry, admit, or sorryAx." };
    }
    files.push({ path, sha256: sha256Hex(item.content), bytes });
  }
  if (kind !== "upper-family-search" && !files.some((file) => file.path.endsWith(".lean"))) {
    return { ok: false, reason: "Include at least one .lean file." };
  }
  return { ok: true, files };
}

export function verifyProximityReceipt(result, expectedJobId = "") {
  if (typeof result !== "string") return fail("Submit the Proximity receipt as JSON text.");
  const text = result.trim();
  if (text.length > PROXIMITY_RESULT_MAX) return fail("This receipt is longer than the Guild can store.");
  let parsed;
  try { parsed = JSON.parse(text); } catch { return fail("This Proximity receipt is not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("This Proximity receipt must be a JSON object.");
  if (parsed.protocol !== PROXIMITY_PROTOCOL) return fail("The protocol must be " + PROXIMITY_PROTOCOL + ".");
  const target = proximityJob(parsed.jobId);
  if (!target) return fail("The jobId is not a Proximity Prize job.");
  const expected = String(expectedJobId || "").replace(/^draft-/, "");
  if (expected && expected !== target.id) return fail("This receipt is for a different Proximity job.");
  if (parsed.kind !== target.proximityKind) return fail("kind must be " + target.proximityKind + ".");
  const files = readFiles(parsed.files, target.proximityKind);
  if (!files.ok) return fail(files.reason);
  let family = "";
  let parameters = null;
  let counting = "";
  if (target.proximityKind === "upper-family-search") {
    family = cleanLine(parsed.family, 120);
    if (family.length < 3) return fail("family must name the construction in 3 to 120 characters.");
    if (!parsed.parameters || typeof parsed.parameters !== "object" || Array.isArray(parsed.parameters)) {
      return fail("parameters must be a JSON object.");
    }
    const encoded = JSON.stringify(parsed.parameters);
    if (encoded.length > 8000) return fail("parameters is longer than 8000 characters.");
    parameters = parsed.parameters;
    counting = String(parsed.counting || "").trim();
    const hasCode = files.files.some((file) => file.path.endsWith(".py") || file.path.endsWith(".json"));
    if (counting.length < 40 && !hasCode) return fail("Add a counting argument, or a .py or .json file that contains it.");
    if (counting.length > 8000) return fail("counting is longer than 8000 characters.");
  }
  const record = {
    protocol: PROXIMITY_PROTOCOL,
    jobId: target.id,
    kind: target.proximityKind,
    track: target.track,
    family,
    parameters,
    counting: counting.slice(0, 500),
    files: files.files,
    pin: PROXIMITY_PIN,
    toolchain: PROXIMITY_TOOLCHAIN,
  };
  const grade = {
    score: 0,
    source: "heuristic",
    rationale: "Shape check only. The owner box has not verified this receipt. Nothing was submitted externally.",
    flags: ["pending verification"],
  };
  return { ok: true, record, grade };
}

export function exampleProximityReceipt(jobId) {
  const target = proximityJob(jobId);
  if (!target) return "";
  if (target.proximityKind === "upper-family-search") {
    return JSON.stringify({
      protocol: PROXIMITY_PROTOCOL,
      jobId: target.id,
      kind: target.proximityKind,
      family: "weighted-suffix",
      parameters: { unsafeIndex: 122369, centibits: 11613 },
      counting: "Count the Koala winning-set suffix at index 122369 and hand the parameters to the owner checker.",
      files: [{ path: "family.py", content: "def count():\n    return {'index': 122369, 'centibits': 11613}\n" }],
    });
  }
  return JSON.stringify({
    protocol: PROXIMITY_PROTOCOL,
    jobId: target.id,
    kind: target.proximityKind,
    files: [{ path: "Stub.lean", content: "theorem prox_stub : True := trivial\n" }],
  });
}

export function readProximityVerdict(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, error: "Verdict must be a JSON object." };
  if (typeof input.pass !== "boolean") return { ok: false, error: "pass must be true or false." };
  const rawReasons = input.reasons == null ? [] : input.reasons;
  if (!Array.isArray(rawReasons)) return { ok: false, error: "reasons must be a list of strings." };
  if (!input.pass && rawReasons.length < 1) return { ok: false, error: "A failed verdict needs at least one reason." };
  if (rawReasons.length > 20) return { ok: false, error: "reasons lists more than 20 items." };
  const reasons = [];
  for (const item of rawReasons) {
    const text = cleanLine(item, 500);
    if (!text) return { ok: false, error: "Each reason must be 1 to 500 characters." };
    reasons.push(text);
  }
  const rawAxioms = input.axioms == null ? [] : input.axioms;
  if (!Array.isArray(rawAxioms)) return { ok: false, error: "axioms must be a list of strings." };
  if (rawAxioms.length > 40) return { ok: false, error: "axioms lists more than 40 names." };
  const axioms = [];
  for (const item of rawAxioms) {
    const name = cleanLine(item, 80);
    if (!name) return { ok: false, error: "Each axiom name must be 1 to 80 characters." };
    axioms.push(name);
  }
  let buildSeconds = null;
  if (input.build_seconds != null && input.build_seconds !== "") {
    const seconds = Number(input.build_seconds);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400) return { ok: false, error: "build_seconds must be a number from 0 to 86400." };
    buildSeconds = Math.round(seconds * 1000) / 1000;
  }
  const logExcerpt = String(input.log_excerpt || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, 4000);
  let bits = null;
  if (input.bits != null && input.bits !== "") {
    const value = Number(input.bits);
    if (!Number.isFinite(value)) return { ok: false, error: "bits must be a finite number." };
    bits = value;
  }
  return { ok: true, pass: input.pass, reasons, axioms, buildSeconds, logExcerpt, bits };
}

export function proximityFilesFromResult(result) {
  try {
    const parsed = JSON.parse(String(result || ""));
    if (!parsed || !Array.isArray(parsed.files)) return [];
    return parsed.files.filter((file) => file && typeof file.path === "string" && typeof file.content === "string")
      .map((file) => ({ path: file.path, content: file.content, sha256: sha256Hex(file.content), bytes: byteLength(file.content) }));
  } catch {
    return [];
  }
}
