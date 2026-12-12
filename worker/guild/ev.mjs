// Read-only expected value of a guild claim, in USD.
// ev = amount * (grade / 100) * payerScore * stageFactor.
// A missing payer score uses DEFAULT_PAYER_SCORE. Stablecoins count at face value.
// CAD uses the board rate. Crypto with no dollar rate stays unpriced.
// A pay line that says "up to" or "maximum" is a program cap. Lead import stores
// that figure on the job amount, and a proposal draft leaves its own amount empty.
// Scout text often drops those words ("$250,000 pool", "$250K", "$3,000"). Any
// amount on a lead job is still a cap, unless the pay line is an explicit posted
// reward for that work. The cap is reported as maxReward and is not the ev amount.
// With only a cap, ev uses the program's median posted reward when one exists,
// otherwise 0. The median is built only from posted rewards, never from caps.
// Nothing here changes a grade, a status, or a payout.

import { CAD_TO_USD } from "../x/rank.mjs";
import { payerOf, quotedBounty } from "./bounty.mjs";

export const DEFAULT_PAYER_SCORE = 0.5;
export const STAGE_FACTOR = Object.freeze({ open: 0.2, submitted: 0.5, accepted: 0.8 });
export const USD_RATE = Object.freeze({
  USD: 1,
  USDC: 1,
  USDT: 1,
  DAI: 1,
  CAD: CAD_TO_USD,
});

function roundUsd(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

const CAP_PHRASE = /\b(?:up\s+to|max(?:imum)?)\b/i;

function isLeadRecord(record) {
  return /^(?:draft-)?lead-/.test(String(record?.id || ""));
}

function isPostedRewardLine(record) {
  return /posted reward/i.test(String(record?.payLine || ""));
}

function rewardReading(record) {
  if (!record || typeof record !== "object") return { postedUsd: null, maxReward: null, currency: null };
  const price = quotedBounty(record);
  const amount = Number(price?.amount);
  const currency = price?.currency ? String(price.currency).toUpperCase() : null;
  const finite = Number.isFinite(amount) && amount > 0;
  const line = String(record.payLine || "");
  if (finite && CAP_PHRASE.test(line)) return { postedUsd: null, maxReward: amount, currency };
  const rate = USD_RATE[currency || ""];
  if (!finite || rate == null) return { postedUsd: null, maxReward: null, currency: null };
  if (isLeadRecord(record) && !isPostedRewardLine(record)) return { postedUsd: null, maxReward: amount, currency };
  return { postedUsd: amount * rate, maxReward: null, currency };
}

function amountSource(kind, record) {
  if (kind !== "claim" && kind !== "job") return kind;
  const line = String(record?.payLine || "").replace(/\s+/g, " ").trim();
  if (!line) return kind;
  return (kind + ":" + line).slice(0, 96);
}

function linkedJob(claim, jobs) {
  const ids = new Set();
  for (const value of [claim?.sourceJobId, claim?.jobId]) {
    const id = String(value || "");
    if (!id) continue;
    ids.add(id);
    ids.add(id.replace(/^draft-/, ""));
  }
  if (!ids.size) return null;
  return (jobs || []).find((job) => ids.has(String(job?.id || ""))) || null;
}

function programKey(record, job) {
  const payer = String(record?.payer || job?.payer || payerOf(record) || payerOf(job) || "").trim().toLowerCase();
  if (payer) return "payer:" + payer;
  const program = String(job?.programUrl || record?.programUrl || "").trim().toLowerCase().replace(/\/+$/, "");
  return program ? "program:" + program : "";
}

function payerFactor(claim, job) {
  const raw = claim?.payerScore != null && claim.payerScore !== "" ? claim.payerScore : job?.payerScore;
  if (raw == null || raw === "") return DEFAULT_PAYER_SCORE;
  const score = Number(raw);
  if (!Number.isFinite(score) || score < 0) return DEFAULT_PAYER_SCORE;
  return score;
}

function gradeScore(claim) {
  const score = Number(claim?.grade?.score);
  if (!Number.isFinite(score)) return 0;
  if (score < 0) return 0;
  if (score > 100) return 100;
  return score;
}

function gradeRank(claim) {
  const score = Number(claim?.grade?.score);
  return Number.isFinite(score) ? score : -1;
}

function median(values) {
  if (!values?.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function expectedUsd(amount, claim, job) {
  const stage = STAGE_FACTOR[claim?.status] || 0;
  return roundUsd(amount * (gradeScore(claim) / 100) * payerFactor(claim, job) * stage);
}

function rewardPool(claims, jobs) {
  const rows = Array.isArray(claims) ? claims : [];
  const catalog = Array.isArray(jobs) ? jobs : [];
  const links = rows.map((claim) => linkedJob(claim, catalog));
  const pool = new Map();
  const add = (key, usd) => {
    if (!key || usd == null) return;
    const list = pool.get(key);
    if (list) list.push(usd);
    else pool.set(key, [usd]);
  };
  const covered = new Set();
  rows.forEach((claim, index) => {
    const usd = rewardReading(claim).postedUsd;
    if (usd == null) return;
    const job = links[index];
    add(programKey(claim, job), usd);
    if (job?.id) covered.add(String(job.id));
  });
  for (const job of catalog) {
    if (!job?.id || covered.has(String(job.id))) continue;
    const usd = rewardReading(job).postedUsd;
    if (usd == null) continue;
    add(programKey(job, job), usd);
  }
  return { links, pool };
}

function pricedAmount(record, job, pool) {
  const own = rewardReading(record);
  const fromJob = job ? rewardReading(job) : null;
  let amount = own.postedUsd;
  let evAmountSource = amount != null ? amountSource("claim", record) : "";
  let maxReward = own.maxReward;
  let maxCurrency = own.maxReward != null ? own.currency : null;
  if (amount == null && maxReward == null && fromJob) {
    if (fromJob.postedUsd != null) {
      amount = fromJob.postedUsd;
      evAmountSource = amountSource("job", job);
    } else if (fromJob.maxReward != null) {
      maxReward = fromJob.maxReward;
      maxCurrency = fromJob.currency;
    }
  }
  let evBasis = "priced";
  if (amount == null) {
    const typical = median(pool.get(programKey(record, job)));
    if (maxReward != null) {
      amount = typical == null ? 0 : typical;
      evBasis = "program_max";
      evAmountSource = typical == null ? "unpriced" : "program_median";
    } else if (typical == null) {
      amount = 0;
      evBasis = "unpriced";
      evAmountSource = "unpriced";
    } else {
      amount = typical;
      evBasis = "program_median";
      evAmountSource = "program_median";
    }
  }
  return { amount, evBasis, evAmountSource, maxReward, maxCurrency };
}

export function annotateExpectedValues(claims, jobs = []) {
  const rows = Array.isArray(claims) ? claims : [];
  const { links, pool } = rewardPool(rows, jobs);
  return rows.map((claim, index) => {
    const job = links[index];
    const basis = pricedAmount(claim, job, pool);
    const annotated = { ...claim, ev: expectedUsd(basis.amount, claim, job), evBasis: basis.evBasis, evAmountSource: basis.evAmountSource };
    if (basis.maxReward != null) {
      annotated.maxReward = basis.maxReward;
      if (!annotated.currency && basis.maxCurrency) annotated.currency = basis.maxCurrency;
    }
    return annotated;
  });
}

function uniqueById(jobs) {
  const seen = new Set();
  const out = [];
  for (const job of jobs || []) {
    const id = String(job?.id || "");
    if (id) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    out.push(job);
  }
  return out;
}

// Value of a job before anyone claims it. The figure is the posted reward, or
// the program's typical posted reward when the listing is only a cap. Grade,
// payer score, and stage do not exist yet, so they are not applied. A cap with
// no typical reward is 0, and unpaid practice work is 0.
export function jobExpectedValues(jobs, context = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const peers = Array.isArray(context.claims) ? context.claims : [];
  const catalog = uniqueById(Array.isArray(context.jobs) ? context.jobs : list);
  const { pool } = rewardPool(peers, catalog);
  return list.map((job) => {
    const basis = pricedAmount(job, linkedJob(job, catalog) || job, pool);
    return { id: job?.id, ev: roundUsd(basis.amount), evBasis: basis.evBasis };
  });
}

// Higher offer value first. Equal values, including every zero, keep their incoming order.
export function orderJobsByExpectedValue(jobs, context = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const evOf = new Map(jobExpectedValues(list, context).map((row) => [String(row.id), Number(row.ev) || 0]));
  return list.slice().sort((a, b) => (evOf.get(String(b?.id)) || 0) - (evOf.get(String(a?.id)) || 0))
    .map((job) => ({ job, ev: evOf.get(String(job?.id)) || 0 }));
}

export function claimExpectedValue(claim, context = {}) {
  const peers = Array.isArray(context.claims) ? context.claims : [];
  const included = peers.some((row) => row === claim || (claim?.id && row?.id === claim.id));
  const rows = included ? peers : [claim, ...peers];
  const annotated = annotateExpectedValues(rows, context.jobs || []);
  const found = annotated.find((row) => row?.id === claim?.id) || annotated[0];
  return { ev: found?.ev ?? 0, evBasis: found?.evBasis || "unpriced" };
}

export function compareByExpectedValue(a, b) {
  const evDelta = (Number(b?.ev) || 0) - (Number(a?.ev) || 0);
  if (evDelta) return evDelta;
  const gradeDelta = gradeRank(b) - gradeRank(a);
  if (gradeDelta) return gradeDelta;
  const maxDelta = (Number(b?.maxReward) || 0) - (Number(a?.maxReward) || 0);
  if (maxDelta) return maxDelta;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

export function reviewQueueSummary(claims) {
  const rows = (claims || []).slice().sort(compareByExpectedValue);
  return {
    count: rows.length,
    totalEv: roundUsd(rows.reduce((sum, claim) => sum + (Number(claim.ev) || 0), 0)),
    top: rows.slice(0, 5).map((claim) => ({
      id: claim.id,
      ev: Number(claim.ev) || 0,
      grade: Number.isFinite(Number(claim.grade?.score)) ? Number(claim.grade.score) : null,
    })),
  };
}
