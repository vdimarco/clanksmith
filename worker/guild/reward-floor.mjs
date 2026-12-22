// Ranking-only read of the lowest stated reward tier.
// The floor is the minimum of the least severe tier the listing actually states
// (low before medium before high before critical). A program maximum, a pool,
// and an "up to" line are not a floor. Nothing here sets a claim amount.

import { payAmounts } from "./bounty.mjs";

const SEVERITY = /\b(informational|low|medium|high|critical)\b/gi;
const RANK = Object.freeze({ informational: 0, low: 1, medium: 2, high: 3, critical: 4 });
const TEXT_KEYS = ["reward", "notes", "payLine", "workBrief", "scope", "task"];
const POOL_PHRASE = /\b(?:prize\s+pool|contest\s+pool|reward\s+pool|pool)\b/i;
const CONTEST_PHRASE = /\b(?:audit\s+)?(?:contest|competition)\b/i;
const CAP_WORD = /\b(?:up\s+to|max(?:imum)?)\b/i;
const TABLE_MONEY = /(?:\$|US\$)\s?\d|\b\d[\d,]*(?:\.\d+)?\s*(?:USD|USDC|USDT|DAI|CAD)\b/i;
const TABLE_SEVERITY = /\b(?:informational|low|medium|high|critical)\b/i;

function plainAmount(value) {
  const text = String(value ?? "").replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(text)) return "";
  if (!(Number(text) > 0)) return "";
  return text.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function cleanCurrency(value) {
  const currency = String(value ?? "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{1,11}$/.test(currency) ? currency : "";
}

function rewardText(record) {
  const parts = [];
  if (Array.isArray(record?.amountLines)) {
    for (const line of record.amountLines) if (line) parts.push(String(line));
  }
  for (const key of TEXT_KEYS) if (record?.[key]) parts.push(String(record[key]));
  return parts.join("\n");
}

function listingBlob(record) {
  return [
    record?.kind,
    record?.title,
    record?.payLine,
    record?.reward,
    record?.notes,
    record?.workBrief,
    record?.scope,
    record?.task,
    record?.programUrl,
    record?.url,
    record?.sourceUrl,
  ].map((part) => String(part || "")).join("\n");
}

function contestOrPoolListing(record) {
  if (!record || typeof record !== "object") return false;
  if (String(record.kind || "").toLowerCase() === "contest") return true;
  if ((Array.isArray(record.amounts) ? record.amounts : []).some((row) => String(row?.tier || "").toLowerCase() === "pool")) {
    return true;
  }
  const blob = listingBlob(record);
  if (POOL_PHRASE.test(blob) || CONTEST_PHRASE.test(blob)) return true;
  return /\/audit-programs\//i.test(blob);
}

function listingCapAmount(record) {
  const candidates = [];
  const push = (value) => {
    const amount = plainAmount(value);
    if (amount) candidates.push(amount);
  };
  push(record?.amount);
  for (const row of Array.isArray(record?.amounts) ? record.amounts : []) push(row?.amount);
  const text = [record?.payLine, record?.reward].map((part) => String(part || "")).join(" ");
  for (const row of payAmounts(text)) push(row.amount);
  if (!candidates.length) return "";
  return candidates.reduce((best, amount) => (Number(amount) > Number(best) ? amount : best));
}

function isCap(text, amount) {
  // Program pages put a colon, or a short phrase, between "up to" / "max" and the figure.
  const before = text.slice(Math.max(0, amount.index - 48), amount.index);
  return /\b(?:up\s+to|max(?:imum)?)(?:\s+\w+){0,4}\s*[:\-]?\s*$/i.test(before);
}

function isRangeTop(text, amount) {
  // "$0 - $50" states no positive minimum. The second figure is the top of that range.
  const before = text.slice(Math.max(0, amount.index - 16), amount.index);
  return /(?:^|\s)(?:\$|US\$)?0\s*[-–—]\s*$/.test(before);
}

function isPool(text, amount) {
  // "$40,000 pool" and "prize pool $40,000" are contest totals, not a severity floor.
  const start = Math.max(0, amount.index - 40);
  const end = Math.min(String(text || "").length, amount.end + 40);
  return POOL_PHRASE.test(String(text || "").slice(start, end));
}

function sameClause(text, start, end) {
  // A line break or a period starts another phrase. Captured tables are stored as one line.
  return !/[\n.]/.test(text.slice(Math.min(start, end), Math.max(start, end)));
}

function nearestSeverity(text, amount, marks) {
  let best = null;
  let bestScore = Infinity;
  for (const mark of marks) {
    if (!sameClause(text, amount.index, mark.index)) continue;
    if (amount.index >= mark.end) {
      const dist = amount.index - mark.end;
      if (dist > 80 || dist >= bestScore) continue;
      bestScore = dist;
      best = mark;
    } else {
      const dist = mark.index - amount.end;
      const score = dist + 100;
      if (dist < 0 || dist > 40 || score >= bestScore) continue;
      bestScore = score;
      best = mark;
    }
  }
  return best;
}

function severityMarks(text) {
  return [...String(text || "").matchAll(SEVERITY)].map((match) => ({
    name: match[1].toLowerCase(),
    rank: RANK[match[1].toLowerCase()],
    index: match.index,
    end: match.index + match[0].length,
  }));
}

function floorsFromText(text) {
  const source = String(text || "");
  const marks = severityMarks(source);
  const mentioned = new Set(marks.map((mark) => mark.rank));
  const grouped = new Map();
  for (const amount of payAmounts(source)) {
    if (isCap(source, amount) || isRangeTop(source, amount) || isPool(source, amount)) continue;
    const mark = nearestSeverity(source, amount, marks);
    if (!mark) continue;
    const list = grouped.get(mark.rank);
    if (list) list.push({ amount, mark });
    else grouped.set(mark.rank, [{ amount, mark }]);
  }
  const floors = new Map();
  for (const [rank, list] of grouped) {
    const best = list.reduce((left, right) => (
      Number(left.amount.amount) <= Number(right.amount.amount) ? left : right
    ));
    const local = list.filter((row) => row.mark.index === best.mark.index);
    const start = local.reduce((min, row) => Math.min(min, row.mark.index, row.amount.index), best.mark.index);
    const end = local.reduce((max, row) => Math.max(max, row.mark.end, row.amount.end), best.mark.end);
    const snippet = source.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 160);
    floors.set(rank, { amount: best.amount.amount, currency: best.amount.currency, source: snippet });
  }
  return { floors, mentioned };
}

function structuredFloors(record, mentioned) {
  const floors = new Map();
  const poolListing = contestOrPoolListing(record);
  const cap = poolListing ? listingCapAmount(record) : "";
  for (const row of Array.isArray(record?.amounts) ? record.amounts : []) {
    const tier = String(row?.tier || "").toLowerCase();
    if (tier === "pool") continue;
    const rank = RANK[tier];
    if (rank == null || mentioned.has(rank)) continue;
    const amount = plainAmount(row?.amount);
    const currency = cleanCurrency(row?.currency);
    if (!amount || !currency) continue;
    // HackenProof audit contests store the prize-pool total as a synthetic "low" tier.
    if (poolListing && cap && amount === cap) continue;
    const prior = floors.get(rank);
    if (prior && Number(prior.amount) <= Number(amount)) continue;
    floors.set(rank, { amount, currency, source: (tier + " " + amount + " " + currency).slice(0, 160) });
  }
  return floors;
}

function lowest(floors) {
  if (!floors.size) return null;
  const rank = Math.min(...floors.keys());
  const floor = floors.get(rank);
  return { amount: floor.amount, currency: floor.currency, source: floor.source };
}

function usableFloor(record, floor) {
  if (!floor) return null;
  const source = String(floor.source || "");
  if (POOL_PHRASE.test(source)) return null;
  if (CAP_WORD.test(source) && !/\bmin(?:imum)?\b/i.test(source)) return null;
  if (contestOrPoolListing(record)) {
    const cap = listingCapAmount(record);
    if (cap && floor.amount === cap) return null;
  }
  return floor;
}

function rewardTablePresent(record) {
  const text = rewardText(record);
  return TABLE_SEVERITY.test(text) && TABLE_MONEY.test(text);
}

function structuredSeverityPresent(record) {
  return (Array.isArray(record?.amounts) ? record.amounts : []).some((row) => RANK[String(row?.tier || "").toLowerCase()] != null);
}

export function normalizeRewardFloor(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const amount = plainAmount(value.amount);
  const currency = cleanCurrency(value.currency);
  const source = String(value.source || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (!amount || !currency || !source) return null;
  return { amount, currency, source };
}

// The lowest stated tier, or null when the listing gives only a cap.
export function rewardFloorOf(record) {
  if (!record || typeof record !== "object") return null;
  const { floors, mentioned } = floorsFromText(rewardText(record));
  for (const [rank, row] of structuredFloors(record, mentioned)) {
    if (!floors.has(rank)) floors.set(rank, row);
  }
  return usableFloor(record, lowest(floors));
}

// Parsed text wins. A stored floor is used when the listing has no severity
// table left to read, including a trimmed admin catalog whose brief is "yes".
// A pool, a cap, or a contest total is never a stored floor.
export function statedRewardFloor(record) {
  if (!record || typeof record !== "object") return null;
  const parsed = rewardFloorOf(record);
  if (parsed) return parsed;
  const stored = usableFloor(record, normalizeRewardFloor(record.rewardFloor));
  if (!stored) return null;
  if (rewardTablePresent(record)) return null;
  if (structuredSeverityPresent(record)) return null;
  return stored;
}
