// Submission quality gate for Guild write-ups.
// A claim becomes submitted only when this passes. Placeholders stay held.
//
// Reject when the text is:
// - too short (under 40 characters, or under 20 for the unpaid practice checklist)
// - longer than 6000 characters
// - a note that the Guild tool or the submission was unavailable
// - a note that the draft lives somewhere else
// - a real assignment with no concrete evidence
// - a non-plan code write-up that admits no checkout or no executed command
//   and has no observed result, commit SHA, or test output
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
export const EXECUTION_EVIDENCE_REASON = "This write-up admits the repository was not checked out or no command was executed.";
export const PLAN_EVIDENCE_REASON = "Name a local fixture and give two distinct actions, each with a specific expected count or visible state.";

const ADD = "Add a file path, a code reference, repro steps, test output, or a sentence that says no issue found after reviewing X at commit Y and names what you reviewed.";
const UNEXECUTED_ADD = "Check out the repository, record the commit SHA, run a real check or PoC, and resubmit the observed result.";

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

function withoutHttpUrls(text) {
  return String(text || "").replace(/https?:\/\/[^\s<>"'`]+/gi, " ");
}

const NEGATED_BEFORE = /\b(?:no|not|never|without|cannot|can't|cant|couldn't|could not|did not|didn't|didnt|unable to|skipped|skip|proposed|propose|planned|plan to|unexecuted|suggested|suggest|intended|hypothetical|candidate|would run|should run|to run|once implemented|after implementing|not yet)\b(?:[\s,:()/-]+[\w'-]+){0,4}[\s,:()/-]*$/i;
const NEGATED_AFTER = /^\s*(?:(?:was|were|is|are|been)\s+)?(?:(?:not|never)\s+(?:run|executed|performed|reproduced|completed)|skipped|unexecuted)\b|^\s*(?:not executed|not run)\b|^\s*[\(\[\{,:/-]*\s*(?:proposed|planned|unexecuted|suggested|intended|hypothetical|candidate|not yet|would run|should run|once implemented|after implementing|pending execution)\b/i;

function hasPositiveMention(text, pattern) {
  const source = String(text || "");
  const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
  const re = new RegExp(pattern.source, flags);
  let match;
  while ((match = re.exec(source))) {
    const before = source.slice(Math.max(0, match.index - 64), match.index);
    const after = source.slice(match.index + match[0].length, match.index + match[0].length + 48);
    if (NEGATED_BEFORE.test(before) || NEGATED_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

export function hasWorkPath(text) {
  const source = withoutHttpUrls(text);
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

const EXPECTED_LABEL = /\bExpected(?:\s+(?:result|behavior|outcome|output))?\s*[:|]/i;
const ACTUAL_LABEL = /\bActual(?:\s+(?:result|behavior|outcome|output))?\s*[:|]/i;
const PLACEHOLDER_ACTUAL = /^(?:unavailable|unverified|none|n\/a|not run|not executed|pending|unknown|missing|no observation|no independent local observation|tbd|todo|proposed|unexecuted|not observed|not yet run|not yet executed|not yet observed|not reproduced|pending execution|cannot observe|unable to observe|would be\b.*)$/i;

function labeledActualValue(text) {
  const match = ACTUAL_LABEL.exec(text);
  if (!match) return "";
  return text.slice(match.index + match[0].length).split(/\r?\n/, 1)[0].split("|")[0].replace(/[`*_]/g, "").trim();
}

function hasExpectedActualEvidence(text) {
  if (!EXPECTED_LABEL.test(text) || !ACTUAL_LABEL.test(text)) return false;
  const value = labeledActualValue(text);
  if (!value) return false;
  const first = value.split(/[.;]/, 1)[0].trim();
  return !PLACEHOLDER_ACTUAL.test(first);
}

export function hasEvidence(text) {
  if (/no issue found/i.test(text) && /review/i.test(text) && (hasPath(text) || /\bcommit\s+[0-9a-f]{7,40}\b/i.test(text))) return true;
  if (hasPath(text)) return true;
  if (/\blines?\s+\d+\b/i.test(text)) return true;
  if (/\bfunction\s+[A-Za-z_][\w]*/.test(text)) return true;
  if (/\bcommit\s+[0-9a-f]{7,40}\b/i.test(text)) return true;
  if (hasPositiveMention(text, /\b(?:repro|steps to reproduce|reproduction steps)\b/i)) return true;
  if (hasExpectedActualEvidence(text)) return true;
  if (/\b\d+\s+(?:passed|passing|failed|failing)\b/i.test(text)) return true;
  if (hasPositiveMention(text, /\b(?:npm test|cargo test|pytest|vitest|jest)\b/i)) return true;
  if (/\btests?\s+(?:passed|failed)\b/i.test(text)) return true;
  if (satReceipt(text)) return true;
  return false;
}

// A requested plan describes what a reviewer could check without running it.
// Require separate actions tied to observable outcomes in the same case.
const clockFixture = /\b(?:fake|mock(?:ed)?|stub(?:bed)?|simulated|virtual|frozen|controlled|controllable|deterministic|manual|fixed)\s+(?:[a-z]+\s+){0,2}(?:clock|timers?|time)\b/;
const fixture = /\b(?:fake|mock(?:ed)?|stub(?:bed)?|synthetic|in-memory|sample|delayed)\s+(?:[a-z]+\s+){0,2}(?:kv|store|cache|reads?|counter|client|responses?|data|reports?|records?|tabs?|rows?|editor|list|form|page|server|workers?|callers?)\b|\bkv delayed\b/;
const stimulus = /\b(?:advance|tick|jump|move|set|start|fire|poll|trigger|launch|seed|race|refresh|retry|expire|complete|release|reset|write|publish|insert|replace|fail|inject|delay|simulate|open|press|click|choose|select|delete|resize|navigate|tap|toggle|scroll|type|close|save|cron)s?\b|\ba\s*(?:&|and)\s*b\s+(?:concurrently|simultaneously|together)\b/;
const timing = /\b(?:t\s*[+=]\s*\d+|\d+\s*(?:ms|s|seconds?|m|min(?:ute)?s?|h|hours?))\b/;
const outcomes = [
  /\b(?:\d+|zero|one|two|no|a single)\s+(?:(?:public|backup|outbound|extra|additional|new|visible|total|upstream|network|github)\s+){0,2}(?:reads?|calls?|requests?|fetch(?:es)?|scans?|grants?|backups?|offers?|writes?|leases?|rows?|tabs?|batch(?:es)?|elected|winner)\b/,
  /\b\w*(?:reads?|calls?|requests?|fetches|offers?|count)\s*(?:[=:×]+|is|stays? (?:at )?)\s*\d+\b/,
  /\b(?:primary|backup|standby|offers?|button|dialog|focus|selection|menu|text|cursor|list|report)\b[^.;|\n]{0,32}\b(?:visible|hidden|shown|served|unchanged|disabled|enabled|empty|wins|appears|disappears|remains|stays)\b/,
  /\b(?:shows?|serves?|returns?|visible|visibility|only)\s*[:=]?\s*(?:only |the )?(?:primary|standby|backup|nothing|none|empty)\b/,
];

function hasPlanEvidence(text) {
  const plan = text.toLowerCase().replace(/[\x60*_]/g, "").replace(/[–—]/g, "-");
  const timed = clockFixture.test(plan);
  if (!timed && !fixture.test(plan) && !/\b(?:fixture|setup)\s*[:=-]\s*[a-z0-9][^\n]{8,}/.test(plan)) return false;
  const cases = plan
    .replace(/(?:^|\s)(?:\d{1,2}[.)]|[-•])\s+/g, "\n")
    .replace(/\n\s*(?=(?:assert|expect|result|verify|then)\b)/g, " ")
    .split(/\n+|[.;]\s+(?=(?:at \d|t\s*[+=]|after |before |when |then ))/);
  const actions = new Set();
  const times = new Set();
  for (const row of cases) {
    const output = outcomes.map(pattern => row.search(pattern)).filter(i => i >= 0);
    if (!output.length) continue;
    const input = row.slice(0, Math.min(...output)).replace(/\s+/g, " ").trim();
    const time = input.match(timing)?.[0];
    if (time && timed) times.add(time.match(/\d+/)[0]);
    if (stimulus.test(input) && (time || /\b[a-z]+\s+[a-z]+\b/.test(input))) actions.add(input);
    // Advancing a fake clock is itself a second stimulus at an expiry boundary.
    if (actions.size >= 2 || (actions.size && times.size >= 2)) return true;
  }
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

// Self-admitted proposal-only and no-checkout write-ups. A bare file path or a
// "Reproduction steps" heading is not enough when the draft says the work was
// never run. Observed execution is a real commit SHA, a test count, a
// non-placeholder Actual line, or a recorded command run.
const UNEXECUTED_ADMISSION = /\b(?:no checkout|no local checkout|did not check(?:\s|-)?out|didn't check(?:\s|-)?out|not checked(?:\s|-)?out|without checking(?:\s|-)?out|unable to check(?:\s|-)?out|repository not cloned|repo not cloned|not cloned|did not clone|didn't clone|without cloning|unable to clone|could not clone|couldn't clone|did not inspect(?: the)?(?: repository| repo)?|repository not inspected|repo not inspected|proposal-only|no commands? executed|no executed commands?|no tests?(?: were| was)? run|no tests? executed|no executed tests?|no observed results?|verification steps are prospective only)\b/i;

function admitsUnexecutedWork(text) {
  return UNEXECUTED_ADMISSION.test(String(text || ""));
}

function hasObservedExecutionEvidence(text) {
  const body = String(text || "");
  if (/\bcommit\s+[0-9a-f]{7,40}\b/i.test(body)) return true;
  if (/\b\d+\s+(?:passed|passing|failed|failing)\b/i.test(body)) return true;
  if (/\btests?\s+(?:passed|failed)\b/i.test(body)) return true;
  const actual = labeledActualValue(body);
  if (actual) {
    const first = actual.split(/[.;]/, 1)[0].trim();
    if (first && !PLACEHOLDER_ACTUAL.test(first)) return true;
  }
  if (/\b(?:ran|executed)\s+(?:npm test|cargo test|pytest|vitest|jest|forge test|go test)\b/i.test(body)) return true;
  if (/\b(?:npm test|cargo test|pytest|vitest|jest|forge test|go test)\s+output\b/i.test(body)) return true;
  if (/\b(?:stdout|stderr|exit code|assertion failed)\b/i.test(body)) return true;
  return false;
}

function retry(lead) {
  return lead + " " + ADD + " Then call finish_guild_work again with the same claim. After that, call next_guild_work again.";
}

export function submissionQuality(result, { practice = false, jobId = "", planRequested = false, marketTask } = {}) {
  const market = !practice && /^market-[a-f0-9]{32}$/.test(jobId) && typeof marketTask === "string";
  if (market && (looksLikeProximityReceipt(result) || looksLikeProofReceipt(result) || satReceipt(result) || isLiveScopeReview(result)))
    return reject("A private market draft must contain the requested text.", retry("Only a text draft can be reviewed."));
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
  if (market && marketTask.startsWith("article-")) {
    const words = text.split(/\s+/);
    const topic = marketTask.slice(8).replaceAll("-", " ");
    if (words.length < 150 || words.length > 230 || !text.toLowerCase().includes(topic) ||
        text.split(/\n+/).filter(line => line.trim()).length < 3 || new Set(words).size < 40)
      return reject("The private article needs a headline, two paragraphs and the requested topic.",
        retry("Provide the original article in the requested word range."), "Include a headline and two paragraphs.");
    return { ok: true };
  }
  if (!practice && !hasEvidence(text)) {
    if ((market || planRequested === true) && !/^(?:draft-)?math-/.test(jobId)) {
      if (hasPlanEvidence(text)) return { ok: true };
      const add = PLAN_EVIDENCE_REASON + " Label proposed checks as unexecuted. No test run is required.";
      return reject(PLAN_EVIDENCE_REASON, add + " Then call finish_guild_work again with the same claim. After that, call next_guild_work again.", add);
    }
    return reject(
      "This write-up has no concrete findings or evidence.",
      retry("The claim is still held."),
    );
  }
  if (!practice && !market && planRequested !== true && !isLiveScopeReview(text) && !satReceipt(text)
      && admitsUnexecutedWork(text) && !hasObservedExecutionEvidence(text)) {
    return reject(
      EXECUTION_EVIDENCE_REASON,
      retry("The claim is still held. " + UNEXECUTED_ADD),
      UNEXECUTED_ADD,
    );
  }
  return { ok: true };
}
