// Purely local preview. Only the caller reads files. No store, credentials or
// remote services are involved, and each report starts with an empty catalog.
import { canonicalUrl, importLeads, leadOffer, LEAD_BATCH_CAP } from "../worker/guild/leads.mjs";
import { parseCount } from "../worker/guild/competition.mjs";
import { jobExpectedValues } from "../worker/guild/ev.mjs";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const text = value => typeof value === "string" ? value.trim() : "";

function issueUrl(value) {
  const url = text(value);
  if (!/^https:\/\/github\.com\/[a-z0-9-]+\/[\w.-]+\/issues\/[1-9]\d*\/?(?:[?#][^\s]*)?$/i.test(url)) return "";
  const canonical = canonicalUrl(url);
  return /^https:\/\/github\.com\/[a-z0-9-]+\/[\w.-]+\/issues\/[1-9]\d*$/i.test(canonical) ? canonical : "";
}

function indexIssues(snapshot) {
  const index = new Map();
  if (!Array.isArray(snapshot?.kept)) return index;
  for (const issue of snapshot.kept) {
    const key = issueUrl(issue?.url).toLowerCase();
    // Ambiguous records must not silently borrow the first or last count.
    if (key) index.set(key, index.has(key) ? null : issue);
  }
  return index;
}

function unsupported(lead, url, issue) {
  if (!record(lead)) return "malformed lead";
  if (lead.kind !== "code_bounty") return "code bounties only";
  if (!url) return "GitHub issue URL required";
  if (["title", "reward", "currency", "platform", "payer", "deadline", "notes", "sourcePostUrl", "repo"]
    .some(key => lead[key] != null && typeof lead[key] !== "string") ||
    (lead.payerScore != null && !["number", "string"].includes(typeof lead.payerScore))) return "malformed lead";
  const labels = Array.isArray(issue?.labels) ? issue.labels.map(label => text(label?.name ?? label)) : [];
  const description = [lead.title, lead.notes, issue?.title, issue?.verdict?.reason, ...labels].map(text).join(" ");
  if (/\b(?:security|cybersecurity|vulnerabilit(?:y|ies)|bug[- ]?bount(?:y|ies)|pentest(?:ing)?|penetration[- ]test(?:ing)?|cve|exploit(?:s|ation)?|xss|sql injection|remote code execution)\b/i.test(description))
    return "security research excluded";
  return "";
}

function priceConflict(lead, verdict) {
  if (!record(verdict)) return false;
  const reward = text(lead?.reward);
  const amount = Number(reward.match(/[\d][\d,.]*/)?.[0].replaceAll(",", ""));
  if (!(amount > 0)) return false;
  const stated = typeof verdict.reward === "number" ? verdict.reward : text(verdict.reward);
  if (stated !== "" && Number.isFinite(Number(stated)) && Number(stated) !== amount) return true;
  const currency = text(lead.currency).toUpperCase();
  if (currency && text(verdict.currency) && currency !== text(verdict.currency).toUpperCase()) return true;
  return /\b(?:no (?:posted |stated )?(?:reward|bounty|payment)|(?:reward|bounty|amount|price) (?:is )?(?:not (?:stated|listed|posted|specified)|unstated|unpaid))\b/i
    .test(text(verdict.reason));
}

export async function fairGameReport(payload, snapshot, now = Date.now()) {
  if (!record(payload) || payload.dryRun !== true || !Array.isArray(payload.leads))
    throw new TypeError("Expected a Fair Game dryRun export with a leads array.");
  if (!Number.isFinite(now)) throw new TypeError("Invalid preview time.");
  const index = indexIssues(snapshot);
  const rows = [];
  const offers = [];
  let jobs = [];
  // During a scout refresh the two files can be from different scans.
  // A partial overlap is enough for row-level evidence only.
  let matched = payload.leads.length > 0;
  for (const [position, lead] of payload.leads.entries()) {
    const url = issueUrl(lead?.url);
    const issue = index.get(url.toLowerCase());
    const crowd = issue?.crowdKnown === false ? null : issue?.crowd;
    const score = typeof lead?.payerScore === "number" ? lead.payerScore : text(lead?.payerScore);
    const row = {
      url, title: text(lead?.title), payerScore: score !== "" && Number.isFinite(Number(score)) ? Number(score) : null,
      platform: text(lead?.platform), reward: text(lead?.reward), outcome: "rejected",
      reason: position >= LEAD_BATCH_CAP ? "batch limit" : unsupported(lead, url, issue),
      attempts: parseCount(crowd?.attempts), openPrs: parseCount(crowd?.openPrs), ev: null,
      draftCompatible: false, workBrief: "", rewardConflict: priceConflict(lead, issue?.verdict),
    };
    rows.push(row);
    if (!issue) matched = false;
    if (row.reason) continue;

    // The importer returns separate lists keyed by URL, not input position.
    // Advance the same empty-start catalog one row at a time so a rejected
    // occurrence and a valid occurrence of the same issue stay distinct.
    const result = await importLeads(jobs, [lead], now);
    jobs = result.jobs;
    if (result.rejected.length || result.skipped.length) {
      row.outcome = result.skipped.length ? "duplicate" : "rejected";
      row.reason = (result.rejected[0] ?? result.skipped[0]).reason;
      continue;
    }
    const offer = leadOffer(jobs.at(-1));
    if (row.openPrs !== null) offer.competingProposals = row.openPrs;
    offers.push(offer);
    row.outcome = "accepted";
    row.draftCompatible = offer.draftCompatible;
    row.workBrief = offer.workBrief;
  }
  const values = jobExpectedValues(offers);
  let i = 0;
  for (const row of rows) if (row.outcome === "accepted") row.ev = values[i++].ev;
  const timestamp = matched ? Date.parse(text(snapshot.ranAt)) : NaN;
  return {
    ranAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null,
    collected: matched ? parseCount(snapshot.counts?.collected) : null,
    kept: matched ? parseCount(snapshot.counts?.kept) : null,
    rows,
  };
}
