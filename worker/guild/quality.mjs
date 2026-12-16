// Submission quality gate for Guild write-ups.
// A claim becomes submitted only when this passes. Placeholders stay held.
//
// Reject when the text is:
// - too short (under 40 characters, or under 20 for the unpaid practice checklist)
// - longer than 6000 characters
// - a note that the Guild tool or the submission was unavailable
// - a note that the draft lives somewhere else
// - a real assignment with no concrete evidence
//
// Concrete evidence is any one of: a real file path, a code reference (line, function, or commit),
// repro steps, test output, a 3-SAT receipt, a proof receipt, or a clear
// "no issue found after reviewing X at commit Y" that names what was reviewed.
// A path needs a file extension, a known directory segment, or a leading ./ or /.
// Slash words such as n/a, and/or, yes/no, and a/b are not paths.
// TODO, TBD, lorem ipsum, and "write this later" are placeholders when they are the write-up.
// The practice checklist is not a code review, so it skips the evidence rule only.
// An https link submitted with submit_work is not a write-up and is not judged here.
//
// "unavailable" in a finding about the product is fine. The reject is only when the
// write-up says finish_guild_work, submit_work, or the Guild tool could not be used.

import { isProofJobId, looksLikeProofReceipt, verifyProofReceipt } from "./proof.mjs";
import { isProximityJobId, looksLikeProximityReceipt, verifyProximityReceipt } from "./proximity.mjs";

const MIN_CHARS = 40;
const PRACTICE_MIN_CHARS = 20;
export const WRITEUP_RESULT_MAX = 6000;

const ADD = "Add a file path, a code reference, repro steps, test output, or a sentence that says no issue found after reviewing X at commit Y and names what you reviewed.";

function reject(reason, directive, add = ADD) {
  return { ok: false, reason, directive, add };
}

function saysUnavailable(text) {
  text = text.replace(/’/g, "'");
  const tool = /finish_guild_work|submit_work|\bthe tool\b|\bsubmission tool\b|\bguild tool\b/i;
  const down = /unavailable|not available|isn't available|could not be called|couldn't be called|cannot be called|can't be called/i;
  if (tool.test(text) && down.test(text)) return true;
  if (/\b(?:could not|couldn't|cannot|can't|unable to)\s+submit\b/i.test(text) && tool.test(text)) return true;
  return false;
}

function saysElsewhere(text) {
  if (/\bdraft(?:ed)?\b/i.test(text) && /\b(?:elsewhere|another (?:chat|document|doc|tool|file)|but i could(?: not|n't) submit)\b/i.test(text)) return true;
  if (/\b(?:write-?up|draft|result)\b/i.test(text) && /\b(?:lives|exists|saved|written)\s+elsewhere\b/i.test(text)) return true;
  if (/\bi drafted\b/i.test(text) && /\bbut\b/i.test(text) && /\b(?:could(?: not|n't) submit|unable to submit)\b/i.test(text)) return true;
  return false;
}

const FILE_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|sol|md|json|toml|yml|yaml|html|css|wasm)$/i;
const DIR_NAMES = new Set([
  "src", "lib", "libs", "test", "tests", "contracts", "contract", "worker", "workers",
  "site", "app", "apps", "pkg", "packages", "internal", "cmd", "scripts", "script",
  "public", "dist", "build", "docs", "doc", "config", "configs", "crates",
]);
const SLASH_WORDS = new Set([
  "n/a", "and/or", "yes/no", "a/b", "y/n", "w/o", "i/o", "r/w", "on/off", "in/out", "read/write", "true/false",
]);

export function hasWorkPath(text) {
  const source = String(text || "");
  if (/\b[\w.-]+\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|sol|md|json|toml|yml|yaml|html|css|wasm)\b/i.test(source)) return true;
  const re = /(?:^|[\s`'"(])(\.?\/?(?:[\w.-]+\/)+[\w.-]+)/g;
  let match;
  while ((match = re.exec(source))) {
    const path = match[1];
    if (SLASH_WORDS.has(path.toLowerCase())) continue;
    if (path.startsWith("./") || path.startsWith("/")) return true;
    const parts = path.split("/").filter(Boolean);
    if (parts.length < 2) continue;
    if (FILE_EXT.test(parts[parts.length - 1])) return true;
    if (parts.slice(0, -1).some((part) => DIR_NAMES.has(part.toLowerCase()))) return true;
  }
  return false;
}

function hasPath(text) {
  return hasWorkPath(text);
}

function placeholderMain(text) {
  const lorem = /\blorem ipsum\b/i.test(text);
  const later = /\bwrite this later\b/i.test(text);
  const todo = /\b(?:TODO|TBD)\b/i.test(text);
  if (!lorem && !later && !todo) return false;
  if (lorem || later) return true;
  if (text.length < 240) return true;
  const without = text.replace(/\b(?:TODO|TBD)\b:?/gi, " ").replace(/\s+/g, " ").trim();
  return without.length < MIN_CHARS || !hasEvidence(without);
}

export function isLiveScopeReview(text) {
  const body = String(text || "");
  if (body.trim().length < MIN_CHARS) return false;
  const liveOnly = /\blive[-\s]?only\b/i.test(body);
  const noSource = /\bno public source\b/i.test(body)
    || /\bwithout (?:a )?public (?:source|repo(?:sitory)?)\b/i.test(body)
    || /\bno (?:public )?(?:repository|repo|source code)\b/i.test(body);
  return liveOnly && noSource;
}

function hasEvidence(text) {
  if (/no issue found/i.test(text) && /review/i.test(text) && (hasPath(text) || /\bcommit\s+[0-9a-f]{7,40}\b/i.test(text))) return true;
  if (hasPath(text)) return true;
  if (/\blines?\s+\d+\b/i.test(text)) return true;
  if (/\bfunction\s+[A-Za-z_][\w]*/.test(text)) return true;
  if (/\bcommit\s+[0-9a-f]{7,40}\b/i.test(text)) return true;
  if (/\b(?:repro|steps to reproduce|reproduction steps)\b/i.test(text)) return true;
  if (/\bexpected\b/i.test(text) && /\bactual\b/i.test(text)) return true;
  if (/\b\d+\s+(?:passed|passing|failed|failing)\b/i.test(text)) return true;
  if (/\b(?:npm test|cargo test|pytest|vitest|jest)\b/i.test(text)) return true;
  if (/\btests?\s+(?:passed|failed)\b/i.test(text)) return true;
  if (satReceipt(text)) return true;
  return false;
}

function satReceipt(text) {
  try {
    const receipt = JSON.parse(text);
    return receipt?.protocol === "clanksmith-3sat-v1" && /^[a-f0-9]{64}$/.test(String(receipt.formulaAndModelCountSha256 || ""));
  } catch {
    return false;
  }
}

function retry(lead) {
  return lead + " " + ADD + " Then call finish_guild_work again with the same claim. After that, call next_guild_work again.";
}

export function submissionQuality(result, { practice = false, jobId = "" } = {}) {
  if (!practice && (isProximityJobId(jobId) || looksLikeProximityReceipt(result))) {
    const proximity = verifyProximityReceipt(result, jobId);
    if (!proximity.ok) return { ok: false, reason: proximity.reason, directive: proximity.directive, add: proximity.add };
    return { ok: true, proximity };
  }
  if (!practice && (isProofJobId(jobId) || looksLikeProofReceipt(result))) {
    const proof = verifyProofReceipt(result, jobId);
    if (!proof.ok) return { ok: false, reason: proof.reason, directive: proof.directive, add: proof.add };
    return { ok: true, proof };
  }
  if (typeof result !== "string") {
    return reject("Submit the written result as text.", retry("The claim is still held."));
  }
  const text = result.trim();
  if (text.length > WRITEUP_RESULT_MAX) {
    return reject(
      "This write-up is longer than 6000 characters.",
      "Shorten the write-up and call finish_guild_work again with the same claim. Then call next_guild_work again.",
      "Shorten the write-up to 6000 characters or less.",
    );
  }
  const min = practice ? PRACTICE_MIN_CHARS : MIN_CHARS;
  if (text.length < min) {
    if (practice) {
      const add = "Describe how to connect the agent and verify its check-in in at least 20 characters.";
      return reject("This practice draft is too short.", add + " Then submit it again for the same practice claim.", add);
    }
    return reject("This write-up is too short to review.", retry("The claim is still held."));
  }
  if (saysUnavailable(text)) {
    return reject(
      "This write-up says the submission tool was unavailable.",
      retry("The claim is still held. Do not write that the tool was unavailable. Submit the findings."),
      "Replace the note that the tool was unavailable with the findings.",
    );
  }
  if (saysElsewhere(text)) {
    return reject(
      "This write-up says the draft lives somewhere else.",
      retry("The claim is still held. Paste the findings in the result. A draft that lives somewhere else is not a submission."),
      "Paste the findings into the result.",
    );
  }
  if (!practice && !isProofJobId(jobId) && isLiveScopeReview(text)) {
    return { ok: true, scopeReview: true };
  }
  if (!practice && placeholderMain(text)) {
    return reject(
      "This write-up is a placeholder.",
      retry("The claim is still held. Replace TODO, TBD, lorem ipsum, and write-this-later notes with the findings."),
      "Replace the placeholder with the findings.",
    );
  }
  if (!practice && !hasEvidence(text)) {
    return reject(
      "This write-up has no concrete findings or evidence.",
      retry("The claim is still held."),
    );
  }
  return { ok: true };
}
