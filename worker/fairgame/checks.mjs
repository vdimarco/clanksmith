// Cheap checks. Pure functions over GitHub data, so they are easy to test.
// Each drop keeps a one-line reason.

export const IDLE_DAYS = 180;
export const PAID_LABEL = "💰 Rewarded";
export const BOUNTY_LABEL = "💎 Bounty";

const DAY = 86_400_000;

function labelNames(issue) {
  return (issue?.labels || []).map((l) => (typeof l === "string" ? l : l?.name || "")).filter(Boolean);
}

// Reward as the issue states it. Looks at labels, then the title, then the body.
// Returns { amount, currency } or null. Never guesses a figure.
// Amounts above MAX_REWARD are treated as not stated: they are typos, jokes or machine-made.
export const MAX_REWARD = 100_000;

// A dollar sign alone is the USD convention here. A regional prefix or
// explicit foreign denomination overrides that convention.
const foreignCurrency = /^(?:AUD|NZD|HKD|SGD|TWD|MXN|BRL|ARS|BBD|BMD|BSD|BZD|FJD|GYD|JMD|KYD|LRD|NAD|SBD|SRD|TTD|XCD|ZWL|EUR|GBP|CHF|INR|JPY|CNY|ETH|BTC)$/i;
export function dollarCurrency(before, after) {
  const left = before.trimEnd().match(/\b[a-z]{1,3}$/i)?.[0] || "";
  const right = after.trimStart().match(/^[([]?([a-z]{3})\b/i)?.[1] || "";
  if (foreignCurrency.test(left) || foreignCurrency.test(right)) return null;
  if (/^(?:C|CA|CAD)$/i.test(left) || /^CAD$/i.test(right)) return "CAD";
  if (/[a-z]$/i.test(before) && !/^USD?$/i.test(left)) return null;
  return "USD";
}

export function parseReward(issue) {
  const texts = [...labelNames(issue), issue?.title || "", String(issue?.body || "").slice(0, 4000)];
  for (const text of texts) {
    const usd = text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*(k\b)?/i);
    if (usd) {
      let amount = Number(usd[1].replace(/,/g, "") + (usd[2] ? "." + usd[2] : ""));
      if (usd[3]) amount *= 1000;
      const currency = dollarCurrency(text.slice(0, usd.index), text.slice(usd.index + usd[0].length));
      if (currency && amount > 0 && amount <= MAX_REWARD) return { amount, currency };
    }
    const coded = text.match(/\b(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*(USDC|USDT|USD|DAI|EUR|CAD)\b/i);
    if (coded) {
      const amount = Number(coded[1].replace(/,/g, "") + (coded[2] ? "." + coded[2] : ""));
      if (amount > 0 && amount <= MAX_REWARD) return { amount, currency: coded[3].toUpperCase() };
    }
  }
  return null;
}

// Repo-level check: is this a real payer?
// repo is the GitHub repo object (or null if gone); paidCount is the number of 💰 Rewarded issues.
// doneCount is the number of bounty issues closed as completed with a linked pull request,
// a second sign of a real payer for repos that do not use the 💰 Rewarded label.
// That second sign is trusted only for repos with at least DONE_MIN_STARS stars and fewer than
// BOARD_SIZE open bounties in the sample, so bounty boards and empty copies do not pass on it.
export const DONE_MIN_STARS = 100;
export const BOARD_SIZE = 20;
// Payment evidence older than this is history: a repo that paid once years ago is not a payer now.
export const PAYER_RECENCY_DAYS = 548;
export function checkRepo(repo, paidCount, now = Date.now(), doneCount = 0, openBounties = 0, lastPaidAt = null) {
  if (!repo) return { ok: false, reason: "repo is gone or private" };
  if (repo.archived) return { ok: false, reason: "archived repo" };
  if (repo.fork) return { ok: false, reason: `copy of ${repo.parent?.full_name || "another repo"} (fork)` };
  const pushed = Date.parse(repo.pushed_at || "");
  if (Number.isFinite(pushed) && now - pushed > IDLE_DAYS * DAY) {
    return { ok: false, reason: `no code pushed since ${repo.pushed_at.slice(0, 10)}` };
  }
  if (!(paidCount > 0) && !(doneCount > 0)) return { ok: false, reason: "no past paid or completed bounties in the repo" };
  const last = Date.parse(lastPaidAt || "");
  if (Number.isFinite(last) && now - last > PAYER_RECENCY_DAYS * DAY) {
    return { ok: false, reason: `last paid bounty ${String(lastPaidAt).slice(0, 10)}, over ${Math.round(PAYER_RECENCY_DAYS / 30)} months ago` };
  }
  if (!(paidCount > 0)) {
    if (openBounties >= BOARD_SIZE) return { ok: false, reason: `bounty board: ${openBounties} open bounties in one repo and no 💰 Rewarded issues` };
    if ((repo.stargazers_count || 0) < DONE_MIN_STARS) return { ok: false, reason: `no 💰 Rewarded issues and under ${DONE_MIN_STARS} stars` };
  }
  return { ok: true, paidCount, doneCount, owner: repo.owner?.login || "", ownerType: repo.owner?.type || "", stars: repo.stargazers_count || 0, language: repo.language || "" };
}

// Issue-level check from the search result alone: is it still open to a newcomer?
export function checkIssue(issue) {
  if (issue?.state && issue.state !== "open") return { ok: false, reason: "issue is closed" };
  if (issue?.pull_request) return { ok: false, reason: "a pull request, not an issue" };
  const labels = labelNames(issue);
  if (labels.includes(PAID_LABEL)) return { ok: false, reason: "bounty already paid (💰 Rewarded label)" };
  const assignees = (issue?.assignees || []).map((a) => a?.login).filter(Boolean);
  if (assignees.length) return { ok: false, reason: `assigned to ${assignees.join(", ")}` };
  return { ok: true };
}

// Crowding from comments and the timeline.
// Counts distinct people who posted /attempt or /claim, and open pull requests that link the issue.
// `recent` repeats the counts inside the freshness window (default 30 days): an attempt from two
// years ago is history, not competition. Rows without a usable date fall back to counting in the
// recent window, so older saved data behaves as before.
export const CROWD_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export function countCrowd(comments = [], timeline = [], { now = Date.now(), windowDays = CROWD_WINDOW_DAYS } = {}) {
  const cutoff = now - windowDays * DAY_MS;
  const fresh = (iso) => {
    const t = Date.parse(iso || "");
    return Number.isFinite(t) ? t >= cutoff : true;
  };
  const attempts = new Set();
  const claims = new Set();
  const recentAttempts = new Set();
  const recentClaims = new Set();
  for (const c of comments || []) {
    const who = c?.user?.login || "";
    if (!who || c?.user?.type === "Bot") continue;
    const body = String(c?.body || "");
    const isAttempt = /(^|\s)\/attempt\b/i.test(body);
    const isClaim = /(^|\s)\/claim\b/i.test(body);
    if (isAttempt) attempts.add(who);
    if (isClaim) claims.add(who);
    if (fresh(c?.created_at)) {
      if (isAttempt) recentAttempts.add(who);
      if (isClaim) recentClaims.add(who);
    }
  }
  const prs = new Map();
  for (const e of timeline || []) {
    if (e?.event !== "cross-referenced") continue;
    const src = e?.source?.issue;
    if (!src?.pull_request) continue;
    prs.set(src.html_url, { url: src.html_url, state: src.state, merged: Boolean(src.pull_request?.merged_at), created_at: src.created_at });
  }
  const list = [...prs.values()];
  const open = list.filter((p) => p.state === "open");
  return {
    attempts: attempts.size,
    claims: claims.size,
    openPrs: open.length,
    mergedPrs: list.filter((p) => p.merged).length,
    recent: {
      attempts: recentAttempts.size,
      claims: recentClaims.size,
      openPrs: open.filter((p) => fresh(p.created_at)).length,
    },
  };
}

export function checkCrowd(crowd) {
  if (crowd.mergedPrs > 0) return { ok: false, reason: "a linked pull request is already merged" };
  return { ok: true };
}

// Chance that one more agent wins. Each person already trying lowers it, counting only the
// people and pull requests inside the freshness window when that count is available.
export function winChance(crowd) {
  const r = crowd.recent || { attempts: crowd.attempts, claims: crowd.claims, openPrs: crowd.openPrs };
  const rivals = Math.max(r.openPrs * 2, 0) + Math.max(r.attempts, r.claims);
  return 1 / (1 + rivals);
}

// Worth-it score in USD per hour. Unpriced currencies stay unscored.
export const USD_RATE = { USD: 1, USDC: 1, USDT: 1, DAI: 1 };
export function worthPerHour(reward, crowd, hours) {
  const rate = USD_RATE[reward?.currency || ""];
  if (!reward || rate == null || !(hours > 0)) return null;
  return Math.round(((reward.amount * rate * winChance(crowd)) / hours) * 100) / 100;
}

// The four checks every drop is filed under.
export const CHECKS = {
  payer: "real payer",
  open: "still open",
  agent: "agent can do it",
  worth: "worth it",
};

// One plain line: no line breaks, at most 200 characters, never empty.
export function oneLine(text, fallback = "no reason given") {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return (s || fallback).slice(0, 200);
}

// Worth-it check, run after the model step. Drops leads with no stated reward, and priced leads
// whose expected USD per hour (reward x win chance / hours) is below the floor.
export const MIN_WORTH_PER_HOUR = 10;
export const MIN_EXPECTED_USD = 0.5;
export function checkWorth(reward, crowd, hours) {
  if (!reward) return { ok: false, reason: "no reward stated in the issue, labels or bounty bot comment" };
  const rate = USD_RATE[reward.currency || ""];
  // The win chance counts only recent competition; say so, so the reason matches the number used.
  const r = crowd?.recent || crowd;
  const rivals = `${r.attempts} trying and ${r.openPrs} open PRs in the last 30 days`;
  if (rate != null) {
    const chance = winChance(crowd);
    const expected = Math.round(reward.amount * rate * chance * 100) / 100;
    if (expected < MIN_EXPECTED_USD) {
      return { ok: false, reason: `expected payout ${expected} USD (${reward.amount} ${reward.currency} x ${Math.round(chance * 100)}% win chance with ${rivals}), below ${MIN_EXPECTED_USD} USD` };
    }
  }
  const perHour = worthPerHour(reward, crowd, hours);
  if (perHour != null && perHour < MIN_WORTH_PER_HOUR) {
    return { ok: false, reason: `expected ${perHour} USD/h (${reward.amount} ${reward.currency}, win chance ${Math.round(winChance(crowd) * 100)}% with ${rivals}, ${hours} h), below ${MIN_WORTH_PER_HOUR} USD/h` };
  }
  return { ok: true, perHour };
}

// Payer score for the Guild gate (1 to 3).
export function payerScore(paidCount) {
  if (paidCount >= 5) return 3;
  if (paidCount >= 1) return 2;
  return 1;
}
