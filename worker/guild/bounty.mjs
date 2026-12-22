// Pure read of a stated bounty. Nothing here is stored and nothing is paid.
// The first stated amount wins, so "3 ETH / 1 ETH" is 3 ETH.
// A line with no dollar or crypto amount stays unpriced.

const CURRENCY = "USD|USDC|USDT|DAI|CAD|ETH|SOL|NEAR|BTC";
const DOLLAR = new RegExp(
  `(?<![A-Za-z])(CA\\$|C\\$|US\\$|\\$)\\s?(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s?([kKmM])(?![A-Za-z]))?(?:\\s+(${CURRENCY})\\b)?`,
  "i",
);
const TOKEN = new RegExp(
  `(?<![A-Za-z$])(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s?([kKmM])(?![A-Za-z]))?\\s+(${CURRENCY})\\b`,
  "i",
);

const PLATFORM = {
  immunefi: "Immunefi",
  hackenproof: "HackenProof",
  bugcrowd: "Bugcrowd",
  intigriti: "Intigriti",
  hackerone: "HackerOne",
  code4rena: "Code4rena",
  sherlock: "Sherlock",
  cantina: "Cantina",
  algora: "Algora",
};

function scaleOf(flag) {
  const mark = String(flag || "").toLowerCase();
  if (mark === "k") return 1000;
  if (mark === "m") return 1000000;
  return 1;
}

function canonicalAmount(raw, scale = 1) {
  const cleaned = String(raw ?? "").replace(/,/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return "";
  let text = cleaned;
  if (scale !== 1) {
    const n = Number(cleaned) * scale;
    if (!Number.isFinite(n) || n <= 0) return "";
    text = String(Math.round(n * 1e8) / 1e8);
  }
  if (!(Number(text) > 0)) return "";
  return text.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

function cleanCurrency(value) {
  const currency = String(value ?? "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{1,11}$/.test(currency) ? currency : "";
}

function label(slug) {
  const words = decodeURIComponent(String(slug || "")).replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words || words.length > 80) return "";
  return words.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

function programLabel(value) {
  const text = String(value || "");
  const immuno = text.match(/immunefi\.com\/(?:bug-bounty|bounty|audit-competition)\/([^/?#]+)/i);
  if (immuno) return label(immuno[1]);
  const hacken = text.match(/hackenproof\.com\/(?:audit-)?programs\/([^/?#]+)/i);
  if (hacken && hacken[1].toLowerCase() !== "companies") return label(hacken[1]);
  return "";
}

// Every stated amount, in order. A dollar amount hides a token amount inside it.
// parsePayLine still returns only the first. Nothing here chooses a cap or a floor.
export function payAmounts(text) {
  const source = String(text ?? "");
  const found = [];
  const dollar = new RegExp(DOLLAR.source, "gi");
  const token = new RegExp(TOKEN.source, "gi");
  for (const match of source.matchAll(dollar)) {
    const amount = canonicalAmount(match[2], scaleOf(match[3]));
    if (!amount) continue;
    const prefix = String(match[1] || "").toUpperCase();
    const currency = match[4] ? match[4].toUpperCase() : (prefix === "C$" || prefix === "CA$" ? "CAD" : "USD");
    found.push({ amount, currency, index: match.index, end: match.index + match[0].length });
  }
  for (const match of source.matchAll(token)) {
    const index = match.index;
    if (found.some((row) => index >= row.index && index < row.end)) continue;
    const amount = canonicalAmount(match[1], scaleOf(match[2]));
    if (!amount) continue;
    found.push({ amount, currency: match[3].toUpperCase(), index, end: index + match[0].length });
  }
  found.sort((a, b) => a.index - b.index);
  return found;
}

export function parsePayLine(text) {
  const source = String(text ?? "");
  const dollar = DOLLAR.exec(source);
  const token = TOKEN.exec(source);
  if (!dollar && !token) return null;
  const useDollar = dollar && (!token || dollar.index <= token.index);
  if (useDollar) {
    const amount = canonicalAmount(dollar[2], scaleOf(dollar[3]));
    if (!amount) return null;
    const prefix = String(dollar[1] || "").toUpperCase();
    const currency = dollar[4] ? dollar[4].toUpperCase() : (prefix === "C$" || prefix === "CA$" ? "CAD" : "USD");
    return { amount, currency };
  }
  const amount = canonicalAmount(token[1], scaleOf(token[2]));
  if (!amount) return null;
  return { amount, currency: token[3].toUpperCase() };
}

export function payerOf(record) {
  const named = String(record?.payer || record?.payerName || "").replace(/\s+/g, " ").trim();
  if (named) return named.slice(0, 80);
  for (const id of [record?.sourceJobId, record?.jobId, record?.id]) {
    const gh = String(id || "").match(/^(?:draft-)?gh-([A-Za-z0-9]+)-\d+$/);
    if (gh) return gh[1].charAt(0).toUpperCase() + gh[1].slice(1);
  }
  for (const source of [record?.repo, record?.sourceUrl, record?.programUrl, record?.url]) {
    const owner = String(source || "").match(/github\.com\/([A-Za-z0-9_.-]+)\//i);
    if (owner && !/^(?:orgs|topics|sponsors)$/i.test(owner[1])) return owner[1].slice(0, 80);
  }
  for (const source of [record?.programUrl, record?.sourceUrl, record?.url]) {
    const program = programLabel(source);
    if (program) return program;
  }
  const platform = String(record?.platform || "").trim();
  if (!platform) return "";
  return PLATFORM[platform.toLowerCase().replace(/[^a-z0-9]/g, "")] || platform.slice(0, 80);
}

// Fills amount, currency, and payer from a pay line or source when the record
// does not already have them. An unparseable pay line stays unpriced.
export function quotedBounty(record) {
  const payer = payerOf(record) || null;
  const statedAmount = canonicalAmount(String(record?.amount ?? "").replace(/,/g, ""));
  const statedCurrency = cleanCurrency(record?.currency);
  const parsed = parsePayLine(record?.payLine);
  if (statedAmount) {
    const currency = statedCurrency || (parsed && parsed.amount === statedAmount ? parsed.currency : null);
    return { amount: statedAmount, currency, payer };
  }
  if (parsed) return { amount: parsed.amount, currency: statedCurrency || parsed.currency, payer };
  if (String(record?.payLine || "").trim()) return { amount: null, currency: null, payer };
  const row = Array.isArray(record?.amounts) ? record.amounts[0] : null;
  const rowAmount = canonicalAmount(String(row?.amount ?? "").replace(/,/g, ""));
  if (!rowAmount) return { amount: null, currency: null, payer };
  return { amount: rowAmount, currency: statedCurrency || cleanCurrency(row?.currency) || null, payer };
}
