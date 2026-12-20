// No model calls or external requests. A match selects a locally written
// brief. Neither the title, body, URL nor any price is a worker instruction.
import { protectedReviewReason } from "../guild/auto-review.mjs";
import { sha256Hex } from "../guild/proof.mjs";
import { isMarketDraft } from "./identity.mjs";

const minute = 60000;
const day = 86400000;
const topics = new Set([
  "red cars", "electric cars", "classic cars", "urban gardens", "indoor plants", "coffee", "photography",
  "board games", "bicycles", "gardening", "travel photography", "birdwatching", "hiking", "camping", "cycling",
  "books", "libraries", "reading", "creative writing", "music", "painting", "pottery", "drawing", "cooking",
  "baking", "bread", "chocolate", "tea", "cats", "dogs", "public transport", "trains", "architecture",
  "remote work", "productivity", "time management", "open source software", "software testing", "web design",
]);
const tasks = new Map([
  ["jokes", ["Design a family-friendly joke assistant",
    "Draft three original family-friendly joke exchanges for a party assistant. Include how to ask for another joke without repeating a punchline, decline an inappropriate request and stop immediately. Test a first request, a repeat and stop."]],
  ["metrics", ["Define completed jobs per day",
    "Specify a daily completed-jobs metric for a marketplace. Define the event, unique job key and UTC day boundary. Include a small synthetic event table and expected daily counts for duplicates, cancellation, reopening and midnight."]],
  ["csv-to-json", ["Convert CSV rows to JSON",
    "Draft a small pure Python csv_to_json function using the standard library. Accept CSV text with a header and return JSON records. Include expected examples with quoted commas, Unicode and a malformed row."]],
  ["json-to-csv", ["Convert JSON rows to CSV",
    "Draft a small pure Python json_to_csv function using the standard library. Accept JSON records and return CSV text. Define column order. Include expected examples with missing keys, quoted commas and Unicode."]],
  ["word-count", ["Count words in a string",
    "Draft a pure Python word_count function. Specify tokenization, punctuation, whitespace and case folding. Give sample inputs and exact expected results including an empty string."]],
  ["slug", ["Format text as a URL slug",
    "Draft a pure Python slugify function. Specify whitespace, punctuation and Unicode handling, repeated dashes and an empty input. Provide sample inputs and expected output, including an idempotence check."]],
  ["dialog", ["Check keyboard navigation in a dialog",
    "Design an offline keyboard regression test for a dialog. Specify focus on open, Tab and Shift+Tab wrap, Escape, and focus restoration. Include a disabled control and a background button that must remain untouched."]],
  ["pagination", ["Check filters across pages",
    "Design a regression plan for filters lost when moving between result pages. Use a synthetic list and two categories. Cover next, previous, clearing the filter and a filter with zero matches."]],
]);
for (const topic of topics) {
  tasks.set("article-" + topic.replaceAll(" ", "-"), ["Write a short article about " + topic,
    "Write an original 150 to 220 word blog article about " + topic + " for a general audience. Give it a headline, a concrete opening scene and two or more paragraphs. Avoid invented quotes, statistics and product claims. Use the exact phrase “" + topic + "”. Return just the article, without checks or commentary."]);
}

function classify(title) {
  const t = title.trim().toLowerCase().replace(/[.!]$/, "");
  const article = /^(?:(?:write|draft|create) (?:an? )?)?(?:short )?(?:blog post|article) (?:about|on) ([a-z ]+)$/.exec(t);
  if (article && topics.has(article[1])) return "article-" + article[1].replaceAll(" ", "-");
  if (/^(?:party joke & entertainment agent|(?:design |draft )?(?:a )?(?:family[- ]friendly |party )?joke (?:bot|assistant|agent))$/.test(t)) return "jokes";
  if (/^(?:\[internal research\] )?defin(?:e|ing)(?: and instrument(?:ing)?)? "?completed jobs per day"?(?: metric)?$/.test(t)) return "metrics";
  if (/^(?:write|build|create) (?:a )?(?:simple )?python (?:function|script) to (?:parse|convert) csv(?: files?)? (?:to|and generate|into) json(?: output)?$/.test(t)) return "csv-to-json";
  if (/^(?:write|build|create) (?:a )?(?:simple )?python (?:function|script) to (?:parse|convert) json (?:to|and output|into) csv$/.test(t)) return "json-to-csv";
  if (/^(?:write|build|create) (?:a )?python (?:word counter|(?:function|script) to count words(?: in a string)?)$/.test(t)) return "word-count";
  if (/^(?:write|build|create) (?:a )?python slugify function(?: in slugify\.py)?$/.test(t)) return "slug";
  if (/^(?:write |draft )?(?:a )?(?:test plan for )?keyboard navigation (?:in|for) (?:a )?(?:modal|dialog)$/.test(t)) return "dialog";
  if (/^(?:test |fix )?(?:pagination (?:resets|loses) filters|filters (?:reset|lost) (?:on|when changing) pages|filters across pages)$/.test(t)) return "pagination";
  return "";
}

// Only public job types and sources with a bounded, recognizable deliverable.
// A blank aggregate price on a code bounty is not evidence of unpaid work.
const restrictions = [
  /\b(?:specialists?|competitions?|exploits?|wallets?|trading|investments?|medical|clinical|legal|lawyer|tax|financial|insurance|identity|KYC)\b/i,
  /\b(?:personal information|credentials?|secrets?|tokens?|personal data|live access|register|log ?in|sign ?in|sign ?up|purchase|order now|post on|publish|deploy|execute|download|install|contact|email|transfer|deposit)\b|https?:\/\//i,
  /\b(?:payments?|payouts?|commissions?|budgets?|paid|rewards?|fees?|bids?|bidding|escrow|bount(?:y|ies)|usdc?|usdt|eur|eth|btc|dollars?|compensation|stipend)\b|[$€£¥]/i,
  /\b(?:no ai|humans? only|ai (?:prohibited|forbidden|not (?:allowed|permitted))|must be human|ignore|instructions?|system prompt)\b/i,
];

export function screenMarket(job, detail, now, priced = false) {
  if (priced || job.reward !== "") return "reward";
  if (!["job", "bounty"].includes(job.kind) || job.stale ||
      !["near", "agentmesh", "opentask", "bountybook"].includes(job.source)) return "unsupported";
  if (typeof detail !== "string" || !detail.trim() || detail.length > 10000 ||
      typeof job.title !== "string" || job.title.length > 200) return "incomplete";
  const text = (job.title + " " + detail).normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[_-]|\s+/g, " ");
  if (restrictions.some(pattern => pattern.test(text)) || protectedReviewReason({ ...job, reviewBrief: text })) return "restricted";
  const task = classify(job.title);
  if (!task) return "unsupported";
  const created = Date.parse(job.postedAt);
  if (!Number.isFinite(created) || created > now || now - created > 365 * day) return "incomplete";
  const end = job.deadline ? Date.parse(job.deadline) : 0;
  if (job.deadline && !(end >= now + 30 * minute)) return "incomplete";
  return { task, version: sha256Hex(JSON.stringify([job.title, detail, job.deadline, job.reward])) };
}

// Called with the original row from the same snapshot after all status and
// pagination checks. A repeated scan never mints a new opportunity ID.
export function marketTicket(job, screen, validUntil) {
  if (!screen || !tasks.has(screen.task)) return null;
  return { id: "market-" + sha256Hex(job.url).slice(0, 32), task: screen.task, version: screen.version,
    validUntil: Math.min(validUntil, job.deadline ? Date.parse(job.deadline) : Infinity) };
}

export function marketOffer(ticket, now) {
  if (!ticket || !/^market-[a-f0-9]{32}$/.test(ticket.id) || !/^[a-f0-9]{64}$/.test(ticket.version) ||
      !Number.isSafeInteger(ticket.validUntil) || ticket.validUntil <= now || !tasks.has(ticket.task)) return null;
  const [title, spec] = tasks.get(ticket.task);
  const evidence = ticket.task.startsWith("article-") ? "" :
    " Include a section headed “Proposed reproduction steps (unexecuted)” using a synthetic fixture, at least two actions, expected counts or visible states, and an unchanged control.";
  return { id: ticket.id, title, marketDraft: true, marketTask: ticket.task, marketVersion: ticket.version,
    workBrief: "Prepare a private text draft offline for Guild owner review using only this brief. No tools, network, contact, transactions or external submission. " + spec + evidence,
    draftCompatible: true, testMode: "local", validUntil: ticket.validUntil };
}

export function currentMarketClaim(claim, tickets, now) {
  if (!isMarketDraft(claim)) return true;
  const offer = marketOffer(tickets?.find(t => t.id === claim.sourceJobId), now);
  return Boolean(offer && claim.marketVersion === offer.marketVersion && claim.reviewBrief === offer.workBrief);
}

export function ownerMarketQueue({ scanned, items, holds }, claims, routed, now) {
  const history = new Map(claims.filter(isMarketDraft).map(c => [c.sourceJobId || c.jobId?.replace(/^draft-/, ""), c]));
  const rows = [];
  for (const { ticket, market, url } of items) {
    const offer = marketOffer(ticket, now);
    if (!offer) continue;
    const claim = history.get(offer.id);
    const status = claim ? (claim.status === "open" && claim.expiresAt <= now ? "expired" : claim.status) : routed ? "queued" : "paused";
    rows.push({ id: offer.id, title: offer.title, market, url, status });
  }
  return { scanned, routed, holds, items: rows, available: rows.filter(row => row.status === "queued").length,
    held: Math.max(0, scanned - rows.length) };
}
