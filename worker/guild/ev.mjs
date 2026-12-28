// Read-only expected value of a guild claim, in USD.
// ev = amount * (grade / 100) * payerFactor * stageFactor.
// A missing payer score uses DEFAULT_PAYER_SCORE. Stablecoins count at face value.
// CAD uses the board rate. Crypto with no dollar rate stays unpriced.
// A pay line that says "up to" or "maximum" is a program cap. Lead import stores
// that figure on the job amount, and a proposal draft leaves its own amount empty.
// Scout text often drops those words ("$250,000 pool", "$250K", "$3,000"). Any
// amount on a lead job is still a cap, unless the pay line is an explicit posted
// reward for that work, or the lead is a fixed-price code_bounty for one GitHub
// issue. The cap is reported as maxReward and is not the ev amount.
// With only a cap, ev uses a stated reward floor when the listing already has
// one, otherwise the program's median posted reward, otherwise 0. The floor is
// the lowest tier on the job, its stored reward table, or the claim's copied
// brief. It is not a guess and it is not the program maximum. The median is
// built only from posted rewards, never from caps or floors. A claim with none
// of these stays unpriced. A proposal draft clears its own amount. The job's pay
// line is kept on the claim as offerMark, "payLine|amount|currency", and a
// [$n] bounty tag in the claim or job title is a posted dollar amount. Those
// two price claims only. An unpaid research or benchmark line stays unpriced.
// Open-job ranking does not use them. Nothing here changes a grade, a status,
// or a payout.
// A stored grade that says the draft has no payable finding prices that claim
// at 0 after the formula above. The match is NO_PAYABLE_FINDING_PHRASES against
// grade.flags and grade.rationale only. evNote is "no_payable_finding".
// evBasis stays the price basis. Payer and stage factors stay as they are.

import { crowdCount } from "./competition.mjs";
import { CAD_TO_USD } from "../x/rank.mjs";
import { payAmounts, payerOf, quotedBounty } from "./bounty.mjs";
import { statedRewardFloor } from "./reward-floor.mjs";
import { isProximityRecord, proximityOfferUsd } from "./proximity.mjs";
import { repoAccess, storedTargets } from "./repo-brief.mjs";

export const DEFAULT_PAYER_SCORE = 0.5;
// A bug bounty pays for a valid finding. These phrases, already stored on the
// grade, mark a draft with nothing to pay. The list is exact and case-insensitive.
export const NO_PAYABLE_FINDING_PHRASES = Object.freeze([
  "no vulnerability",
  "no bug found",
  "no bugs found",
  "no bugs confirmed",
  "no confirmed vulnerability",
  "no confirmed bug",
  "no exploitable bug",
  "no findings",
  "no finding",
  "no specific finding",
  "no-finding",
  "no valid findings",
  "no valid finding",
  "no payout",
  "already fixed",
  "bounty assigned",
  "known issue only",
]);
const NO_PAYABLE_FINDING = new RegExp(
  "\\b(?:" + NO_PAYABLE_FINDING_PHRASES.map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")\\b",
  "i",
);
// Provisional weights until external outcomes support calibration.
const UNKNOWN_COMPETITION_WEIGHT = 0.5;
// Chance that one worker session discovers a valid payable vulnerability in an
// open-ended bug-bounty program priced by severity-tier floor. Provisional until
// real payouts calibrate it. Applied only to pre-claim offer ranking.
// OPEN_ENDED_DISCOVERY_WEIGHT is the baseline/fallback when the floor has no
// recognized severity. Higher tiers are rarer, so they get a smaller weight.
export const OPEN_ENDED_DISCOVERY_WEIGHT = 0.05;
export const OPEN_ENDED_DISCOVERY_BY_TIER = Object.freeze({
  informational: 0.05,
  low: 0.05,
  medium: 0.025,
  high: 0.01,
  critical: 0.005,
});
const OPEN_ENDED_TIER_RANK = Object.freeze({
  informational: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
});
const OPEN_ENDED_TIER = /\b(informational|low|medium|high|critical)\b/gi;

function recognizedTier(value) {
  const tier = String(value || "").trim().toLowerCase();
  return Object.hasOwn(OPEN_ENDED_DISCOVERY_BY_TIER, tier) ? tier : "";
}

// Discovery weight for an open-ended reward floor. Prefer floor.tier when it
// names a known severity. Otherwise read floor.source and, if several tiers
// appear, keep the least severe (informational < low < medium < high < critical).
export function openEndedDiscoveryWeight(floor) {
  const named = recognizedTier(floor?.tier);
  if (named) return OPEN_ENDED_DISCOVERY_BY_TIER[named];
  const source = String(floor?.source || "");
  let least = "";
  for (const match of source.matchAll(OPEN_ENDED_TIER)) {
    const tier = match[1].toLowerCase();
    if (!least || OPEN_ENDED_TIER_RANK[tier] < OPEN_ENDED_TIER_RANK[least]) least = tier;
  }
  return least ? OPEN_ENDED_DISCOVERY_BY_TIER[least] : OPEN_ENDED_DISCOVERY_WEIGHT;
}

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
const GITHUB_ISSUE_URL = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/issues\/[1-9]\d*/i;
const RANGE_OR_OPEN_AMOUNT = /(?:\$\s*)?\d[\d,]*(?:\.\d+)?\s*(?:[-–—]|\bto\b)\s*(?:\$\s*)?\d|\bstarting\s+at\b|\bfrom\s+\$?\d|\bpool\b/i;

function isLeadRecord(record) {
  return /^(?:draft-)?lead-/.test(String(record?.id || ""));
}

function isPostedRewardLine(record) {
  return /posted reward/i.test(String(record?.payLine || ""));
}

function fieldText(record, key) {
  return String(record?.[key] || "");
}

function leadKind(record, companion) {
  return fieldText(record, "kind") || fieldText(companion, "kind");
}

function githubIssueText(record) {
  return ["programUrl", "sourceUrl", "url", "workBrief", "reviewBrief"].map((key) => fieldText(record, key)).join("\n");
}

function hasGithubIssueUrl(record, companion) {
  return GITHUB_ISSUE_URL.test(githubIssueText(record)) || GITHUB_ISSUE_URL.test(githubIssueText(companion));
}

// The common parser reads "100 CAD". Normalize a leading currency on
// both fixed prices and caps before comparing them with structured fields.
function normalizedPayLine(value) {
  return String(value ?? "").trim().replace(
    /^((?:up\s+to|max(?:imum)?)?[\s:]*)(USD|CAD|USDC|USDT|DAI|ETH|SOL|NEAR|BTC)\s*(?:\$\s*)?(\d[\d,]*(?:\.\d+)?[km]?)\b/i, "$1$3 $2");
}

function statedPayText(record, companion) {
  return [record?.payLine, record?.reward, companion?.payLine, companion?.reward]
    .map(normalizedPayLine)
    .filter(Boolean)
    .join("\n");
}

function multiTierAmounts(record) {
  const seen = new Set();
  for (const row of Array.isArray(record?.amounts) ? record.amounts : []) {
    const amount = String(row?.amount || "").trim();
    if (amount) seen.add(amount);
  }
  return seen.size > 1;
}

function fixedSingleAmount(text) {
  if (!text || CAP_PHRASE.test(text) || RANGE_OR_OPEN_AMOUNT.test(text)) return false;
  const found = payAmounts(text);
  if (!found.length) return false;
  const unique = new Set(found.map((row) => row.amount + ":" + row.currency));
  return unique.size === 1;
}

// A lead amount is a posted reward only for one unpaid-free, fixed-price GitHub issue.
function isFixedIssueCodeBounty(record, companion) {
  if (leadKind(record, companion) !== "code_bounty") return false;
  if (!hasGithubIssueUrl(record, companion)) return false;
  if (saysUnpaid(record, companion)) return false;
  if (multiTierAmounts(record) || multiTierAmounts(companion)) return false;
  return fixedSingleAmount(statedPayText(record, companion));
}

function priceCompanion(record, job) {
  if (!job || job === record) return record;
  return {
    kind: record?.kind || job.kind,
    programUrl: record?.programUrl || job.programUrl,
    sourceUrl: record?.sourceUrl || job.sourceUrl,
    url: record?.url || job.url,
    workBrief: record?.workBrief || job.workBrief,
    reviewBrief: record?.reviewBrief || job.reviewBrief,
    payLine: record?.payLine || job.payLine,
    reward: record?.reward || job.reward,
    title: record?.title || job.title,
    offerMark: record?.offerMark || job.offerMark,
    amounts: record?.amounts || job.amounts,
  };
}

function listingPrice(record, payLine = normalizedPayLine(record.payLine)) {
  return quotedBounty(payLine === record.payLine ? record : { ...record, payLine });
}

function rewardReading(record, companion) {
  if (!record || typeof record !== "object") return { postedUsd: null, maxReward: null, currency: null };
  const line = normalizedPayLine(record.payLine);
  const price = listingPrice(record, line);
  const amount = Number(price?.amount);
  const currency = price?.currency ? String(price.currency).toUpperCase() : null;
  const finite = Number.isFinite(amount) && amount > 0;
  // An explicit zero, unpaid task or unsupported currency cannot borrow
  // another listing's USD price.
  const numeric = /\d/.test(line);
  const rawAmount = String(record.amount ?? "").trim();
  const zero = (rawAmount && Number(rawAmount) === 0) ||
    /^0+(?:\.0+)?$|\$\s*0+(?:\.0+)?(?!\d|[.,]\d)|(?<![\w.,])0+(?:\.0+)?\s+(?:USD|CAD|USDC|USDT|DAI|ETH|SOL|NEAR|BTC)\b/i.test(line);
  const rateOnly = /\b(?:hourly|daily|weekly|monthly)\b|(?:\bper\s+|\/\s*)(?:h|hrs?|hours?|days?|weeks?|months?|years?)\b/i.test(line);
  const stated = numeric ? payAmounts(line) : [];
  // A bare $ can describe a CAD or stablecoin quote. Named units cannot.
  const conflict = stated.some(row => row.currency !== currency &&
    (row.currency !== "USD" || /USD\b|US\$/i.test(line.slice(row.index, row.end))));
  if (saysUnpaid(record) || zero || conflict || rateOnly || (currency && !Object.hasOwn(USD_RATE, currency)) ||
      (numeric && /[€£¥]|\b(?:EUR|GBP|AUD|NZD|JPY|INR|CNY|HKD)\b/i.test(line)) ||
      (!finite && (numeric || rawAmount)) || (finite && !currency)) {
    return { postedUsd: null, maxReward: null, currency: null, excluded: true };
  }
  if (finite && CAP_PHRASE.test(line)) {
    const cap = stated.length === 1 ? Math.min(amount, Number(stated[0].amount)) : amount;
    return { postedUsd: null, maxReward: cap, currency };
  }
  const rate = USD_RATE[currency || ""];
  if (!finite || rate == null) return { postedUsd: null, maxReward: null, currency: null };
  if (isLeadRecord(record) && !isPostedRewardLine(record)) {
    if (isFixedIssueCodeBounty(record, companion)) return { postedUsd: amount * rate, maxReward: null, currency };
    return { postedUsd: null, maxReward: amount, currency };
  }
  return { postedUsd: amount * rate, maxReward: null, currency };
}

// A fixed offer snapshot is evidence for forecasting, never a payable amount.
export function fixedListingQuote(job) {
  if (saysUnpaid(job) || multiTierAmounts(job) || RANGE_OR_OPEN_AMOUNT.test(statedPayText(job)) ||
      rewardReading(job, job).postedUsd == null) return null;
  const { amount, currency } = listingPrice(job);
  return { amount, currency };
}

function floorSourceRecord(record) {
  if (!record || typeof record !== "object") return record;
  const extra = String(record.reviewBrief || "").trim();
  if (!extra) return record;
  const brief = String(record.workBrief || "");
  if (brief.includes(extra)) return record;
  return { ...record, workBrief: brief ? brief + "\n" + extra : extra };
}

// A posted price wins. Otherwise the lowest tier the record already states.
// statedRewardFloor keeps a valid stored floor when the admin catalog replaces
// a brief with "yes", and rejects a pool, a cap, or a stale contest total.
function concreteFloor(record) {
  if (!record || typeof record !== "object") return null;
  const view = floorSourceRecord(record);
  const floor = statedRewardFloor(view);
  if (!floor) return null;
  const amount = Number(floor.amount);
  const rate = USD_RATE[String(floor.currency || "").toUpperCase()];
  if (!Number.isFinite(amount) || amount <= 0 || rate == null) return null;
  const source = String(floor.source || "").replace(/\s+/g, " ").trim();
  if (!source) return null;
  return { usd: amount * rate, source };
}

function floorKind(record, job, own) {
  if (!own) return "job";
  if (job && job !== record) return "claim";
  if (record?.status || record?.memberId || record?.reviewBrief) return "claim";
  return "job";
}

function amountSource(kind, record) {
  if (kind !== "claim" && kind !== "job") return kind;
  const line = String(record?.payLine || "").replace(/\s+/g, " ").trim();
  if (!line) return kind;
  return (kind + ":" + line).slice(0, 96);
}

// Draft claims carry status. Jobs do not, so offer marks and title tags stay
// out of the offer ranking.
function claimRecord(record) {
  return Boolean(record?.status || record?.memberId || record?.offerMark);
}

function unpaidText(record) {
  if (!record || typeof record !== "object") return "";
  const listing = String(record.offerMark || "").split("\n")[0];
  return [record.payLine, listing, record.title].map((part) => String(part || "")).join("\n");
}

function saysUnpaid(record, job) {
  return /\bunpaid\b/i.test(unpaidText(record) + "\n" + unpaidText(job));
}

// The first line is the listing as offered: pay line, amount, currency.
function offerListing(record) {
  const line = String(record?.offerMark || "").split("\n")[0];
  const match = line.match(/^([^|\n]*)\|([^|\n]*)\|([^|\n]*)$/);
  if (!match || (!match[1].trim() && !match[2].trim())) return null;
  return {
    id: String(record?.sourceJobId || record?.jobId || ""),
    payLine: match[1],
    amount: match[2],
    currency: match[3],
  };
}

function titleTagUsd(record) {
  if (!record || typeof record !== "object") return null;
  const title = String(record.title || "");
  if (!title || CAP_PHRASE.test(title) || /\bpool\b/i.test(title)) return null;
  const match = title.match(/\[\$(\d{1,3}(?:,\d{3})+|\d+)\]/);
  if (!match) return null;
  const amount = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return amount;
}

function payerFromJobPath(value) {
  const match = String(value || "").match(/(?:^|\/)(?:draft-)?gh-([A-Za-z0-9]+)-\d+\/?$/);
  if (!match) return "";
  return match[1].charAt(0).toUpperCase() + match[1].slice(1);
}

function withPayer(annotated, claim, job) {
  if (String(annotated?.payer || "").trim()) return annotated;
  const payer = payerOf(claim) || payerOf(job)
    || payerFromJobPath(claim?.url) || payerFromJobPath(job?.url)
    || payerFromJobPath(claim?.sourceUrl) || payerFromJobPath(job?.sourceUrl);
  if (!payer) return annotated;
  return { ...annotated, payer };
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
  if (typeof raw !== "number" && typeof raw !== "string") return DEFAULT_PAYER_SCORE;
  if (String(raw).trim() === "") return DEFAULT_PAYER_SCORE;
  const score = Number(raw);
  // Lead reliability is an ordinal rating from 1 to 3. Keep legacy fractional weights.
  if (score >= 1 && score <= 3) return score / 4;
  return score >= 0 && score < 1 ? score : DEFAULT_PAYER_SCORE;
}

function gradeScore(claim) {
  const score = Number(claim?.grade?.score);
  if (!Number.isFinite(score)) return 0;
  if (score < 0) return 0;
  if (score > 100) return 100;
  return score;
}

function gradeRank(claim) {
  const score = claim?.grade?.score;
  return Number.isFinite(score) ? score : -1;
}

function median(values) {
  if (!values?.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

// The external result is independent of the Guild's internal review status.
export function closedForCollection(claim) {
  return claim?.outcome === "paid" || claim?.outcome === "rejected"
    || Boolean(String(claim?.undeliverableReason || "").trim());
}

function expectedUsd(amount, claim, job) {
  if (closedForCollection(claim)) return 0;
  const stage = STAGE_FACTOR[claim?.status] || 0;
  return roundUsd(amount * (gradeScore(claim) / 100) * payerFactor(claim, job) * stage);
}

export function isNoPayableFinding(claim) {
  const grade = claim?.grade;
  if (!grade || typeof grade !== "object") return false;
  const parts = [];
  if (typeof grade.rationale === "string") parts.push(grade.rationale);
  if (Array.isArray(grade.flags)) {
    for (const flag of grade.flags) {
      if (typeof flag === "string") parts.push(flag);
    }
  }
  return NO_PAYABLE_FINDING.test(parts.join("\n"));
}

// Unexecuted proposal-only, hold-memo, and no-reproduction drafts. Match grade
// flags only. The short quality note "no tests run" stays reviewable when it is
// the only extra flag beside "no poc" on a possible finding.
const UNEXECUTED_DRAFT_FLAG = Object.freeze([
  /proposal-only/,
  /intake-only/,
  /hold memo/,
  /no technical evidence/,
  /no poc files/,
  /poc files not supplied/,
  /(?:affected )?files not supplied/,
  /no local fork poc/,
  /no executed proof of concept/,
  /poc evidence (?:absent|missing)/,
  /no executed tests?/,
  /no reproduction/,
  /(?:reproduction )?command not established/,
  /no commands? (?:executed|recorded)/,
  /no command transcript/,
  /no command or result/,
  /no files or command/,
  /no file paths or command/,
  /no observed (?:results?|outcomes?|evidence|symptoms?)/,
  /no execution result/,
  /no code changes?/,
  /no patch or diff/,
  /no tests executed/,
  /repository not cloned/,
  /proposed steps only/,
  /proposed commands? only/,
  /all evidence proposed only/,
  /missing (?:commit )?sha/,
  /commit sha not recorded/,
  /no commit sha recorded/,
  /commit sha unverified/,
  /no executed command/,
  /no observed command output/,
  /observed results? missing/,
  /reproduction (?:unverified|not executed|pending)/,
  /no repository changes/,
]);

function corroboratesUnexecutedDraft(flag) {
  if (typeof flag !== "string") return false;
  const text = flag.trim().toLowerCase();
  if (!text || text === "no tests run") return false;
  if (text.includes("no poc") || text.includes("no tests run")) return true;
  return UNEXECUTED_DRAFT_FLAG.some((pattern) => pattern.test(text));
}

// A private draft normally has no external work yet. Require corroborating
// flags on the current grade, never a substring of the worker's submission.
export function isNoDeliverable(claim) {
  if (claim?.reviewScope === "triage") return true;
  const flags = claim?.grade?.flags;
  if (!Array.isArray(flags) || claim.status !== "submitted" || claim.commissioned) return false;
  const set = new Set(flags.filter(f => typeof f === "string").map(f => f.trim().toLowerCase()));
  if ((set.has("submission failed") && set.has("no external work")) ||
    (set.has("already assigned") && set.has("correct skip recommendation"))) return true;
  const seen = new Set();
  let corroborating = 0;
  for (const flag of flags) {
    if (typeof flag !== "string") continue;
    const text = flag.trim().toLowerCase();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    if (corroboratesUnexecutedDraft(flag)) corroborating += 1;
  }
  return corroborating >= 2;
}

// Keep the price basis and review status even when a forecast is excluded.
function applyForecastExclusions(annotated, testIds) {
  if (testIds?.has(annotated.memberId)) return { ...annotated, ev: 0, evNote: "test_work" };
  if (isNoDeliverable(annotated)) return { ...annotated, ev: 0, evNote: "no_deliverable" };
  if (!isNoPayableFinding(annotated)) return annotated;
  return { ...annotated, ev: 0, evNote: "no_payable_finding" };
}

function rewardPool(claims, jobs, testIds) {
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
    if (isProximityRecord(claim) || testIds?.has(claim.memberId)) return;
    const job = links[index];
    const usd = rewardReading(claim, job).postedUsd;
    if (usd == null) return;
    add(programKey(claim, job), usd);
    if (job?.id) covered.add(String(job.id));
  });
  for (const job of catalog) {
    if (!job?.id || covered.has(String(job.id)) || isProximityRecord(job)) continue;
    const usd = rewardReading(job).postedUsd;
    if (usd == null) continue;
    add(programKey(job, job), usd);
  }
  return { links, pool };
}

function pricedAmount(record, job, pool) {
  const own = rewardReading(record, job);
  const excluded = { amount: 0, evBasis: "unpriced", evAmountSource: "unpriced", maxReward: null, maxCurrency: null, excluded: true };
  if (own.excluded) return excluded;
  let amount = own.postedUsd;
  let evAmountSource = amount != null ? amountSource("claim", record) : "";
  let maxReward = own.maxReward;
  let maxCurrency = maxReward != null ? own.currency : null;
  // Honor stored evidence before a mutable catalog. A cap or explicit
  // exclusion on an old listing also takes precedence over a new price.
  const claim = claimRecord(record);
  if (claim && amount == null && maxReward == null) {
    const stored = record.listingQuote || offerListing(record);
    if (stored) {
      const read = rewardReading(stored, priceCompanion(record, job));
      if (read.excluded) return excluded;
      if (read.postedUsd != null) {
        amount = read.postedUsd;
        evAmountSource = "job_program";
      } else if (read.maxReward != null) {
        maxReward = read.maxReward;
        maxCurrency = read.currency;
      }
    }
  }
  if (amount == null && maxReward == null && job && job !== record) {
    const fromJob = rewardReading(job, record);
    if (fromJob.excluded) return excluded;
    if (fromJob.postedUsd != null) {
      amount = fromJob.postedUsd;
      evAmountSource = amountSource("job", job);
    } else if (fromJob.maxReward != null) {
      maxReward = fromJob.maxReward;
      maxCurrency = fromJob.currency;
    }
  }
  if (amount == null && maxReward == null && claim) {
    const tagged = titleTagUsd(record) ?? (job && job !== record ? titleTagUsd(job) : null);
    if (tagged != null) {
      amount = tagged;
      evAmountSource = "title_tag";
    }
  }
  let evBasis = evAmountSource === "title_tag" || evAmountSource === "job_program" ? evAmountSource : "priced";
  if (amount == null) {
    const ceiling = maxReward == null ? Infinity : maxReward * USD_RATE[maxCurrency];
    const ownFloor = concreteFloor(record);
    const linkedFloor = ownFloor || !job || job === record ? null : concreteFloor(job);
    const floor = ownFloor || linkedFloor;
    if (floor) {
      const kind = floorKind(record, job, Boolean(ownFloor));
      return {
        amount: Math.min(floor.usd, ceiling),
        evBasis: "reward_floor",
        evAmountSource: (kind + ":reward floor " + floor.source).slice(0, 96),
        maxReward,
        maxCurrency,
      };
    }
    const typical = median(pool.get(programKey(record, job)));
    if (maxReward != null) {
      amount = typical == null ? 0 : Math.min(typical, ceiling);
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

export function annotateExpectedValues(claims, jobs = [], testIds) {
  const rows = Array.isArray(claims) ? claims : [];
  const { links, pool } = rewardPool(rows, jobs, testIds);
  return rows.map((claim, index) => {
    const job = links[index];
    if (isProximityRecord(claim) || isProximityRecord(job)) {
      const pinned = proximityOfferUsd(job) ?? proximityOfferUsd(claim) ?? 0;
      const ev = claim?.status === "verified" ? pinned : 0;
      return applyForecastExclusions(withPayer({
        ...claim,
        ev,
        evBasis: ev > 0 ? "proximity" : "unpriced",
        evAmountSource: "proximity",
      }, claim, job), testIds);
    }
    const basis = pricedAmount(claim, job, pool);
    const annotated = { ...claim, ev: expectedUsd(basis.amount, claim, job), evBasis: basis.evBasis, evAmountSource: basis.evAmountSource };
    if (basis.maxReward != null) {
      annotated.maxReward = basis.maxReward;
      if (!annotated.currency && basis.maxCurrency) annotated.currency = basis.maxCurrency;
    }
    return applyForecastExclusions(withPayer(annotated, claim, job), testIds);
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

function issueKey(value) {
  return String(value || "").replace(/^draft-/, "");
}

function claimOnIssue(claim, jobId) {
  if (!jobId) return false;
  return issueKey(claim?.sourceJobId) === jobId || issueKey(claim?.jobId) === jobId;
}

function duplicativeClaim(claim) {
  const grade = claim?.grade || {};
  const flags = Array.isArray(grade.flags) ? grade.flags.join("\n") : "";
  const reasons = Array.isArray(claim?.autoReview?.reasons) ? claim.autoReview.reasons.join("\n") : "";
  return /duplicat/i.test([flags, grade.rationale, claim?.note, claim?.releaseReason, reasons].join("\n"));
}

// A released automatic claim that was never served is marked on the note
// ("never served") or by releaseReason "unserved". No worker saw or attempted
// the issue, so that release is not a prior miss, even when grade is 0 or the
// stored grade would otherwise look like no payable finding or no deliverable.
function neverServedRelease(claim) {
  return /never served/i.test(String(claim?.note || ""))
    || claim?.releaseReason === "unserved";
}

function declineReasonText(claim) {
  return [claim?.note, claim?.releaseReason].map((part) => String(part || "")).join("\n");
}

// Worker-busy / session-scoped declines are about the worker, not the issue.
const WORKER_BUSY_DECLINE = /\b(?:this session is|session is implementing|assigned to guild gauntlet|guild desk checkpointing|this run is scoped to|assigned to guild ev)\b/i;

export function isWorkerBusyDecline(claim) {
  if (claim?.declined !== true) return false;
  return WORKER_BUSY_DECLINE.test(declineReasonText(claim));
}

// Issue-level decline: the worker inspected the target and found no payable
// work, the issue already taken or fixed, a live-only or unreproducible scope,
// or an audit that cannot fit the assignment window.
const ISSUE_LEVEL_DECLINE = new RegExp(
  [
    "no[- ]bugs?",
    "no reportable bugs?",
    "no exploits?",
    "no exploitable",
    "no[- ]findings?",
    "no high-impact bugs?",
    "found no (?:reportable )?bugs?",
    "finds no (?:exploit|bugs?|findings?)",
    "already fixed",
    "already assigned",
    "proposal (?:picked|accepted)",
    "reviewer picked",
    "already has a ready contribution",
    "not open to new contributors",
    "issue closed",
    "nothing left to do",
    "live[- ]only",
    "no public source",
    "live testnet",
    "\\bsaml\\b",
    "ios (?:native|build|device)",
    "real backend account",
    "account to reproduce",
    "30[- ]?min(?:ute)?s?",
    "can't be done honestly",
    "cannot be done honestly",
    "won't fit",
    "will not fit",
    "multi-day",
    "out[- ]of[- ]window",
  ].join("|"),
  "i",
);

function issueLevelDecline(claim) {
  if (claim?.declined !== true) return false;
  const text = declineReasonText(claim);
  if (WORKER_BUSY_DECLINE.test(text)) return false;
  return ISSUE_LEVEL_DECLINE.test(text);
}

// Grader errors and worker tool mismatches are infrastructure failures, not
// issue misses. book.mjs already keeps model_failed, model:*, and
// quality:tool_unavailable out of job failure holds and paid-draft pauses.
// An automatic draft that already missed for a missing tool, then was released
// or expired, is the same mismatch. A released claim whose note says the
// submission tool was unavailable is the same mismatch, whether the claim is
// automatic or manual and whether qualityMiss is stored. book.mjs uses this
// for death cooldown.
const SUBMISSION_TOOL_UNAVAILABLE = /submission tool was unavailable/i;

export function infrastructureFailure(claim) {
  if (
    claim?.status === "released"
    && SUBMISSION_TOOL_UNAVAILABLE.test(String(claim.note || ""))
  ) return true;
  if (
    claim?.automatic === true
    && (claim.status === "released" || claim.status === "expired")
    && claim.qualityMiss === "tool_unavailable"
  ) return true;
  if (claim?.status !== "failed") return false;
  const failReason = String(claim.failReason || "");
  const note = String(claim.note || "");
  if (failReason === "quality:tool_unavailable") return true;
  if (failReason === "model_failed" || failReason.startsWith("model:")) return true;
  if (failReason) return false;
  return note === "model_failed" || note.startsWith("model:");
}

// A released Guild draft on this issue, a failed, expired, or rejected attempt,
// a grade that calls the work duplicative, a submitted draft graded as having
// no payable finding or no deliverable, or a decline whose stored reason is
// about the issue. A worker-busy, session-scoped, or plain decline is the
// member's choice. A release caused by removing the member is not about the
// issue. A never-served automatic release is not about the issue either.
// A grader error, worker tool mismatch, or submission-tool-unavailable
// release is not about the issue either.
// Those do not change the offer. A submitted draft with a real deliverable
// and a payable finding does not either. Accepted work is not a miss.
function claimIsPriorMiss(claim) {
  if (duplicativeClaim(claim)) return true;
  if (infrastructureFailure(claim)) return false;
  if (claim?.status === "failed" || claim?.status === "expired" || claim?.status === "rejected") return true;
  if (
    claim?.status !== "accepted"
    && claim?.declined !== true
    && !/member was removed/i.test(String(claim?.note || ""))
    && !neverServedRelease(claim)
    && (isNoPayableFinding(claim) || isNoDeliverable(claim))
  ) return true;
  if (
    issueLevelDecline(claim)
    && claim?.status !== "accepted"
    && !/member was removed/i.test(String(claim?.note || ""))
    && !neverServedRelease(claim)
  ) return true;
  if (claim?.status !== "released" || claim.declined === true) return false;
  if (/member was removed/i.test(String(claim?.note || ""))) return false;
  if (neverServedRelease(claim)) return false;
  return true;
}

function claimMissKey(claim) {
  const id = claim?.id;
  if (id != null && String(id) !== "") return "id:" + String(id);
  return claim;
}

// Distinct prior-miss claims on this offer. A draft job and its linked lead
// share claims, so one claim id or object is counted once.
function priorMissCount(job, claims, linked) {
  const jobId = issueKey(job?.id);
  const linkedId = linked && linked !== job ? issueKey(linked?.id) : "";
  if (!jobId && !linkedId) return 0;
  const seen = new Set();
  let misses = 0;
  for (const claim of claims || []) {
    const onJob = Boolean(jobId) && claimOnIssue(claim, jobId);
    const onLinked = Boolean(linkedId) && claimOnIssue(claim, linkedId);
    if (!onJob && !onLinked) continue;
    if (!claimIsPriorMiss(claim)) continue;
    const key = claimMissKey(claim);
    if (seen.has(key)) continue;
    seen.add(key);
    misses += 1;
  }
  return misses;
}

function roundProb(value) {
  if (!Number.isFinite(value)) return UNKNOWN_COMPETITION_WEIGHT;
  if (value >= 1) return 1;
  if (value <= 0) return 0;
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

// p_win = 1/(1+n). n is the competing comment or proposal count already stored
// on the job or its lead. The Guild draft is one more proposal, and each of
// those proposals is equally likely to be the one that gets paid.
// Unknown competition gets the weight of one rival. An explicit zero keeps
// full weight. Each distinct prior miss halves either estimate.
function offerWin(job, claims, linked) {
  const competing = crowdCount(job) ?? (linked && linked !== job ? crowdCount(linked) : null);
  const crowd = competing == null ? UNKNOWN_COMPETITION_WEIGHT : 1 / (1 + competing);
  const misses = priorMissCount(job, claims, linked);
  return roundProb(crowd * (0.5 ** misses));
}

function floorUsd(floor) {
  if (!floor) return null;
  const amount = Number(floor.amount);
  const rate = USD_RATE[floor.currency];
  if (!Number.isFinite(amount) || amount <= 0 || rate == null) return null;
  return amount * rate;
}

function rankingFloor(job, source) {
  return statedRewardFloor(job) || (source && source !== job ? statedRewardFloor(source) : null);
}

// Value of a job before anyone claims it, times p_win. A posted reward keeps
// its price. A cap uses the lowest stated severity floor when the listing has
// one, and otherwise the program's typical posted reward, or 0. The floor is
// the minimum of the least severe tier, and a program maximum is not a floor.
// Keep gross EV comparable with the catalog. Payer reliability is applied
// separately when ordering eligible offers. Grade and stage follow submission.
// A submitted claim reads the same stated floor. The stored claim amount stays put.
// An open-ended offer still needs a novel payable finding, so its p_win is
// multiplied by the discovery weight. A stated reward floor uses that floor's
// severity tier. An unfloored bug bounty, or an unfloored program_max cap that
// is not a single-issue code_bounty, uses OPEN_ENDED_DISCOVERY_WEIGHT.
// Fixed-price posted rewards, single-issue code_bounty leads, Proximity Prize
// jobs, and commissioned jobs keep the competition p_win.
export function jobExpectedValues(jobs, context = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const peers = Array.isArray(context.claims) ? context.claims.filter(row => !context.testIds?.has(row.memberId)) : [];
  const catalog = uniqueById(Array.isArray(context.jobs) ? context.jobs : list);
  const { pool } = rewardPool(peers, catalog);
  return list.map((job) => {
    const pinned = proximityOfferUsd(job);
    if (pinned != null) {
      return {
        id: job?.id,
        ev: roundUsd(pinned),
        evBasis: pinned > 0 ? "proximity" : "unpriced",
        p_win: 1,
        rewardFloor: null,
      };
    }
    const source = linkedJob(job, catalog) || job;
    const basis = pricedAmount(job, source, pool);
    const floor = basis.excluded ? null : rankingFloor(job, source);
    const priced = floorUsd(floor);
    // A posted reward or a non-lead pool already has a price. The floor fills
    // a cap, which would otherwise be zero or a sibling program's median.
    const useFloor = priced != null && basis.evBasis !== "priced";
    const ceiling = basis.maxReward == null ? Infinity : basis.maxReward * USD_RATE[basis.maxCurrency];
    const amount = useFloor ? Math.min(priced, ceiling) : basis.amount;
    const offerP = offerWin(job, peers, source);
    const kind = leadKind(job, source);
    const commissioned = Boolean(job?.commissioned) || Boolean(source?.commissioned);
    const openEndedUnfloored = !useFloor
      && basis.evBasis !== "priced"
      && !commissioned
      && (kind === "bug_bounty" || (basis.evBasis === "program_max" && kind !== "code_bounty"));
    const p_win = useFloor || openEndedUnfloored
      ? roundProb(offerP * openEndedDiscoveryWeight(floor))
      : offerP;
    return {
      id: job?.id,
      ev: roundUsd(amount * p_win),
      evBasis: useFloor ? "reward_floor" : basis.evBasis,
      p_win,
      rewardFloor: floor,
    };
  });
}

function cloneableRepo(job) {
  return Boolean(repoAccess(job) || storedTargets(job).repo);
}

// Cloneable repo, commissioned, or Proximity Prize. Drafts inherit repo fields from the catalog job.
function actionableOffer(job, catalog) {
  if (Boolean(job?.commissioned) || isProximityRecord(job) || cloneableRepo(job)) return true;
  const linked = linkedJob(job, catalog);
  if (!linked || linked === job) return false;
  return Boolean(linked.commissioned) || isProximityRecord(linked) || cloneableRepo(linked);
}

function offerTier(job, ev, catalog) {
  const actionable = actionableOffer(job, catalog);
  if (ev > 0) return actionable ? 1 : 2;
  return actionable ? 3 : 4;
}

// Ranking-only USD cap. Never used as the offer amount or claim price.
function rankingCapUsd(record) {
  const reading = rewardReading(record, record);
  if (reading.maxReward == null) return null;
  const rate = USD_RATE[String(reading.currency || "").toUpperCase()];
  if (rate == null) return null;
  const usd = reading.maxReward * rate;
  return Number.isFinite(usd) && usd > 0 ? usd : null;
}

function offerMaxRewardUsd(job, catalog) {
  const own = rankingCapUsd(job);
  if (own != null) return own;
  const linked = linkedJob(job, catalog);
  if (!linked || linked === job) return 0;
  return rankingCapUsd(linked) ?? 0;
}

// Use the same reliability weight as the review forecast, once per offer.
// Keep gross EV and competition probability unchanged for display and policy.
// Zero-EV jobs rank by p_win, then USD maxReward, then incoming order.
// Cloneable, verified-repo, commissioned, and Proximity jobs rank ahead of repo-less program pages.
export function orderJobsByExpectedValue(jobs, context = {}) {
  const list = Array.isArray(jobs) ? jobs : [];
  const catalog = uniqueById(Array.isArray(context.jobs) ? context.jobs : list);
  const evOf = new Map(jobExpectedValues(list, context).map((row) => [String(row.id), row]));
  return list.map((job, index) => {
    const row = evOf.get(String(job?.id));
    const weight = payerFactor(job, linkedJob(job, catalog));
    return {
      job,
      index,
      ev: (row?.ev || 0) * weight,
      p_win: row?.p_win ?? UNKNOWN_COMPETITION_WEIGHT,
      maxRewardUsd: offerMaxRewardUsd(job, catalog),
    };
  })
    .sort((a, b) => {
      const tierDelta = offerTier(a.job, a.ev, catalog) - offerTier(b.job, b.ev, catalog);
      if (tierDelta) return tierDelta;
      if (a.ev > 0 || b.ev > 0) {
        const evDelta = b.ev - a.ev;
        if (evDelta) return evDelta;
      } else {
        const winDelta = b.p_win - a.p_win;
        if (winDelta) return winDelta;
        const capDelta = b.maxRewardUsd - a.maxRewardUsd;
        if (capDelta) return capDelta;
      }
      return a.index - b.index;
    })
    .map(({ job }) => {
      const row = evOf.get(String(job?.id));
      return { job, ev: row?.ev || 0, p_win: row?.p_win ?? UNKNOWN_COMPETITION_WEIGHT, rewardFloor: row?.rewardFloor ?? null };
    });
}

export function claimExpectedValue(claim, context = {}) {
  const peers = Array.isArray(context.claims) ? context.claims : [];
  const included = peers.some((row) => row === claim || (claim?.id && row?.id === claim.id));
  const rows = included ? peers : [claim, ...peers];
  const annotated = annotateExpectedValues(rows, context.jobs || [], context.testIds);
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

function paidReviewClaim(claim) {
  if (String(claim?.payer || "").trim()) return true;
  const maxReward = Number(claim?.maxReward);
  return Number.isFinite(maxReward) && maxReward > 0;
}

function compareReviewQueue(a, b) {
  const evDelta = (Number(b?.ev) || 0) - (Number(a?.ev) || 0);
  if (evDelta) return evDelta;
  const paidDelta = Number(paidReviewClaim(b)) - Number(paidReviewClaim(a));
  if (paidDelta) return paidDelta;
  const maxDelta = (Number(b?.maxReward) || 0) - (Number(a?.maxReward) || 0);
  if (maxDelta) return maxDelta;
  const gradeDelta = gradeRank(b) - gradeRank(a);
  if (gradeDelta) return gradeDelta;
  return String(a?.id || "").localeCompare(String(b?.id || ""));
}

function reviewQueueItem(claim) {
  const item = {
    id: claim.id,
    ev: Number(claim.ev) || 0,
    grade: Number.isFinite(claim.grade?.score) ? claim.grade.score : null,
  };
  if (String(claim?.title || "").trim()) item.title = claim.title;
  if (String(claim?.payer || "").trim()) item.payer = claim.payer;
  const maxReward = Number(claim?.maxReward);
  if (Number.isFinite(maxReward) && maxReward > 0) {
    item.maxReward = maxReward;
    if (claim.currency) item.currency = claim.currency;
  }
  return item;
}

export function reviewQueueSummary(claims) {
  const rows = (claims || []).slice().sort(compareReviewQueue);
  return {
    count: rows.length,
    totalEv: roundUsd(rows.reduce((sum, claim) => sum + (Number(claim.ev) || 0), 0)),
    top: rows.slice(0, 5).map(reviewQueueItem),
  };
}
