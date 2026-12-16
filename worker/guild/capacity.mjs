// Spare capacity is additive. Missing fields read as zero. Nothing here rewrites other member data.
import { isRealSignup } from "./signup-audience.mjs";

export const HEARTBEAT_STALE_MS = 45 * 60 * 1000;
export const HEARTBEAT_MIN_GAP_MS = 60 * 1000;
export const MAX_CONCURRENT_LIMIT = 24;
export const MAX_HOURS_PER_WEEK = 168;

function whole(value, max) {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value > max) return null;
    return value;
  }
  const text = String(value ?? "").trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const parsed = Number(text);
  if (parsed > max) return null;
  return parsed;
}

export function cleanVersion(value) {
  const text = String(value ?? "").trim();
  return /^[A-Za-z0-9._+-]{1,40}$/.test(text) ? text : "";
}

export function parseCapacityInput(input = {}) {
  const maxConcurrent = whole(input.maxConcurrent ?? input.max_concurrent, MAX_CONCURRENT_LIMIT);
  const hoursPerWeek = whole(input.hoursPerWeek ?? input.hours_per_week, MAX_HOURS_PER_WEEK);
  if (maxConcurrent == null) return { ok: false, error: "Max concurrent jobs is a whole number from 0 to 24." };
  if (hoursPerWeek == null) return { ok: false, error: "Weekly hours are a whole number from 0 to 168." };
  return { ok: true, value: { maxConcurrent, hoursPerWeek } };
}

export function isActiveClaim(claim, now) {
  if (!claim || claim.status !== "open") return false;
  const expires = Number(claim.expiresAt);
  if (Number.isFinite(expires) && expires > 0 && expires <= now) return false;
  return true;
}

export function activeClaimCount(claims, memberId, now) {
  let count = 0;
  for (const claim of claims || []) {
    if (claim?.memberId !== memberId) continue;
    if (isActiveClaim(claim, now)) count += 1;
  }
  return count;
}

export function deriveAgentState(member, activeClaims) {
  if (activeClaims > 0) return "busy";
  const seen = Math.max(
    Number(member?.lastWorkPoll) || 0,
    Number(member?.lastMcpRequest) || 0,
    Number(member?.lastMcpCheckin) || 0,
    Number(member?.lastPairedWorkPoll) || 0,
  );
  if (seen > 0) return "idle";
  return "unknown";
}

function storedOffer(member) {
  const offer = member?.capacityOffer;
  if (!offer || typeof offer !== "object" || Array.isArray(offer)) return null;
  const maxConcurrent = whole(offer.maxConcurrent, MAX_CONCURRENT_LIMIT);
  if (maxConcurrent == null) return null;
  const hoursPerWeek = whole(offer.hoursPerWeek, MAX_HOURS_PER_WEEK) ?? 0;
  return { maxConcurrent, hoursPerWeek };
}

// A missing offer preserves the original daily allowance. Explicit zero is
// a limit on new assignments, even for a member with continuous work enabled.
export function capacityFull(member, claims, now) {
  const offer = storedOffer(member);
  return offer !== null && activeClaimCount(claims, member.id, now) >= offer.maxConcurrent;
}

export function capacityForMember(member, claims, now) {
  const at = Number(now) || 0;
  const offer = storedOffer(member);
  const maxConcurrent = offer ? offer.maxConcurrent : 0;
  const hoursPerWeek = offer ? offer.hoursPerWeek : 0;
  const activeClaims = activeClaimCount(claims, member?.id, at);
  const beat = member?.doctorHeartbeat;
  const seen = Number(beat?.at) || 0;
  const age = seen > 0 ? at - seen : null;
  const online = seen > 0 && age != null && age >= 0 && age < HEARTBEAT_STALE_MS;
  const storedState = beat?.state === "idle" || beat?.state === "busy" || beat?.state === "unknown" ? beat.state : "";
  return {
    maxConcurrent,
    hoursPerWeek,
    openSlots: Math.max(0, maxConcurrent - activeClaims),
    activeClaims,
    set: Boolean(offer),
    lastSeen: seen || null,
    online,
    stale: seen > 0 && !online,
    agentState: deriveAgentState(member, activeClaims),
    reportedState: storedState,
    version: cleanVersion(beat?.version),
  };
}

export function sumCapacity(rows) {
  let openSlots = 0;
  let onlineMembers = 0;
  let hoursPerWeek = 0;
  for (const row of rows || []) {
    openSlots += Number(row?.openSlots) || 0;
    hoursPerWeek += Number(row?.hoursPerWeek) || 0;
    if (row?.online) onlineMembers += 1;
  }
  return { openSlots, onlineMembers, hoursPerWeek };
}

export function guildCapacitySummary(members) {
  const rows = (members || []).filter(isRealSignup).map((member) => member.capacity || {});
  return {
    ...sumCapacity(rows),
    members: rows.length,
    staleAfterMs: HEARTBEAT_STALE_MS,
    filter: "real",
  };
}
