// Reserved across the public claim API, the private desk and persisted reviews.
// Keep the hold even if a projection drops the explicit market flag.
export function isMarketDraft(row) {
  if (typeof row === "string") return /^(?:draft-)?market-/i.test(row);
  return Boolean(row && (row.marketDraft || [row.sourceJobId, row.jobId, row.id].some(
    value => typeof value === "string" && /^(?:draft-)?market-/i.test(value))));
}
