// Advisory reviews are independent of the grading, payment and revision queues.
// Only an owner action can add work. A retry never re-scores a completed draft.
import { sha256Hex } from "./proof.mjs";
import { isRoutineSatReceipt } from "./review.mjs";
import { AUTO_REVIEW } from "./auto-review.mjs";
import { assessNexus } from "./nexus.mjs";
import { isMarketDraft } from "../markets/identity.mjs";

const LEASE_MS = 90000;
const BATCH_SIZE = 3;
const MAX_TRIES = 2;

function isDraft(c) {
  return c.status === "submitted" && typeof c.workResult === "string" && c.workResult.trim().length > 0 &&
    !isRoutineSatReceipt(c);
}

export function nexusBrief(c) {
  return typeof c.reviewBrief === "string" && c.reviewBrief.trim() ? c.reviewBrief : c.boardBrief;
}

// Practice has been stored under two shapes. Neither can enter a model queue.
export function allowsModelReview(c) {
  return !isMarketDraft(c) && !c.prizeProject && !c.practice && c.kind !== "practice" && c.researchKind !== "proximity";
}

function excluded(c) {
  if (!allowsModelReview(c)) return "private";
  const brief = nexusBrief(c);
  if (typeof brief !== "string" || !brief.trim()) return "missing_brief";
  return "";
}

// Do not reconstruct the original assignment from a live catalog, title or draft.
function fingerprint(c) {
  return sha256Hex(JSON.stringify([c.id, c.submissionRevision || 0, c.submittedAt, c.versions?.length || 0, nexusBrief(c), c.workResult]));
}

export function nexusView(c) {
  const row = c.nexusReview;
  const archived = ["accepted", "rejected"].includes(c.status);
  if (!archived && !isDraft(c)) return undefined;
  if (archived && (row?.state !== "complete" || excluded(c) || row.hash !== fingerprint(c))) return undefined;
  const skip = excluded(c);
  if (skip) return { state: skip };
  if (!row || row.hash !== fingerprint(c)) return { state: "pending" };
  if (row.state === "complete") {
    const { score, fit, evidence, clarity, model, reason, next, recommendation, at } = row;
    return { state: "complete", score, fit, evidence, clarity, model, reason, next, recommendation, at };
  }
  return { state: row.state };
}

export function nexusStatus(claims) {
  const totals = { threshold: AUTO_REVIEW.disagreeBy, queued: 0, total: 0, complete: 0, pending: 0, running: 0, unavailable: 0, restricted: 0, private: 0, missing_brief: 0,
    disagreements: 0, comparable: 0, reportedUSD: 0, priced: 0, models: {} };
  for (const c of claims) {
    if (!isDraft(c)) continue;
    const row = nexusView(c);
    totals.total++;
    totals[row.state]++;
    if (row.state === "pending" && c.nexusReview?.state === "pending" && c.nexusReview.hash === fingerprint(c)) totals.queued++;
    if (row.state !== "complete") continue;
    if (Number.isFinite(c.grade?.score)) {
      totals.comparable++;
      if (Math.abs(row.score - c.grade.score) >= AUTO_REVIEW.disagreeBy) totals.disagreements++;
    }
    const model = row.model;
    if (typeof model === "string" && !Object.hasOwn(Object.prototype, model)) {
      totals.models[model] = (totals.models[model] || 0) + 1;
    }
    if (Number.isFinite(c.nexusReview.costUSD)) {
      totals.reportedUSD += c.nexusReview.costUSD;
      totals.priced++;
    }
  }
  return totals;
}

export function enqueueNexus(claims, now) {
  for (const c of claims) {
    if (!isDraft(c) || excluded(c)) continue;
    const current = nexusView(c);
    if (current.state === "complete" || current.state === "restricted") continue;
    if (current.state === "running" || (current.state === "pending" && c.nexusReview?.hash === fingerprint(c))) continue;
    c.nexusReview = { state: "pending", at: now, hash: fingerprint(c), tries: 0, after: now };
  }
  return nexusStatus(claims);
}

// Claim a bounded batch atomically. Network I/O happens outside the book lock.
export function reserveNexus(claims, now) {
  const tasks = [];
  let wakeAt = 0;
  for (const c of claims) {
    const row = c.nexusReview;
    if (!row || !isDraft(c) || !["pending", "running"].includes(row.state)) continue;
    if (excluded(c) || row.hash !== fingerprint(c)) {
      delete c.nexusReview;
      continue;
    }
    if (row.after <= now && row.tries >= MAX_TRIES) {
      c.nexusReview = { state: "unavailable", at: now, hash: row.hash };
      continue;
    }
    if (row.after <= now && tasks.length < BATCH_SIZE) {
      Object.assign(row, { state: "running", at: now, lease: crypto.randomUUID(), tries: row.tries + 1, after: now + LEASE_MS });
      tasks.push({ id: c.id, lease: row.lease, retry: row.tries > 1, brief: nexusBrief(c), draft: c.workResult });
    }
    wakeAt = wakeAt ? Math.min(wakeAt, row.after) : row.after;
  }
  return { tasks, wakeAt };
}

export function finishNexus(claims, { id, lease, result, failure, now }) {
  const c = claims.find(r => r.id === id);
  const row = c?.nexusReview;
  if (!row || row.state !== "running" || row.lease !== lease) return false;
  if (!isDraft(c) || excluded(c) || row.hash !== fingerprint(c)) {
    delete c.nexusReview;
    return false;
  }
  if (result) {
    c.nexusReview = { ...result, hash: row.hash, at: now, state: "complete" };
  } else if (failure === "retry" && row.tries < MAX_TRIES) {
    c.nexusReview = { state: "pending", hash: row.hash, at: now, tries: row.tries, after: now + 12000 };
  } else {
    c.nexusReview = { state: failure === "restricted" ? "restricted" : "unavailable", at: now, hash: row.hash };
  }
  return true;
}

export async function runNexusBatch(book, env, schedule, clock = Date.now) {
  const { tasks, wakeAt } = await book.reserveNexus({ now: clock() });
  if (!tasks.length) {
    if (wakeAt) await schedule(wakeAt);
    return;
  }
  await Promise.all(tasks.map(async ({ id, lease, brief, draft, retry }) => {
    let result, failure;
    try {
      result = await assessNexus({ brief, draft, retry }, env, env.GUILD_FETCH || fetch);
    } catch (err) {
      failure = err.message === "Redact private details before review" ? "restricted"
        : /^(Nexus HTTP (408|429|5\d\d)|Nexus request failed|Nexus request timed out|Invalid Nexus response)$/.test(err.message)
          ? "retry" : "unavailable";
    }
    await book.finishNexus({ id, lease, result, failure, now: clock() });
  }));
  // A final empty pass finds deferred retries or lets this alarm stop.
  await schedule(clock() + 500);
}
