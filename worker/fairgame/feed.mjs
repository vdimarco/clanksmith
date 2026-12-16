import { qualify } from "./qualify.mjs";
import { validGuildWorkerId } from "../guild/delivery.mjs";
import { sameSecret } from "../x/sign.mjs";

const ttl = 45 * 60 * 1000;
const digestPattern = /^[a-f0-9]{64}$/;
const feedKey = "guild:fairgame:batch:v1";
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

async function stored(env, key) {
  const text = await env.GUILD.get(key);
  const record = text && JSON.parse(text);
  return record?.route === env.FAIRGAME_ROUTE ? record : null;
}

function active(batch, now) {
  if (!batch || !(batch.at <= now && now < batch.at + ttl) || !Array.isArray(batch.offers)) return [];
  return batch.offers.filter(offer => offer.validUntil > now && offer.draftCompatible === true);
}

// Only a fresh snapshot from the production collector can replace the previous
// batch. Never append to the shared leads catalog or consume a member slot here.
export async function acceptSnapshot(env, input, now) {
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
  const prior = await stored(env, feedKey);
  if (prior?.at >= at) return { error: "superseded" };
  const fingerprint = await digest(JSON.stringify(candidates));
  // Unchanged, freshly rechecked public evidence need not incur another model
  // call every half hour. Transient errors are retried on the next refresh.
  const reuse = prior?.fingerprint === fingerprint && now - prior.checkedAt < 6 * 3600000 &&
    !prior.stats.rejected.model_unavailable && !prior.stats.rejected.model_invalid;
  const result = reuse ? {
    offers: prior.offers.map(offer => ({ ...offer, validUntil: now + ttl })),
    rejected: prior.stats.rejected, reviewed: 0,
  } : await qualify(env, candidates, now);
  const stats = { scanned, dropped, candidates: candidates.length, reviewed: result.reviewed,
    qualified: result.offers.length, rejected: result.rejected, cached: Boolean(reuse && candidates.length) };
  await env.GUILD.put(feedKey, JSON.stringify({
    route: env.FAIRGAME_ROUTE, at, checkedAt: reuse ? prior.checkedAt : now,
    offers: result.offers, fingerprint, stats,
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
  const batch = await stored(env, feedKey);
  return { at: batch?.at || 0, offers: active(batch, now) };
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
  const [batch, receipt] = await Promise.all([stored(env, feedKey), stored(env, receiptKey)]);
  const { route, ...poll } = receipt || {};
  return { enabled: true, at: batch?.at || null, stats: batch?.stats || null,
    expiresAt: batch ? batch.at + ttl : null, poll: receipt ? poll : null,
    offers: active(batch, now).map(({ title, programUrl }) => ({ title, programUrl })) };
}
