// Only timestamps and one short-lived permission live in the Guild desk.
// Public reads and model calls always happen outside the book transaction.
export const retryInterval = 30 * 60000;
export const ttl = 45 * 60000;

export function due(batch, now, idlePoll = false) {
  if (!batch) return true;
  if (!batch.stats?.fallback) return now - batch.at >= retryInterval;
  if (idlePoll) return now - batch.at >= ttl;
  // A successful standby can be refreshed on the next half-hour cron tick.
  return Math.floor(now / 60000) - Math.floor(batch.at / 60000) >= 30;
}

export function coordinateFeed(settings, { route, action, at, now, idlePoll, grant, retryAt }) {
  if (!/^[a-f0-9]{64}$/.test(route) || !Number.isSafeInteger(at) || at < 0 ||
      !Number.isSafeInteger(now) || now < 0) return false;
  const gate = settings.feedGate?.route === route ? settings.feedGate : { route };
  if (action === "primary") {
    if (at <= gate.primaryAt) return false;
    gate.primaryAt = at;
    settings.feedGate = gate;
    return true;
  }
  if (action === "reserve") {
    if (gate.retryAt > now || now < at || now >= at + retryInterval ||
        (gate.primaryAt != null && !due({ at: gate.primaryAt }, now)) ||
        (gate.backupAt != null && !due({ at: gate.backupAt, stats: { fallback: true } }, now, idlePoll))) return false;
    gate.grant = { id: crypto.randomUUID(), at, primaryAt: gate.primaryAt };
    gate.retryAt = at + retryInterval;
    settings.feedGate = gate;
    return gate.grant.id;
  }
  if (!gate.grant || gate.grant.id !== grant || gate.grant.at !== at ||
      now < at || now >= gate.retryAt || !["fail", "complete"].includes(action)) return false;
  const samePrimary = gate.primaryAt === gate.grant.primaryAt;
  delete gate.grant;
  if (action === "fail") {
    if (Number.isSafeInteger(retryAt)) gate.retryAt = Math.max(gate.retryAt, retryAt);
    return true;
  }
  if (!samePrimary) return false;
  gate.backupAt = at;
  delete gate.retryAt;
  return true;
}

// A different region can still see a previous KV value. Prevent an older
// offer from starting a claim once the desk knows a newer scan won.
export function currentFeed(gate, scan, now) {
  if (!scan || gate?.route !== scan.route) return true;
  if (gate.primaryAt != null && gate.primaryAt + ttl > now)
    return !scan.fallback && scan.at >= gate.primaryAt;
  return scan.at >= Math.max(gate.primaryAt ?? 0, gate.backupAt ?? 0);
}
