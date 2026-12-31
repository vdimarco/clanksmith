import { validSource } from "../../lib/guild-source.mjs";
import { isMaintenance } from "../fairgame/maintenance.mjs";
import { isMarketDraft } from "../markets/identity.mjs";

const runners = new Map([["node --test", "node"], ["Python unittest", "python"], ["Jest", "jest"]]);
const observed = "Isolated test observation: ";
const fixture = "Worker-authored fixture. ";
const fallback = " No reproduction confirmed.";
const setup = " (possible setup failure)";

// The runner reports observations, not an attestation. Return only local labels,
// bounded counts and the validated checkout ID. Never echo filenames or output.
const focusedScopes = new Map([
  ["110837", "The checks covered the export request. They did not generate a CSV or compare its tax codes with Classic."],
  ["110918", "The checks compared member data. They did not mount the page or count React renders during a rename."],
  ["111264", "The checks simulated keyboard events. They did not unlock an iPhone or check whether the compose box stayed visible."],
  ["110350", "The checks compared chart interaction logic. They did not display the chart in a browser or verify the visible legend."],
]);

export function focusedScope(source) {
  const id = source?.issueUrl?.split("/").pop();
  if (source?.repo?.toLowerCase() === "https://github.com/expensify/app" && source.ref === "main" &&
      source.issueUrl === source.repo + "/issues/" + id && focusedScopes.has(id)) return focusedScopes.get(id);
  return "These focused checks did not verify the reported behavior in the application.";
}

function runSummary(text, source) {
  const issue = source.issueUrl.split("/").pop();
  // Custom checks append a free-form local observation. Retain only the
  // fixed command's check count when its test ID matches the assigned issue.
  const focused = /^Worker-authored offline fixture\. Ran node --test --test-concurrency=1 --test-reporter=tap ([1-9]\d{0,14})\.test\.cjs\. Both checks passed\. \S.*$/.exec(text);
  if (focused) {
    if (focused[1] !== issue) return;
    return { runner: "node", status: "passed", total: 2, passed: 2, failed: 0,
      coverage: "partial", summary: focusedScope(source) };
  }

  const custom = text.startsWith(fixture);
  if (custom) {
    if (!text.endsWith(fallback)) return;
    text = text.slice(fixture.length, -fallback.length);
  }
  const run = /^(node --test|Python unittest|Jest) on an offline source snapshot \(([^()]+)\) (.+)$/.exec(text);
  if (!run) return;
  const runner = runners.get(run[1]);
  const files = run[2].split(", ");
  if (files.length > 8 || files.some(path => path.length > 240 || !/^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)*$/i.test(path))) return;
  if (custom && (runner !== "node" || run[2] !== issue + ".test.cjs")) return;

  if (run[3] === "timed out. No result verified.") return { runner, status: "timeout" };
  const exited = /^exited (0|[1-9]\d{0,2})\. (.+)$/.exec(run[3]);
  if (!exited) return;
  const code = Number(exited[1]);
  if (code > 255 || code === 124 || code === 125) return;
  const result = exited[2];
  if (result === "No reliable test totals. This does not verify reproduction.") return { runner, status: "unverified" };
  const errorsOnly = /^Jest reported ([1-9]\d{0,5}) suite loading or runtime errors\. No reproduction established\.$/.exec(result);
  if (errorsOnly && runner === "jest" && code) return { runner, status: "failed", errors: Number(errorsOnly[1]),
    summary: "Jest reported a loading or runtime error." };

  const counts = /^Runner reported ([1-9]\d{0,5}) (tests?), (0|[1-9]\d{0,5}) passed, (0|[1-9]\d{0,5}) failed(.*)\. These counts alone do not establish reproduction\.$/.exec(result);
  if (!counts || code > 1) return;
  const total = Number(counts[1]), passed = Number(counts[3]), failed = Number(counts[4]);
  if (counts[2] !== (total === 1 ? "test" : "tests")) return;
  const row = { runner, total, passed, failed };
  if (runner === "node") {
    if (counts[5] !== (failed ? setup : "")) return;
    if (failed) row.summary = "A setup error can also cause a failed check.";
  } else {
    const errors = /^, (0|[1-9]\d{0,5}) errors$/.exec(counts[5]);
    if (!errors) return;
    row.errors = Number(errors[1]);
    if (runner === "jest" && row.errors) return;
  }
  const failures = failed + (row.errors || 0);
  if (passed + failures > total || (!code && failures)) return;
  row.status = code ? "failed" : passed === total ? "passed" : "unverified";
  return row;
}

export function doctorTests(claim) {
  if (claim?.automatic !== true || claim.private || claim.hidden || claim.ownerOnly || claim.reviewStatus?.ownerOnly ||
      claim.practice || claim.prizeProject || claim.fairGame || claim.research || claim.researchKind || claim.experiment ||
      claim.commissioned || claim.railwayWorker || isMaintenance(claim) || isMarketDraft(claim) ||
      ["private", "restricted"].includes(claim.nexusReview?.state) ||
      !["submitted", "accepted", "rejected", "verified"].includes(claim.status)) return;
  const { workResult, draftSource, submittedAt } = claim;
  if (typeof workResult !== "string" || workResult.length > 6000 || draftSource?.kind !== "issue" || !validSource(draftSource)) return;
  const index = workResult.lastIndexOf("\n\nGuild Doctor checked out commit ");
  if (index < 40 || workResult.slice(0, index).trim().length < 40) return;
  const receipt = /^Guild Doctor checked out commit ([a-f0-9]{40}) and supplied source excerpts\. ([^\p{C}\u2028\u2029]+)$/u.exec(workResult.slice(index + 2));
  if (!receipt || (/^[a-f0-9]{40}$/.test(draftSource.ref) && receipt[1] !== draftSource.ref)) return;
  const status = receipt[2];
  let tests;
  if (status === "It did not run the project’s tests.") tests = { status: "skipped" };
  else if (status === "No isolated test result could be verified.") tests = { status: "unavailable" };
  else if (status.startsWith(observed) && status.length <= observed.length + 600 && status === status.trimEnd()) {
    tests = runSummary(status.slice(observed.length), draftSource);
  }
  if (!tests) return;
  if (tests.status === "passed" && !tests.coverage) {
    tests.coverage = "partial";
    tests.summary = "The selected tests passed. Their totals alone cannot establish whether the reported behavior occurred.";
  }
  tests.commit = receipt[1];
  if (Number.isSafeInteger(submittedAt) && submittedAt > 0 && submittedAt <= 8640000000000000) tests.at = submittedAt;
  return tests;
}
