// Listings that only link to an X post stay blocked until someone checks the program.
// Each entry was checked by hand at the program page and its public repository.
// Add one only when the program is open, names a public repository and allows local testing.
//
// Checked 2026-12-21 and left blocked:
// - lead-c3c6417c055e06cb Mezzanine: the same program as lead-282b31ca9230c8fe.
// - lead-b0b222ebc10813f8 Inverse Finance: the scope page did not load, so no repository is confirmed.
// - lead-ab3a51c5ceedd8f0 Phemex: no official program page was found.
// - x2127809834158604789-7 huntr Lockdown: the rules ban automated entries.
const SOURCES = new Map([
  ["lead-282b31ca9230c8fe", {
    programUrl: "https://app.sherlock.xyz/bug-bounties/53",
    repo: "https://github.com/mezzanine-finance/smart-contracts",
    commit: "6d557663c1f3a226646d56fa9c4b7eefafbadb81",
    rules: "The program requires a coded proof of concept that runs on a local fork. Never touch a live deployment. "
      + "Check the published scope and known audit issues first. Oracle failures, third-party code, market risk, front-running and trusted-role findings are out of scope.",
  }],
  ["lead-0c06eacd40c74bc9", {
    programUrl: "https://app.sherlock.xyz/bug-bounties/28",
    repo: "https://github.com/osero-io/kit",
    commit: "63f918f27851b2a547f2d39bafba1e7c3ea14a5c",
    rules: "Review only packages/client in the public SDK, with mocks or a local fork. Set OSERO_TELEMETRY=0. "
      + "Do not call any Osero API or broadcast a transaction. Examples, docs, scripts, tests and the issues in docs/osero-sdk/v1-release-findings.md are out of scope.",
  }],
]);

export function withVerifiedSource(job) {
  const source = SOURCES.get(String(job?.id || ""));
  if (!source) return job;
  const { rules, ...links } = source;
  return {
    ...job, ...links, scope: rules,
    workBrief: [rules, "Program: " + links.programUrl + ".", String(job.workBrief || "").trim()].filter(Boolean).join(" ").slice(0, 4000),
  };
}
