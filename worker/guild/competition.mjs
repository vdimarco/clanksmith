// Preserve the distinction between a missing count and an observed zero
// from the source snapshot through the admin view and the offer scorer.
export function parseCount(raw) {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (String(raw).trim() === "") return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function crowdCount(record) {
  for (const key of ["competingProposals", "proposalCount", "proposals", "comments"]) {
    const count = parseCount(record?.[key]);
    if (count != null) return count;
  }
  return null;
}

export function competitionFields(record) {
  const count = crowdCount(record);
  return count == null ? {} : { competingProposals: count };
}
