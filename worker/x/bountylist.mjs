// Reads a numbered list of bounties out of one post, such as
//   1. Lido Lend
//   -> reward: $1000
//   -> criteria: poc required
//   -> link: https://immunefi.com/bug-bounty/lido-lend/information
// The post is untrusted data. Nothing in it is executed.

const MAX_ITEMS = 12;
const ENDED = /\b(ended|expired|closed|finished)\b/i;
const PROMO = /\b(giveaway|airdrop|referral|promo code|follow me|follow back|whitelist|casino|telegram|free followers|100x)\b|t\.me\//i;
const FIELD = /^\s*(?:->|-&gt;|\u2192|[-*\u2022])?\s*(reward|prize|payout|pool|criteria|rules|link|url)\s*:\s*(.+?)\s*$/i;
const ENTRY = /^\s*(\d{1,2})[.)]\s+(\S.*?)\s*$/;
const DOLLARS = /\$\s?(\d[\d,]*(?:\.\d+)?)\s?([kK])?/;
const TOKENS = /(\d[\d,]*(?:\.\d+)?)\s*(USDC|USDT|USD|ETH|NEAR|SOL)\b/i;

export function unescapeX(value) {
  return String(value || "").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

function amountOf(reward) {
  const dollars = reward.match(DOLLARS);
  if (dollars) {
    const base = Number(dollars[1].replace(/,/g, ""));
    if (!Number.isFinite(base) || base <= 0) return null;
    const value = dollars[2] ? base * 1000 : base;
    return { amount: String(value), currency: "USD" };
  }
  const token = reward.match(TOKENS);
  if (!token) return null;
  return { amount: token[1].replace(/,/g, ""), currency: token[2].toUpperCase() };
}

function firstUrl(...parts) {
  for (const part of parts) {
    const found = String(part || "").match(/https?:\/\/[^\s)]+/i);
    if (found) return found[0].replace(/[.,;:!?]+$/, "");
  }
  return "";
}

export function parseBountyList(text) {
  const entries = [];
  let current = null;
  for (const raw of unescapeX(text).split(/\r?\n/)) {
    const start = raw.match(ENTRY);
    if (start) {
      current = { n: Number(start[1]), name: start[2].replace(/[:\-\s]+$/, ""), fields: {}, body: [] };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    const field = raw.match(FIELD);
    if (field) {
      const key = field[1].toLowerCase();
      if (!current.fields[key]) current.fields[key] = field[2];
    } else if (raw.trim()) {
      current.body.push(raw.trim());
    }
  }
  if (entries.length < 2) return [];
  const items = [];
  for (const entry of entries.slice(0, MAX_ITEMS)) {
    const reward = entry.fields.reward || entry.fields.prize || entry.fields.payout || entry.fields.pool || "";
    const criteria = entry.fields.criteria || entry.fields.rules || "";
    const amount = amountOf(reward);
    if (!entry.name || !amount) continue;
    if (ENDED.test(criteria) || ENDED.test(reward)) continue;
    if (PROMO.test(entry.name + " " + reward + " " + criteria)) continue;
    items.push({
      n: entry.n,
      name: entry.name.slice(0, 80),
      rewardText: reward.replace(/\s+/g, " ").slice(0, 60),
      amount: amount.amount,
      currency: amount.currency,
      criteria: criteria.replace(/\s+/g, " ").slice(0, 140),
      link: firstUrl(entry.fields.link, entry.fields.url, ...entry.body),
    });
  }
  return items;
}
