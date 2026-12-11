// The first delivery uses its claim ID so a saved draft can resume after an update.
export function deliveryAttemptId(claim) {
  return claim.attemptId || claim.id;
}

export function validGuildWorkerId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value)
    && value !== "mcp" && value !== "prototype" && !Object.hasOwn(Object.prototype, value);
}

export function deliveryIssue(claim, { workerId, attemptId, requireIdentity }) {
  if (!requireIdentity) return null;
  if (claim.workerId && claim.workerId !== "mcp" && claim.workerId !== workerId) {
    return { ok: false, code: "lease_owned", error: "This assignment is held by another worker." };
  }
  if (attemptId ? attemptId !== deliveryAttemptId(claim) : claim.attemptId && claim.attemptId !== claim.id) {
    return { ok: false, code: "obsolete_attempt", error: "Call next_guild_work to get the current delivery attempt." };
  }
  return null;
}
