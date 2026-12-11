// Dedupe, hourly cap, and the human review list.
// The Durable Object passes its storage. Tests pass an in-memory storage with the same methods.

export const HOURLY_REPLY_LIMIT = 30;
export const DAILY_POST_LIMIT = 30;
export const POST_WINDOW_MS = 24 * 60 * 60 * 1000;
export const POST_DEDUPE_MS = 7 * 24 * 60 * 60 * 1000;
const POST_PENDING_MS = 2 * 60 * 1000;
const REVIEW_LIMIT = 50;

function hourKey(now) {
  return "hour:" + Math.floor(Number(now) / 3_600_000);
}

async function transact(storage, run) {
  if (typeof storage.transaction === "function") return storage.transaction((tx) => run(tx));
  return run(storage);
}

export async function claimReply(storage, { id, now, limit = HOURLY_REPLY_LIMIT }) {
  return transact(storage, async (tx) => {
    const seenKey = "seen:" + id;
    if (await tx.get(seenKey)) return { ok: false, reason: "duplicate" };
    const bucket = hourKey(now);
    const count = Number(await tx.get(bucket) || 0);
    if (count >= limit) return { ok: false, reason: "rate" };
    await tx.put(seenKey, { now, bucket, counted: true });
    await tx.put(bucket, count + 1);
    return { ok: true };
  });
}

export async function releaseClaim(storage, id) {
  return transact(storage, async (tx) => {
    const seenKey = "seen:" + id;
    const seen = await tx.get(seenKey);
    if (!seen) return;
    await tx.delete(seenKey);
    if (seen.counted && seen.bucket) {
      const count = Number(await tx.get(seen.bucket) || 0);
      await tx.put(seen.bucket, Math.max(0, count - 1));
    }
  });
}

export async function remember(storage, { id, now }) {
  return transact(storage, async (tx) => {
    const seenKey = "seen:" + id;
    if (await tx.get(seenKey)) return { fresh: false };
    await tx.put(seenKey, { now, counted: false });
    return { fresh: true };
  });
}

export async function addReview(storage, item) {
  return transact(storage, async (tx) => {
    const items = (await tx.get("reviews")) || [];
    if (items.some((row) => row.id === item.id && row.reason === item.reason)) return;
    const text = String(item.text || "").slice(0, 500);
    const next = [{ ...item, text }, ...items].slice(0, REVIEW_LIMIT);
    await tx.put("reviews", next);
  });
}

export async function listReviews(storage) {
  const items = (await storage.get("reviews")) || [];
  return items.map((item) => ({ ...item }));
}

export async function readListing(storage, sourcePostId) {
  const row = await storage.get("listing:" + sourcePostId);
  return row ? { ...row } : null;
}

export async function storeListing(storage, record) {
  return transact(storage, async (tx) => {
    const key = "listing:" + record.sourcePostId;
    const existing = await tx.get(key);
    if (existing?.jobId) return { record: { ...existing }, replayed: true };
    const saved = { ...record };
    await tx.put(key, saved);
    return { record: saved, replayed: false };
  });
}

export async function readBoardJob(storage, sourcePostId) {
  const row = await storage.get("boardjob:" + sourcePostId);
  return row ? { ...row } : null;
}

export async function listBoardJobs(storage) {
  const listed = await storage.list({ prefix: "boardjob:" });
  return [...listed.values()].map((row) => ({ ...row }));
}

export async function allowSubmit(storage, key, now, limit = 5) {
  const hour = Math.floor(Number(now) / 3_600_000);
  return transact(storage, async (tx) => {
    const bucket = "rate:" + hour + ":" + key;
    const count = Number(await tx.get(bucket) || 0);
    if (count >= limit) return false;
    await tx.put(bucket, count + 1);
    return true;
  });
}

export async function readSubmission(storage, id) {
  const row = await storage.get("submission:" + id);
  return row ? { ...row } : null;
}

async function writeSubmission(tx, record) {
  await tx.put("submission:" + record.id, record);
  const index = (await tx.get("submission-index")) || [];
  if (!index.includes(record.id)) await tx.put("submission-index", [record.id, ...index].slice(0, 200));
}

export function reserveSubmission(storage, { record, key, rateKey, now }) {
  return transact(storage, async tx => {
    if (key) {
      const prior = await readSubmissionKey(tx, key);
      if (prior) {
        // The provider keeps idempotency keys for 24 hours. Retain a margin for a slow request.
        const age = now - Date.parse(prior.createdAt);
        const retryable = /^(pending-forward|mail-error|mail-429|mail-5[0-9]{2})$/.test(prior.forwardReason);
        if (!prior.mail || !retryable || age < 0 || age >= 23 * 3_600_000 || now < prior.forwardLeaseUntil)
          return { ok: true, prior };
        prior.forwardLeaseUntil = now + 60_000;
        await tx.put("submission:" + prior.id, prior);
        return { ok: true, resume: prior };
      }
    }
    const bucket = "rate:" + Math.floor(Number(now) / 3_600_000) + ":" + rateKey;
    const count = Number(await tx.get(bucket) || 0);
    if (count >= 5) return { ok: false };
    await tx.put(bucket, count + 1);
    await writeSubmission(tx, record);
    if (key) await storeSubmissionKey(tx, key, record.id);
    return { ok: true };
  });
}

export function storeSubmission(storage, record) {
  return transact(storage, async tx => {
    const previous = await readSubmission(tx, record.id);
    if (previous?.status === "forwarded") return;
    if (previous?.forwardLeaseUntil > record.forwardLeaseUntil && record.status !== "forwarded") return;
    await writeSubmission(tx, record);
  });
}

export async function listSubmissionIds(storage) {
  return (await storage.get("submission-index")) || [];
}

export async function readSubmissionKey(storage, key) {
  const id = await storage.get("submit-key:" + key);
  if (!id) return null;
  return readSubmission(storage, id);
}

export async function storeSubmissionKey(storage, key, id) {
  await storage.put("submit-key:" + key, id);
}

export async function storeBoardJob(storage, job) {
  return transact(storage, async (tx) => {
    const key = "boardjob:" + job.sourcePostId;
    const existing = await tx.get(key);
    if (existing?.id) return { job: { ...existing }, replayed: true };
    const saved = { ...job };
    await tx.put(key, saved);
    return { job: saved, replayed: false };
  });
}

function outboundKey(key) {
  return "out:dedupe:" + key;
}

// One slot in a rolling 24h window, and one record so the same key or text is not posted twice in 7 days.
export async function reserveOutbound(storage, { key, now, limit = DAILY_POST_LIMIT } = {}) {
  return transact(storage, async (tx) => {
    const at = Number(now);
    const dedupeKey = outboundKey(key);
    let existing = await tx.get(dedupeKey);
    if (existing && at - Number(existing.at) >= POST_DEDUPE_MS) {
      await tx.delete(dedupeKey);
      existing = null;
    }
    if (existing && at - Number(existing.at) < POST_DEDUPE_MS) {
      if (existing.id) return { ok: false, reason: "duplicate", id: String(existing.id), url: String(existing.url || "") };
      if (existing.pending && at - Number(existing.at) < POST_PENDING_MS) return { ok: false, reason: "duplicate" };
    }
    let stamps = ((await tx.get("out:stamps")) || []).filter((row) => row && at - Number(row.at) < POST_WINDOW_MS);
    const holding = stamps.some((row) => row.key === key);
    if (!holding && stamps.length >= limit) return { ok: false, reason: "rate" };
    if (!holding) stamps = stamps.concat([{ at, key }]);
    await tx.put("out:stamps", stamps);
    await tx.put(dedupeKey, { at, pending: true });
    return { ok: true };
  });
}

export async function completeOutbound(storage, { key, id, url }) {
  return transact(storage, async (tx) => {
    const dedupeKey = outboundKey(key);
    const existing = await tx.get(dedupeKey);
    await tx.put(dedupeKey, {
      at: Number(existing?.at) || Date.now(),
      id: String(id || ""),
      url: String(url || ""),
      pending: false,
    });
    return { ok: true };
  });
}

export async function releaseOutbound(storage, { key }) {
  return transact(storage, async (tx) => {
    const dedupeKey = outboundKey(key);
    const existing = await tx.get(dedupeKey);
    if (existing?.id) return { ok: true };
    if (existing?.pending) await tx.delete(dedupeKey);
    const stamps = ((await tx.get("out:stamps")) || []).filter((row) => row?.key !== key);
    await tx.put("out:stamps", stamps);
    return { ok: true };
  });
}

function memoryStorage() {
  const map = new Map();
  let tail = Promise.resolve();
  const storage = {
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async put(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { map.delete(key); },
    async list(options = {}) {
      const prefix = options.prefix || "";
      const out = new Map();
      for (const [key, value] of map) {
        if (String(key).startsWith(prefix)) out.set(key, value);
      }
      return out;
    },
    transaction(run) {
      const next = tail.then(() => run(storage));
      tail = next.catch(() => {});
      return next;
    },
  };
  return storage;
}

export function createMemoryInbox() {
  const storage = memoryStorage();
  return {
    claim: (opts) => claimReply(storage, opts),
    release: (id) => releaseClaim(storage, id),
    remember: (opts) => remember(storage, opts),
    review: (item) => addReview(storage, item),
    reviews: () => listReviews(storage),
    getListing: (sourcePostId) => readListing(storage, sourcePostId),
    saveListing: (record) => storeListing(storage, record),
    getBoardJob: (sourcePostId) => readBoardJob(storage, sourcePostId),
    listBoardJobs: () => listBoardJobs(storage),
    saveBoardJob: (job) => storeBoardJob(storage, job),
    reserveSubmission: opts => reserveSubmission(storage, opts),
    allowSubmit: (key, now) => allowSubmit(storage, key, now),
    saveSubmission: (record) => storeSubmission(storage, record),
    getSubmission: (id) => readSubmission(storage, id),
    listSubmissionIds: () => listSubmissionIds(storage),
    getSubmissionKey: (key) => readSubmissionKey(storage, key),
    saveSubmissionKey: (key, id) => storeSubmissionKey(storage, key, id),
    reserveOutbound: (opts) => reserveOutbound(storage, opts),
    completeOutbound: (opts) => completeOutbound(storage, opts),
    releaseOutbound: (opts) => releaseOutbound(storage, opts),
  };
}
