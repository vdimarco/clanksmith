// A real internal deliverable, separate from the GitHub catalog, collector
// and payout ledger. Only the owner can request it, once per brief version.
const id = "internal-fairgame-backup-coordination-v1";
const windowMs = 30 * 60000;
const routePattern = /^[a-f0-9]{64}$/;

export function isMaintenance(row) {
  return (row?.sourceJobId || row?.id) === id;
}

// Recovery can only finish the same undelivered, unexpired assignment.
// Never make a new offer or re-run a completed or rejected draft.
export function canShorten(claim, now) {
  return isMaintenance(claim) && claim.automatic && claim.railwayWorker && claim.status === "failed" &&
    claim.failReason === "model:over_length" && claim.failedAt > 0 && !claim.workResult &&
    !claim.submittedAt && !claim.compactAttemptAt && claim.expiresAt > now && !!claim.reviewBrief;
}

export function planStatus(state, route, now, request = false) {
  if (!routePattern.test(route || "")) return null;
  const claim = state.claims.find(isMaintenance);
  if (claim) return { state: claim.status, claimId: claim.id,
    ...(canShorten(claim, now) ? { compact: claim.compactRequestedAt ? "requested" : "available", expiresAt: claim.expiresAt } : {}) };
  let pending = state.settings.feedPlan;
  if (pending?.route !== route || !Number.isSafeInteger(pending.at) || pending.at > now || now >= pending.at + windowMs) {
    if (!request) return { state: "available" };
    pending = state.settings.feedPlan = { at: now, route };
  }
  return { state: "queued", expiresAt: pending.at + windowMs };
}

export function maintenanceOffer(state, route, now) {
  const plan = planStatus(state, route, now);
  if (plan?.state !== "queued") return null;
  return {
    id, title: "Clanksmith internal · Fair Game backup coordination (unpaid)",
    validUntil: plan.expiresAt, draftCompatible: true, testMode: "local", open: true,
    workBrief: [
      "Write a private design proposal and regression test plan for Clanksmith maintainers. This is an unpaid internal engineering task.",
      "Fair Game has seen scheduled scan starts about 50 minutes apart. Guild uses a primary scan for 45 minutes from collection start even if it has zero offers.",
      "At age 30 minutes a cron tick or an idle Railway poll can prepare a separate standby with its own 45-minute lifetime. A backup costs up to 14 public reads. A failed read must never extend evidence.",
      "Problem to solve: the in-process lock is local to one isolate. The shared 30-minute retry marker in eventually consistent KV can be invisible to a second region. Both may start the same backup.",
      "Propose the smallest change to serialize permission to read across regions using Guild's existing single Durable Object. Keep network reads outside the critical section, keep polls nonblocking and preserve the primary's precedence.",
      "Describe the decision state, a crashed holder, a late completion, and a rate limit with a 60-minute retry. Explain the availability trade-off.",
      "Give numbered local regression cases using a fake clock, two callers, delayed KV and a fake read counter. Include exact expected calls and offer visibility at 30 and 45 minutes, a newer empty primary, and failed reads. Include one control and a rollout signal.",
      "Use only this brief. No external actions or implementation. Label proposed checks as unexecuted.",
    ].join("\n"),
  };
}
