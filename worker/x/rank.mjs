// Pure ordering for the public jobs board.
// Money is whatever the listing already states. There is no price feed here.
// USD, USDC, USDT, and DAI count at face value. CAD uses a fixed 0.73 USD rate.
// ETH, SOL, NEAR, BTC, and anything else stay unpriced and sort last on "top".
// Stored jobs use createdAt. posted_at is read only when a record actually has it.
// Likes, reposts, replies, quotes, and bookmarks are optional. Seeded jobs have none.

export const CAD_TO_USD = 0.73;
export const TREND_HOURS = 48;
export const ENGAGEMENT_WEIGHT = 0.35;
const LIMIT_CAP = 50;

const PEG = { USD: 1, USDC: 1, USDT: 1, DAI: 1 };
const FX = { CAD: CAD_TO_USD };
const CURRENCY = "USD|USDC|USDT|DAI|CAD|ETH|SOL|NEAR|BTC";
const ENGAGEMENT_KEYS = [
  "likes", "likeCount", "like_count",
  "reposts", "repostCount", "retweets", "retweet_count",
  "replies", "replyCount", "reply_count",
  "quotes", "quoteCount", "quote_count",
  "bookmarks", "bookmarkCount", "bookmark_count",
];

function dollarPattern() {
  return new RegExp(
    `(?<![A-Za-z])(CA\\$|C\\$|US\\$|\\$)\\s?(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s?([kKmM])(?![A-Za-z]))?(?:\\s+(${CURRENCY})\\b)?`,
    "g",
  );
}

function tokenPattern() {
  return new RegExp(
    `(?<![A-Za-z$])(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s?([kKmM])(?![A-Za-z]))?\\s+(${CURRENCY})\\b`,
    "g",
  );
}

function scaleOf(flag) {
  if (flag === "k" || flag === "K") return 1000;
  if (flag === "m" || flag === "M") return 1000000;
  return 1;
}

function numberOf(raw, flag) {
  const n = Number(String(raw ?? "").replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return n * scaleOf(flag);
}

function usdOf(amount, currency) {
  if (amount == null) return null;
  const code = String(currency || "USD").toUpperCase();
  if (Object.prototype.hasOwnProperty.call(PEG, code)) return amount * PEG[code];
  if (Object.prototype.hasOwnProperty.call(FX, code)) return amount * FX[code];
  return null;
}

function prefixCurrency(prefix) {
  if (prefix === "C$" || prefix === "CA$") return "CAD";
  return "USD";
}

export function parseMoney(text) {
  const source = String(text ?? "");
  let best = null;
  const consider = (amount, currency) => {
    const usd = usdOf(amount, currency);
    if (usd == null) return;
    if (best == null || usd > best) best = usd;
  };
  for (const match of source.matchAll(dollarPattern())) {
    consider(numberOf(match[2], match[3]), match[4] || prefixCurrency(match[1]));
  }
  for (const match of source.matchAll(tokenPattern())) {
    consider(numberOf(match[1], match[2]), match[3]);
  }
  return best;
}

export function payoutUsd(job) {
  if (job == null || job === "") return null;
  if (typeof job === "string" || typeof job === "number") return parseMoney(String(job));
  let best = null;
  const consider = (usd) => {
    if (usd == null) return;
    if (best == null || usd > best) best = usd;
  };
  consider(parseMoney(job.payLine));
  for (const line of job.amountLines || []) consider(parseMoney(line));
  for (const row of job.amounts || []) {
    consider(usdOf(numberOf(row?.amount, null), row?.currency));
    consider(parseMoney(`${row?.amount ?? ""} ${row?.currency ?? ""}`));
  }
  return best;
}

export function postedAtMs(job) {
  const raw = job?.createdAt || job?.postedAt || job?.posted_at || "";
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

function positive(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function bagCount(bag) {
  if (!bag || typeof bag !== "object") return 0;
  let sum = 0;
  for (const key of ENGAGEMENT_KEYS) sum += positive(bag[key]);
  return sum;
}

export function engagementCount(job) {
  if (!job || typeof job !== "object") return 0;
  const own = bagCount(job);
  if (own) return own;
  const nested = bagCount(job.metrics) || bagCount(job.publicMetrics) || bagCount(job.public_metrics);
  if (nested) return nested;
  return positive(job.engagement);
}

export function trendingScore(job, now = Date.now()) {
  const usd = payoutUsd(job);
  const at = postedAtMs(job);
  const ageHours = at == null ? 24 * 365 * 5 : Math.max(0, (now - at) / 3_600_000);
  const decay = Math.exp(-ageHours / TREND_HOURS);
  const base = Math.log10(1 + (usd == null ? 0 : usd)) * decay;
  const engagement = engagementCount(job);
  const boost = engagement > 0 ? ENGAGEMENT_WEIGHT * Math.log10(1 + engagement) * decay : 0;
  return base + boost;
}

export function jobKind(job) {
  const explicit = String(job?.kind || "");
  if (explicit === "bounty" || explicit === "contest" || explicit === "job") return explicit;
  const text = `${job?.title || ""} ${job?.task || ""}`;
  if (/\b(contest|competition|lockdown)\b/i.test(text)) return "contest";
  if (/\b(bounty|audit)\b/i.test(text)) return "bounty";
  return "job";
}

export function ageLabel(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "";
  const hours = Math.max(0, (now - t) / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return Math.floor(hours) + "h ago";
  const days = hours / 24;
  if (days < 14) return Math.floor(days) + "d ago";
  if (days < 60) return Math.floor(days / 7) + "w ago";
  return Math.floor(days / 30) + "mo ago";
}

export function readRankQuery(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const sortRaw = params.get("sort");
  const sort = sortRaw === "top" || sortRaw === "new" || sortRaw === "trending" ? sortRaw : "trending";
  const kindRaw = params.get("kind");
  const kind = kindRaw === "bounty" || kindRaw === "contest" || kindRaw === "job" ? kindRaw : "";
  const limitNum = Number(params.get("limit"));
  const limit = Number.isFinite(limitNum) && limitNum > 0 ? Math.min(LIMIT_CAP, Math.floor(limitNum)) : 0;
  return { sort, kind, limit };
}

export function rankJobs(jobs, options = {}) {
  const now = options.now ?? Date.now();
  const sort = options.sort === "top" || options.sort === "new" ? options.sort : "trending";
  const kind = options.kind === "bounty" || options.kind === "contest" || options.kind === "job" ? options.kind : "";
  const limit = Number(options.limit) > 0 ? Math.min(LIMIT_CAP, Math.floor(Number(options.limit))) : 0;
  const rows = [];
  for (const job of jobs || []) {
    if (kind && jobKind(job) !== kind) continue;
    rows.push({
      job,
      index: rows.length,
      usd: payoutUsd(job),
      at: postedAtMs(job) ?? -Infinity,
      score: trendingScore(job, now),
    });
  }
  rows.sort((a, b) => {
    if (sort === "top") {
      const aKnown = a.usd != null;
      const bKnown = b.usd != null;
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      if (aKnown && a.usd !== b.usd) return b.usd - a.usd;
    } else if (sort === "new") {
      if (a.at !== b.at) return b.at - a.at;
    } else if (a.score !== b.score) {
      return b.score - a.score;
    }
    if (a.at !== b.at) return b.at - a.at;
    return a.index - b.index;
  });
  const ordered = rows.map((row) => row.job);
  return limit > 0 ? ordered.slice(0, limit) : ordered;
}
