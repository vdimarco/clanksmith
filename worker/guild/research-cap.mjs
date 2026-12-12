import { isCappedResearchId } from "./proof.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;

// Each membership may start the daily research cap of proof targets and 3-SAT
// batches. A start is an automatic claim whose sourceJobId is one of those jobs
// and whose claimedAt falls on the current UTC day. Status does not remove it:
// open, submitted (including a claim waiting for review), accepted, rejected,
// released, and expired all count. A claim from an earlier UTC day does not,
// even when it is still unreviewed. These starts stop counting at the next midnight UTC.
export function researchCapStarts(claims, memberId, now) {
  const day = Math.floor(Number(now) / DAY_MS);
  return (claims || []).filter((claim) => (
    claim?.memberId === memberId
    && claim.automatic
    && Math.floor(Number(claim.claimedAt) / DAY_MS) === day
    && isCappedResearchId(claim.sourceJobId)
  ));
}

// Null when nothing from today counts. Otherwise the next midnight UTC.
export function researchCapFreesAt(now, count) {
  if (!count) return null;
  const day = Math.floor(Number(now) / DAY_MS);
  return (day + 1) * DAY_MS;
}
