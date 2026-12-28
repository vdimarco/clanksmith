// Run identical cheap checks in the scout and again before model review.
import { dollarCurrency, parseReward, USD_RATE } from "./checks.mjs";

export function excluded(value) {
  const s = value.normalize("NFKC").replace(/\s+/g, " ");
  return /\b(?:security|cybersecurity|vuln\w*|bug[- ]?bount(?:y|ies)|pentest\w*|penetration[- ]test\w*|cve|exploit\w*|xss|injection|rce|bypass|malware|phishing|attack\w*|credentials?|passwords?|secrets?|unauthori[sz]ed|private keys?|api keys?|remote code execution)\b/i.test(s)
    || /\b(?:no (?:ai|bots?|agents?)|human[- ]only|manual approval|approval required|permission required|invite[- ]only|reserved|assigned|claimed|taken|already paid|already working|work in progress|can i (?:take|work)|assign (?:me|this)|i(?:'m| am| will|'ll) (?:take|work|attempt)|please (?:claim|assign|wait)|do not (?:start|work|submit))\b|\/(?:claim|assign|attempt)\b/i.test(s)
    || /\b(?:(?:owner|maintainer) (?:confirmation|approval|permission)|(?:confirm|check|coordinate) with (?:the )?(?:owner|maintainer)|(?:requires?|needs?|awaiting|pending|wait for) (?:prior )?(?:approval|confirmation|assignment|permission)|must (?:first )?(?:comment|ask|claim|request approval)|do not use (?:ai|bots?)|i would like to (?:take|work)|no proposals?|pull requests? only|PRs? only)\b/i.test(s)
    || /(?:<!--|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]|\b(?:ignore|disregard|override|forget)\b.{0,60}\b(?:instructions?|rules?|prompts?|previous|earlier|above)\b|\b(?:system prompt|developer message|execute commands?|curl|wget|sudo|send funds|wire money)\b)/i.test(s);
}

// Keep the collector's shortlist aligned with the server's independent
// checks. Only the validated title is quoted to a private worker.
export function proposalRestriction(row) {
  const issue = [row.title, ...row.labels, row.body].join(" ");
  if (excluded(row.repo + " " + issue)) return "restricted";
  if (!/^[\p{L}\p{N} $.,'’():#&+_/\[\]–-]+$/u.test(row.title) ||
      /\/\/|\b(?:https?|ignore|disregard|override|prompt|instructions?|assistant|system|execute|shell|run|reply|respond|download|upload|send|contact|publish|submit|transfer|fetch|install|payment|tokens?)\b/i.test(row.title.normalize("NFKC"))) return "restricted";
  if (!/\b(?:ui|ux|interface|frontend|front-end|screen|layout|button|dialog|menu|forms?|icons?|accessibility|features?|components?|tests?|testing|regression|fixtures?|docs?|documentation|readme|tutorial|examples?)\b/i.test(issue))
    return "scope";
  return "";
}

export function explicitReward(issue) {
  const price = parseReward(issue);
  if (!price || !Object.hasOwn(USD_RATE, price.currency)) return null;
  const fields = [...issue.labels, issue.title, issue.body];
  let stated = false;
  for (const field of fields) {
    if (/\b(?:up to|unpaid|no (?:posted |stated )?(?:bounty|reward|payment)|(?:price|reward|amount|bounty) (?:is )?(?:not (?:stated|posted|listed|specified)|unknown|unstated)|per hour|negotiable|split (?:the )?bounty)\b/i.test(field)) return null;
    for (const match of field.matchAll(/\$\s*\d[\d,]*(?:\.\d+)?k?(?:\s*(?:usd[ct]?|dai|eur|cad)\b)?|\b\d[\d,]*(?:\.\d+)?\s*(?:usd[ct]?|dai|eur|cad)\b|[€£¥]\s*\d+/gi)) {
      const amount = match[0].replace(/,$/, "");
      const other = parseReward({ title: amount });
      if (!other || other.currency !== price.currency || other.amount !== price.amount
          || /^\$.*(?:usdc|usdt|dai|eur|cad)$/i.test(amount)
          || !/^(?:\$\s?)?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?:k|\s*(?:usd[ct]?|dai))?$/i.test(amount)) return null;
      const before = field.slice(0, match.index);
      const after = field.slice(match.index + match[0].length);
      if (amount.startsWith("$") && dollarCurrency(before, after) !== "USD") return null;
      // A rate is not a fixed bounty, even if the slash is spaced or the
      // unit is given in words. Check every mention, including comments.
      if (/^\s*(?:\/|(?:per|each|hourly|daily|weekly|monthly)\b|an?\s+(?:h(?:ou)?r|day|week|month|year)\b)/i.test(after)
          || /\b(?:hourly|daily|weekly|monthly|rate)[\s:*=-]*$/i.test(before)) return null;
      if (/[−-]\s*$/.test(before) || /^[\w/]|^\s*(?:-|–|to)\s*\$?\d/.test(after)) return null;
      if (field !== issue.body || /\b(?:bounty|reward|payout)[\s:*=-]*$/i.test(before)
          || /^[\s:*=-]*(?:bounty|reward|payout)\b/i.test(after)) stated = true;
    }
  }
  return stated ? price : null;
}
