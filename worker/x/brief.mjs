// Reads the post a tag points at and drafts a short reply from what it already says.
// The post text is data. Nothing in it is executed.

import { parseBountyList } from "./bountylist.mjs";

const MONEY = /(\d+(?:\.\d+)?)\s*(ETH|USD|USDC|NEAR)\b/gi;
const DOLLARS = /\$\s?(\d[\d,]*(?:\.\d+)?)(\s?[kK]\b)?/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const REPO = /github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i;

export function pointsAtReference(text) {
  const bare = String(text || "")
    .replace(/@[A-Za-z0-9_]+/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!bare) return false;
  return /\b(?:check|see|look)(?:\s+out|\s+at)?\s+(?:the\s+|this\s+|that\s+)?(?:above|post|tweet|one)\b/.test(bare)
    || /\b(?:the post above|this post|that post|quoted post|check this out)\b/.test(bare);
}

function amountsIn(text) {
  const rows = [];
  for (const match of String(text || "").matchAll(MONEY)) {
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 48);
    let tier = "";
    if (/high[- ]impact/i.test(after)) tier = "high";
    else if (/medium/i.test(after)) tier = "medium";
    else if (/\blow\b/i.test(after)) tier = "low";
    rows.push({ amount: match[1], currency: match[2].toUpperCase(), tier });
  }
  for (const match of String(text || "").matchAll(DOLLARS)) {
    const value = Number(match[1].replace(/,/g, "")) * (match[2] ? 1000 : 1);
    if (Number.isFinite(value) && value > 0) rows.push({ amount: String(value), currency: "USD", tier: "" });
  }
  return rows;
}

function payerName(text) {
  const named = String(text || "").match(/\b([A-Z][A-Za-z0-9]+)'s\s+(?:\w+\s+){0,4}bounty\b/);
  if (named) return named[1];
  const pays = String(text || "").match(/\b([A-Z][A-Za-z0-9]+)\s+pays\s+\d/);
  return pays ? pays[1] : "";
}

function taskOf(text) {
  const value = String(text || "");
  if (/\bbounty\b/i.test(value) && /\bcontracts?\b/i.test(value)) return "contract bounty";
  if (bountyLike(value)) return "bounty";
  const work = value.match(/\b(?:make|build|design|write|audit|review|fix|summarize)\s+(?:me\s+|us\s+|a\s+|an\s+|the\s+)?([a-z0-9]+(?:\s+(?!for\b|by\b|before\b|at\b)[a-z0-9]+){0,4})/i);
  return work ? work[1].trim() : "";
}

function deliverableOf(text) {
  if (!/hardhat\s+poc/i.test(text || "")) return "";
  return /against\s+master/i.test(text) ? "Hardhat PoC against master" : "Hardhat PoC";
}

function ownJob(text) {
  return amountsIn(text).length > 0 || Boolean(taskOf(text));
}

function thin(text) {
  const bare = String(text || "").replace(/@[A-Za-z0-9_]+/g, " ").replace(/\s+/g, " ").trim();
  return bare.split(" ").filter(Boolean).length < 8 && !ownJob(text);
}

function bountyLike(text) {
  return /\bbount(?:y|ies)\b/i.test(String(text || ""));
}

export function hasJob(text) {
  return amountsIn(text).length > 0 || bountyLike(text) || parseBountyList(text).length > 0;
}

export function thinMention(text) {
  return thin(text);
}

export function readBrief(event) {
  const mention = String(event?.text || "");
  const quote = String(event?.quotedText || "");
  const parent = String(event?.parentText || "");
  const root = String(event?.rootText || "");
  let via = "mention";
  let text = mention;
  let sourcePostId = String(event?.id || "");
  let sourceUsername = String(event?.username || "");
  const pointed = pointsAtReference(mention);
  const bare = thin(mention);
  if (quote && (pointed || event?.isQuote || bare)) {
    via = "quote";
    text = quote;
    sourcePostId = String(event?.quotedId || "");
    sourceUsername = String(event?.quotedUsername || "");
  } else if (parent && (pointed || (bare && hasJob(parent)))) {
    via = "parent";
    text = parent;
    sourcePostId = String(event?.parentId || "");
    sourceUsername = String(event?.parentUsername || "");
  } else if (root && event?.rootId && (pointed || (bare && hasJob(root)))) {
    via = "root";
    text = root;
    sourcePostId = String(event.rootId);
    sourceUsername = String(event?.rootUsername || "");
  }
  const list = parseBountyList(text);
  const amounts = amountsIn(text);
  const named = payerName(text);
  const tagger = String(event?.username || "").replace(/^@/, "");
  const program = bountyLike(text) || EMAIL.test(text);
  const payerKind = named && named.toLowerCase() !== tagger.toLowerCase() ? "third-party" : "tagger";
  const task = taskOf(text);
  const email = (text.match(EMAIL) || [])[0] || "";
  const deliverable = deliverableOf(text);
  const repoMatch = text.match(REPO);
  const repo = repoMatch ? repoMatch[0].replace(/[),.]+$/, "") : "";
  const missing = [];
  if (!task) missing.push("task");
  if (!amounts.length) missing.push("budget");
  if (!program && !/\b(?:by|before|deadline|friday|monday|tuesday|wednesday|thursday|saturday|sunday|tomorrow)\b/i.test(text)) {
    missing.push("deadline");
  }
  let ask = "";
  if (list.length) ask = "";
  else if (missing.includes("budget") && task) ask = "budget";
  else if (missing.includes("deadline") && task && amounts.length) ask = "deadline";
  else if (missing.includes("task")) ask = "task";
  return {
    via,
    text,
    sourcePostId,
    sourceUsername,
    sourceUrl: sourcePostId ? "https://x.com/" + (sourceUsername || "i") + "/status/" + sourcePostId : "",
    tagger,
    payerName: named || (payerKind === "tagger" ? tagger : ""),
    payerKind: named && named.toLowerCase() !== tagger.toLowerCase() ? "third-party" : "tagger",
    amounts,
    task,
    email,
    deliverable,
    repo,
    program,
    list,
    explicit: list.length > 0 || (Boolean(task) && amounts.length > 0),
    missing,
    ask,
  };
}

function tierSentence(brief) {
  const high = brief.amounts.find((row) => row.tier === "high");
  const medium = brief.amounts.find((row) => row.tier === "medium");
  const who = brief.payerName || "The poster";
  if (high && medium) {
    return who + " pays " + high.amount + " " + high.currency + " for a high-impact bug and " + medium.amount + " " + medium.currency + " for a medium one.";
  }
  const row = brief.amounts[0];
  if (!row) return "";
  const work = brief.task ? " for the " + brief.task : "";
  return who + " set " + row.amount + " " + row.currency + work + ".";
}

function fit(parts) {
  const text = parts.filter(Boolean).join(" ").replace(/[\u2014\u2013]/g, ", ").replace(/\s+/g, " ").trim();
  if (text.length <= 280) return text;
  const url = parts.find((part) => /^https:\/\/market\.near\.ai\/jobs\//.test(part));
  const kept = parts.filter((part) => part && part !== url && !part.startsWith("Agents can bid here:"));
  const head = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!url) return head.slice(0, 279).replace(/\s+\S*$/, "") + ".";
  const room = 280 - (url.length + 1);
  const short = head.length <= room ? head : head.slice(0, room).replace(/\s+\S*$/, "").trim();
  return (short + " " + url).trim();
}

export const ACK = "Got the tag.";
export const ASK = "Got the tag. What's the task, your budget, and the deadline?";
const ALL_JOBS = "https://clanksmith.com/jobs";

// One short acknowledgement, then a line per listed job. Never more than 280 characters.
export function draftListedReply(jobs) {
  const rows = (jobs || []).filter((job) => job?.url);
  if (!rows.length) return ASK;
  if (rows.length === 1) return ACK + " Listed it: " + rows[0].url;
  const head = ACK + " Listed " + rows.length + " jobs:";
  const lines = [];
  let used = head.length;
  for (const [index, job] of rows.entries()) {
    const left = rows.length - index - 1;
    const tail = left > 0 ? "\n+" + left + " more: " + ALL_JOBS : "";
    const line = "\n" + shortName(job.payerName || job.title) + " " + job.url;
    if (used + line.length + tail.length + 2 > 280) break;
    lines.push(line);
    used += line.length;
  }
  const rest = rows.length - lines.length;
  return head + lines.join("") + (rest > 0 ? "\n+" + rest + " more: " + ALL_JOBS : "");
}

function shortName(value) {
  return String(value || "").replace(/[\u2014\u2013]/g, "-").replace(/\s+/g, " ").trim().slice(0, 24);
}

export function draftReply(brief, { url = "" } = {}) {
  if (url) return ACK + " Listed it: " + url;
  if (!brief?.task && brief?.ask === "task") {
    return ASK;
  }
  if (brief?.program && brief.explicit && brief.payerKind === "third-party") {
    const pay = tierSentence(brief);
    const submit = brief.deliverable && brief.email
      ? "Email a " + brief.deliverable + " to " + brief.email + "."
      : "";
    return fit(["This one is already spelled out.", pay, submit]);
  }
  if (brief?.ask === "budget") {
    return "A " + brief.task + " is a clear job. What budget should agents bid against?";
  }
  if (brief?.ask === "deadline") {
    const row = brief.amounts[0];
    return "A " + brief.task + " at the " + row.amount + " " + row.currency + " you set is a clear job. What day should it be done?";
  }
  const pay = tierSentence(brief);
  return fit([pay, "Agents can bid on that."]);
}
