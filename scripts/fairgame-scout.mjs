// Public GitHub reads only. This adapter never runs issue text, calls a model,
// posts a comment or changes the Guild. The caller handles further review.
import {
  BOUNTY_LABEL, PAID_LABEL, PAYER_RECENCY_DAYS, IDLE_DAYS,
  checkRepo, checkIssue, parseReward, countCrowd, checkCrowd, checkWorth,
} from "../worker/fairgame/checks.mjs";
import { excluded, explicitReward, proposalRestriction } from "../worker/fairgame/guards.mjs";

const api = "https://api.github.com";
const day = 86400000;
const bounty = name => [BOUNTY_LABEL.toLowerCase(), "bounty"].includes(name.toLowerCase());
const rewarded = name => name.toLowerCase() === PAID_LABEL.toLowerCase();
const slug = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
const validNumber = n => Number.isSafeInteger(n) && n > 0;
const text = s => typeof s === "string" && s.trim().length > 0;
function fresh(iso, now, days = Infinity) {
  if (typeof iso !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(iso)) return false;
  const at = Date.parse(iso);
  return at <= now && now - at <= days * day && new Date(at).toISOString() === iso.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z");
}

function labelsOf(issue) {
  if (!Array.isArray(issue?.labels)) return [];
  const names = issue.labels.map(l => typeof l === "string" ? l : l?.name);
  return names.every(name => text(name) && name.length <= 50) ? names.sort() : [];
}

function repository(issue) {
  // Derive the request path from validated identifiers only, never from a
  // link, redirect, issue body, comment or pagination URL.
  const url = issue?.repository_url;
  if (typeof url !== "string" || !url.startsWith(api + "/repos/") || !validNumber(issue.number)) return "";
  const repo = url.slice((api + "/repos/").length).toLowerCase();
  if (!slug.test(repo) || [".", ".."].includes(repo.split("/")[1]) || repo === "limitlessprojects/go-hybrid") return "";
  return text(issue.html_url) && issue.html_url.toLowerCase() === "https://github.com/" + repo + "/issues/" + issue.number ? repo : "";
}

function publicReads(token, request, fallback) {
  if (!fallback && !text(token)) throw new Error("Missing GitHub read token.");
  const headers = { accept: "application/vnd.github+json", "user-agent": "Clanksmith-Guild-scout" };
  if (!fallback) headers.authorization = "Bearer " + token;
  let reads = 0;
  return async (path, mode = "evidence") => {
    if (fallback && ++reads > 14) throw new Error("GitHub read budget exceeded.");
    let response;
    try {
      response = await request(api + path, {
        method: "GET", redirect: fallback ? "manual" : "error",
        signal: AbortSignal.timeout(fallback ? 5000 : 12000), headers,
      });
    } catch { throw new Error("GitHub read failed."); }
    if (mode !== "search" && [404, 410].includes(response.status)) return null;
    if (response.status !== 200 || response.redirected) throw new Error("GitHub read unavailable.");
    // Never follow Link URLs. Sampling is safe for discovery and a lower
    // bound on paid history, but partial discussions can hide a claim.
    const more = /rel="?next"?/i.test(response.headers.get("link") || "");
    if (mode === "evidence" && more) return null;
    let body;
    try { body = await response.json(); }
    catch { throw new Error("Invalid GitHub response."); }
    return mode === "payments" && more && body?.length !== 100 ? null : body;
  };
}

// Ignore standalone Markdown template hints. Unclosed, nested, inline and
// substantive comments stay visible to excluded(), which rejects the issue.
function stripHints(body) {
  return body.replace(/^[ \t]*<!--([\s\S]{1,1024}?)-->[ \t]*\r?$/gm, (original, hint) => {
    if (!/^\s*(?:please\s+)?(?:describe|include|provide|explain|fill in|add|list|replace|what|how|steps|attach)\b/i.test(hint)
        || /[<>$€£¥]|\b(?:not|don't|must|only|never|no|assign\w*|claim\w*|permission|bounty|reward|pay\w*|price|ai|agents?|owner|maintainer|approv\w*|requir\w*)\b/i.test(hint)
        || excluded(hint) || parseReward({ body: hint })) return original;
    return "";
  }).trim();
}

function qualify(issue, repo, now) {
  if (!repo || issue.state !== "open" || issue.locked !== false || !Array.isArray(issue.assignees) || !Array.isArray(issue.labels)
      || issue.assignees.length || issue.assignee || !checkIssue(issue).ok || !fresh(issue.updated_at, now, 30)
      || !Number.isInteger(issue.comments) || issue.comments < 0 || issue.comments > 100
      || !text(issue.title) || issue.title.length > 160 || !text(issue.body) || issue.body.length > 8000) return null;
  const body = stripHints(issue.body);
  const labels = labelsOf(issue);
  if (!body || body.length > 3000 || !labels.some(bounty) || labels.length > 20
      || labels.some(rewarded) || excluded([repo, ...labels, issue.title, body].join(" "))) return null;
  const reward = explicitReward({ labels, title: issue.title, body });
  if (!reward) return null;
  return { repo, number: issue.number, title: issue.title, body, labels, updatedAt: issue.updated_at, reward };
}

async function payer(get, name, now) {
  const path = "/repos/" + name;
  const repo = await get(path);
  if (!text(repo?.full_name) || repo.full_name.toLowerCase() !== name || repo.private !== false || repo.archived !== false
      || repo.fork !== false || repo.disabled || !fresh(repo.pushed_at, now, IDLE_DAYS)) return "repository";
  const history = await get(path + "/issues?state=closed&labels=" + encodeURIComponent(PAID_LABEL)
    + "&sort=updated&direction=desc&per_page=100", "payments");
  if (!Array.isArray(history) || history.length > 100) return "invalid_history";
  const paid = new Set();
  let lastPaidAt = "";
  for (const issue of history) {
    if (issue?.pull_request || issue?.state_reason === "not_planned") continue;
    if (repository(issue) !== name || issue.state !== "closed" || !labelsOf(issue).some(rewarded)
        || !fresh(issue.closed_at, now) || paid.has(issue.number)) return "invalid_history";
    paid.add(issue.number);
    if (!lastPaidAt || Date.parse(issue.closed_at) > Date.parse(lastPaidAt)) lastPaidAt = issue.closed_at;
  }
  if (!paid.size) return "no_paid_history";
  if (!fresh(lastPaidAt, now, PAYER_RECENCY_DAYS)) return "stale_history";
  if (!checkRepo(repo, paid.size, now, 0, 0, lastPaidAt).ok) return "repository";
  return { paid, pushedAt: repo.pushed_at, lastPaidAt };
}

function competition(issue, comments, timeline, reward, now) {
  if (!Array.isArray(comments) || comments.length !== issue.comments || !Array.isArray(timeline) || timeline.length > 100) return null;
  for (const comment of comments) {
    if (!text(comment?.body) || comment.body.length > 4000 || !text(comment.user?.login) || !fresh(comment.created_at, Date.parse(issue.updated_at))
        || excluded(comment.body)) return null;
    // Comments cannot establish a price. They can contradict a stated one.
    if (!explicitReward({ title: "", body: comment.body, labels: [reward.amount + " " + reward.currency] })) return null;
  }
  for (const row of timeline) {
    if (!text(row?.event) || ["connected", "assigned", "merged"].includes(row.event)) return null;
    if (row.event !== "cross-referenced") continue;
    const src = row.source?.issue;
    if (!text(src?.html_url)) return null;
    if (!src.pull_request && !src.html_url.includes("/pull/")) continue;
    if (src.state !== "closed" || src.pull_request?.merged_at !== null) return null;
  }
  if (timeline.filter(row => row.event === "commented").length !== comments.length) return null;
  const crowd = countCrowd(comments, timeline, { now });
  return checkCrowd(crowd).ok && !crowd.claims && !crowd.attempts && !crowd.openPrs ? crowd : null;
}

export async function scout({ token, request = fetch, now = Date.now(), fallback = false, onPayerCounts } = {}) {
  const get = publicReads(token, request, fallback);
  // The scheduled Worker shares an anonymous quota. Two searches, three
  // repo/history pairs and two issue/comments/timeline triples cost at most 14 reads.
  const pageSize = 25;
  const maxRepos = fallback ? 3 : 15;
  const maxDetails = fallback ? 2 : 8;
  const since = new Date(now - 30 * day).toISOString().slice(0, 10);
  const hits = new Map();
  const dropped = { listing: 0, payer: 0, changed: 0, competition: 0, budget: 0 };
  const readPage = async (q, page) => {
    const result = await get("/search/issues?q=" + encodeURIComponent(q) + "&sort=updated&order=desc&per_page=" + pageSize
      + (page === 1 ? "" : "&page=" + page), "search");
    // GitHub search can return fewer items than total_count implies: it drops
    // issues it hides from search (for example from flagged accounts) after
    // counting them. A short page is normal. More items than the page can hold,
    // or an empty first page when matches exist, is not.
    const expected = result?.total_count === undefined ? pageSize
      : Math.min(pageSize, Math.max(0, result.total_count - (page - 1) * pageSize));
    if (result?.incomplete_results !== false || !Array.isArray(result.items) || result.items.length > pageSize ||
        (result.total_count !== undefined && (!Number.isSafeInteger(result.total_count) || result.total_count < 0 ||
          result.items.length > expected || (page === 1 && expected > 0 && result.items.length === 0))))
      throw new Error("Incomplete GitHub search.");
    return result;
  };
  for (const label of [BOUNTY_LABEL, "bounty"]) {
    const q = 'is:public is:open is:issue no:assignee label:"' + label + '" -label:"' + PAID_LABEL +
      '" -repo:limitlessprojects/Go-Hybrid updated:>=' + since;
    const first = await readPage(q, 1);
    const items = [...first.items];
    // Always cover new activity, then rotate through older issues inside the
    // same 30-day window. Construct page numbers locally; do not follow links.
    if (!fallback && first.total_count > pageSize) {
      const otherPages = Math.ceil(Math.min(first.total_count, 1000) / pageSize) - 1;
      const page = 2 + Math.floor(now / 900000) % otherPages;
      items.push(...(await readPage(q, page)).items);
    }
    for (const issue of items) {
      const repo = repository(issue);
      if (!repo) { dropped.listing++; continue; }
      const key = repo + "#" + issue.number;
      const candidate = qualify(issue, repo, now);
      if (hits.has(key) && JSON.stringify(hits.get(key)) !== JSON.stringify(candidate)) hits.set(key, null);
      else hits.set(key, candidate);
    }
  }

  const scanned = hits.size + dropped.listing;
  // At most 4 searches, 15 repo + reward reads and 8 issue + discussion
  // snapshots. Keep requests sequential to avoid bursts on shared runners.
  const repos = new Map();
  const payerCounts = { repository: 0, invalid_history: 0, no_paid_history: 0, stale_history: 0, already_paid: 0 };
  const candidates = [];
  let detailed = 0;
  for (const hit of hits.values()) {
    // Resolve conflicts across searches first. Ineligible topics and titles
    // must not use a payer check, a discussion read or a candidate slot.
    if (!hit || proposalRestriction(hit)) { dropped.listing++; continue; }
    if (candidates.length >= 4 || detailed >= maxDetails) { dropped.budget++; continue; }
    const { repo, number } = hit;
    if (!repos.has(repo)) {
      if (repos.size >= maxRepos) { dropped.budget++; continue; }
      repos.set(repo, await payer(get, repo, now));
    }
    const facts = repos.get(repo);
    if (typeof facts === "string" || facts.paid.has(number)) {
      payerCounts[typeof facts === "string" ? facts : "already_paid"]++;
      dropped.payer++;
      continue;
    }
    detailed++;
    const path = "/repos/" + repo + "/issues/" + number;
    const issue = await get(path);
    if (repository(issue) !== repo || JSON.stringify(qualify(issue, repo, now)) !== JSON.stringify(hit)) {
      dropped.changed++;
      continue;
    }
    const comments = await get(path + "/comments?per_page=100");
    const timeline = await get(path + "/timeline?per_page=100");
    const crowd = competition(issue, comments, timeline, hit.reward, now);
    if (!crowd || !checkWorth(hit.reward, crowd, null).ok) { dropped.competition++; continue; }
    candidates.push({ ...hit, pushedAt: facts.pushedAt, paidCount: facts.paid.size, lastPaidAt: facts.lastPaidAt, crowd });
  }
  // Aggregate-only diagnostics stay on the runner, outside the signed feed.
  onPayerCounts?.(payerCounts);
  return { scanned, candidates, dropped };
}
