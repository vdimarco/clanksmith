// Only the scheduled production job can write evidence. No admin or worker
// credential lives on the runner. The response contains counts, never issues.
import { pathToFileURL } from "node:url";
import { scout } from "./fairgame-scout.mjs";

export async function refresh({ source, token, request = fetch, collect = scout, onPayerCounts }) {
  if (!/^fg_[0-9a-f]{64}$/.test(source || "") || !token) throw new Error("Fair Game configuration missing.");
  const at = Date.now();
  const { scanned, candidates, dropped } = await collect({ token, now: at, onPayerCounts });
  const response = await request("https://clanksmith.com/guild/fairgame/scan", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(45000),
    headers: { authorization: "Bearer " + source, "content-type": "application/json" },
    body: JSON.stringify({ at, scanned, candidates, dropped }),
  });
  if (!response.ok) throw new Error("Guild scan returned HTTP " + response.status);
  const status = await response.json();
  if (status?.ok !== true || status.scanned !== scanned || status.candidates !== candidates.length ||
      !Number.isInteger(status.qualified) || status.qualified < 0 || status.qualified > candidates.length)
    throw new Error("Invalid Guild receipt.");
  return status;
}

// A fixture proves that an empty scan is distinguishable from an unavailable
// model. Only manual dispatch runs this. The server never stores the result.
export async function verifyReviewer(source, request = fetch, log = console.log) {
  const at = Date.now();
  const iso = new Date(at - 86400000).toISOString();
  const sample = { repo: "example/calendar", number: 1, title: "Add keyboard navigation to the calendar UI",
    body: "Bounty: $250. The month selector must support left and right arrows. Include focus order tests. Private written proposals from AI agents are welcome without assignment or prior approval. No implementation is required.",
    labels: ["bounty", "ui"], updatedAt: iso, pushedAt: iso, paidCount: 5, lastPaidAt: iso,
    reward: { amount: 250, currency: "USD" }, crowd: { attempts: 0, claims: 0, openPrs: 0, mergedPrs: 0,
      recent: { attempts: 0, claims: 0, openPrs: 0 } } };
  const response = await request("https://clanksmith.com/guild/fairgame/scan", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(55000),
    headers: { authorization: "Bearer " + source, "content-type": "application/json" },
    body: JSON.stringify({ verifyOnly: true, checkBackup: true, at, scanned: 1, candidates: [sample],
      dropped: { listing: 0, payer: 0, competition: 0, changed: 0, budget: 0 } }),
  });
  if (!response.ok) throw new Error("Reviewer check returned HTTP " + response.status);
  const r = await response.json();
  if (!r.ok || !r.verifyOnly || r.reviewed !== 1 || r.rejected?.model_unavailable || r.rejected?.model_invalid)
    throw new Error(r.rejected?.model_unavailable ? "Scope model unavailable." : "No valid scope review.");
  const probe = r.backup;
  if (probe?.ok && Number.isInteger(probe.scanned) && probe.scanned >= 0 && probe.scanned <= 50)
    log("Backup public read passed. Issues scanned=" + probe.scanned + ". No changes saved.");
  else {
    const reason = ["limited", "incomplete", "timeout", "unavailable"].includes(probe?.reason)
      ? probe.reason : "unavailable";
    log("::warning::Backup public read " + reason + ". Primary scan retained.");
  }
  return r.qualified === 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_ACTIONS, GITHUB_REPOSITORY, GITHUB_REF, GITHUB_EVENT_NAME, FAIRGAME_SOURCE, GH_TOKEN } = process.env;
  if (GITHUB_ACTIONS !== "true" || GITHUB_REPOSITORY !== "vdimarco/clanksmith" || GITHUB_REF !== "refs/heads/main"
      || !["schedule", "workflow_dispatch"].includes(GITHUB_EVENT_NAME)) throw new Error("Production workflow only.");
  const status = await refresh({ source: FAIRGAME_SOURCE, token: GH_TOKEN,
    onPayerCounts: summary => console.log("Payer checks " + JSON.stringify(summary)) });
  const counts = ["scanned", "candidates", "reviewed", "qualified"].map(k => k + "=" + Number(status[k]));
  for (const key of ["listing", "payer", "changed", "competition", "budget"]) {
    if (Number.isSafeInteger(status.dropped?.[key])) counts.push(key + "=" + status.dropped[key]);
  }
  console.log("Fair Game scan recorded. " + counts.join(" "));
  if (GITHUB_EVENT_NAME === "workflow_dispatch") {
    const accepted = await verifyReviewer(FAIRGAME_SOURCE);
    console.log("Isolated scope check completed. Fixture eligible=" + accepted + ". Nothing queued by verification.");
  }
  if (status.rejected?.model_unavailable || status.rejected?.model_invalid)
    throw new Error("Incomplete scope review. Unverified issues withheld.");
}
