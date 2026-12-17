import { qualify } from "./qualify.mjs";
import { deskCall } from "../guild.mjs";
import { due, retryInterval, ttl } from "./coordination.mjs";
import { collectBackupScout } from "./probe.mjs";
import { validGuildWorkerId } from "../guild/delivery.mjs";
import { sameSecret } from "../x/sign.mjs";

const digestPattern = /^[a-f0-9]{64}$/;
const feedKey = "guild:fairgame:batch:v1";
const fallbackKey = "guild:fairgame:fallback:v1";
const failureKey = "guild:fairgame:backup-failure:v1";
const retryKey = "guild:fairgame:retry:v1";
const retrying = new Set();
const receiptKey = "guild:fairgame:poll:v1";
const configured = env => digestPattern.test(env.FAIRGAME_ROUTE || "") &&
  digestPattern.test(env.FAIRGAME_SOURCE_HASH || "") && !!env.GUILD;

export async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}

export async function authorizedScout(env, token) {
  return configured(env) && /^fg_[0-9a-f]{64}$/.test(token) &&
    await sameSecret(await digest(token), env.FAIRGAME_SOURCE_HASH);
}

export async function backupCoolingDown(env, now) {
  const failure = await stored(env, failureKey);
  return failure?.reason === "limited" && failure.retryAt > now;
}

async function stored(env, key) {
  const text = await env.GUILD.get(key);
  const record = text && JSON.parse(text);
  return record?.route === env.FAIRGAME_ROUTE ? record : null;
}

// Separate KV keys keep an in-flight backup from replacing a newer Actions
// scan. Only refresh checks see a prefetched backup before the primary expires.
// A fresh primary with zero candidates is still authoritative.
async function latest(env, now, includeStandby = false) {
  const primary = await stored(env, feedKey);
  if (!includeStandby && primary && primary.at + ttl > now) return primary;
  const backup = await stored(env, fallbackKey);
  return backup && (!primary || backup.at > primary.at) ? backup : primary;
}

function coordinate(env, action, at, now, options) {
  return deskCall(env, "coordinateFeed", { route: env.FAIRGAME_ROUTE, action, at, now, ...options });
}

async function backupFailed(env, at, grant, now, reason, reset = 0) {
  // One shared cooldown for cron and idle polls. Do not touch either scan.
  const retryAt = Math.max(at + retryInterval, reset);
  if (!await coordinate(env, "fail", at, now, { grant, retryAt })) return;
  await env.GUILD.put(failureKey, JSON.stringify({ route: env.FAIRGAME_ROUTE, at, reason, retryAt }),
    { expirationTtl: 86400 });
}

export async function refreshFairGame(env, { request = fetch, clock = Date.now, idlePoll = false } = {}) {
  if (!configured(env) || typeof env.AI?.run !== "function") return null;
  const at = clock();
  const route = env.FAIRGAME_ROUTE;
  if (retrying.has(route)) return null;
  retrying.add(route);
  try {
    const batch = await latest(env, at, true);
    if (!due(batch, at, idlePoll)) return null;
    const [failure, last] = await Promise.all([stored(env, failureKey), stored(env, retryKey)]);
    if (failure?.retryAt > at) return null;
    // Share the marker across poll and cron attempts. A completed scan already
    // observes the age limits above, including cron's minute precision.
    if (last && (!Number.isSafeInteger(last.at) || (last.at !== batch?.at && at - last.at < retryInterval))) return null;
    // KV is a cheap hint. Different regions can miss each other's writes.
    // Only the desk can issue permission, persisted before the first read.
    const grant = await coordinate(env, "reserve", at, clock(), { idlePoll });
    if (!grant) return null;
    await env.GUILD.put(retryKey, JSON.stringify({ route, at }), { expirationTtl: 3600 });
    if (!due(await latest(env, at, true), at, idlePoll) || clock() >= at + retryInterval) return null;
    // Leave time for the model check within the poll's background work.
    const read = await collectBackupScout(request, at, idlePoll ? 12000 : 20000, clock);
    if (!read.ok) {
      await backupFailed(env, at, grant, clock(), read.reason, read.retryAt);
      throw new Error("GitHub backup unavailable.");
    }
    const result = await saveSnapshot(env, { at, ...read.snapshot }, clock(), true, idlePoll, grant, clock);
    if (result.error && result.error !== "superseded")
      await backupFailed(env, at, grant, clock(), result.error === "review_unavailable" ? result.error : "unavailable");
    return result;
  } finally {
    retrying.delete(route);
  }
}

// An idle poll can prepare a standby once a primary reaches 30 minutes, but
// only cron can refresh a backup that is still within its 45-minute window.
export async function retryExpiredFeed(env, feed, { request = fetch, clock = Date.now } = {}) {
  if (!Number.isSafeInteger(feed?.at) || feed.at < 0 ||
      (feed.at && clock() - feed.at < (feed.fallback ? ttl : retryInterval))) return null;
  return refreshFairGame(env, { request, clock, idlePoll: true });
}

function active(batch, now) {
  if (!batch || !(batch.at <= now && now < batch.at + ttl) || !Array.isArray(batch.offers)) return [];
  return batch.offers.filter(offer => offer.evidenceUntil > now && offer.validUntil > now && offer.draftCompatible === true);
}

// Only a fresh snapshot from the production collector can replace the previous
// batch. Never append to the shared leads catalog or consume a member slot here.
export function acceptSnapshot(env, input, now) {
  return saveSnapshot(env, input, now, false);
}

async function saveSnapshot(env, input, now, fallback, idlePoll = false, grant, clock) {
  if (!configured(env)) return { error: "disabled" };
  const { at, scanned, candidates } = input || {};
  if (!Number.isSafeInteger(at) || at > now + 30000 || now - at > 10 * 60000 ||
      !Number.isInteger(scanned) || scanned < 0 || scanned > 100 || !Array.isArray(candidates) ||
      candidates.length > 4 || candidates.length > scanned) return { error: "invalid_snapshot" };
  const dropped = Object.fromEntries(["listing", "payer", "changed", "competition", "budget"].map(key => [key, input.dropped?.[key]]));
  if (!Object.values(dropped).every(n => Number.isInteger(n) && n >= 0) ||
    Object.values(dropped).reduce((sum, n) => sum + n, candidates.length) !== scanned)
    return { error: "invalid_counts" };
  // An explicit manual check exercises the same deployed model and parser
  // but can never write, refresh, or displace a real offer.
  if (input.verifyOnly === true) {
    const check = await qualify(env, candidates, now);
    return { ok: true, verifyOnly: true, reviewed: check.reviewed, qualified: check.offers.length, rejected: check.rejected };
  }
  const prior = await latest(env, now, fallback);
  if (prior?.at >= at || (fallback && !due(prior, at, idlePoll))) return { error: "superseded" };
  const fingerprint = await digest("behavior-brief-v2:" + JSON.stringify(candidates));
  // Unchanged, freshly rechecked public evidence need not incur another model
  // call every scan. Transient errors are retried on the next refresh.
  const reuse = prior?.fingerprint === fingerprint && now - prior.checkedAt < 6 * 3600000 &&
    prior.offers.every(offer => offer.evidenceUntil > now) &&
    !prior.stats.rejected.model_unavailable && !prior.stats.rejected.model_invalid;
  const result = reuse ? { offers: prior.offers, rejected: prior.stats.rejected, reviewed: 0 }
    : await qualify(env, candidates, now);
  if (fallback && (result.rejected.model_unavailable || result.rejected.model_invalid))
    return { error: "review_unavailable" };
  const current = await latest(env, now, fallback);
  if (current?.at >= at || (fallback && !due(current, at, idlePoll))) return { error: "superseded" };
  // The collector starts its clock before reading GitHub. Neither transport
  // latency nor a cached verdict may make an issue outlive its evidence.
  const offers = result.offers.map(offer => ({
    ...offer, validUntil: Math.min(offer.evidenceUntil, at + ttl, reuse ? Infinity : offer.validUntil),
  }));
  const stats = { ...(fallback ? { fallback: true } : {}), scanned, dropped, candidates: candidates.length, reviewed: result.reviewed,
    qualified: result.offers.length, rejected: result.rejected, cached: Boolean(reuse && candidates.length) };
  const authorized = fallback ? await coordinate(env, "complete", at, clock(), { grant })
    : await coordinate(env, "primary", at, now);
  if (!authorized) return { error: "superseded" };
  await env.GUILD.put(fallback ? fallbackKey : feedKey, JSON.stringify({
    route: env.FAIRGAME_ROUTE, at, checkedAt: reuse ? prior.checkedAt : now,
    offers, fingerprint, stats,
  }), { expirationTtl: 86400 });
  return { ok: true, ...stats };
}

// The destination is independent of catalog and KV availability.
export async function matchesWorkerRoute(env, memberId, workerId) {
  return Boolean(memberId && validGuildWorkerId(workerId) && digestPattern.test(env.FAIRGAME_ROUTE || "") &&
    await digest("fairgame:v1:" + memberId + ":" + workerId) === env.FAIRGAME_ROUTE);
}

export async function privateFeed(env, memberId, workerId, now) {
  if (!configured(env) || !await matchesWorkerRoute(env, memberId, workerId)) return null;
  const batch = await latest(env, now);
  return { at: batch?.at || 0, offers: active(batch, now), fallback: batch?.stats?.fallback === true };
}

// Record first contact per scan and any delivery. This is diagnostic only.
export async function recordPoll(env, feed, result, limit, now) {
  const assigned = result.state === "assigned" && result.fairGame === true;
  const last = await stored(env, receiptKey);
  if (!assigned && last?.scanAt === feed.at && last.limit === limit && now - last.at < 15 * 60000) return;
  await env.GUILD.put(receiptKey, JSON.stringify({
    route: env.FAIRGAME_ROUTE, at: now, scanAt: feed.at, limit, offered: feed.offers.length,
    state: result.state, reason: result.reason, lastAssignment: assigned ? now : last?.lastAssignment || null,
  }), { expirationTtl: 86400 });
}

export async function feedStatus(env, now) {
  if (!configured(env)) return { enabled: false };
  const [batch, receipt, failure] = await Promise.all([latest(env, now), stored(env, receiptKey), stored(env, failureKey)]);
  const { route, ...poll } = receipt || {};
  return { enabled: true, at: batch?.at || null, stats: batch?.stats || null,
    backupFailure: failure && (!batch || failure.at > batch.at)
      ? { at: failure.at, reason: failure.reason, retryAt: failure.retryAt } : null,
    expiresAt: batch ? batch.at + ttl : null, poll: receipt ? poll : null,
    offers: active(batch, now).map(({ title, programUrl }) => ({ title, programUrl })) };
}
