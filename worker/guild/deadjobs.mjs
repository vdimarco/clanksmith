// Close Guild jobs the cron can prove are dead.
// GitHub checks are cached and capped. A missing token uses the unauthenticated API.
// Observed issue comment counts are cached with the issue and copied onto matching
// lead jobs as competingProposals so offer ranking can price GitHub competition.

import { deskCall, guildJobs } from "../guild.mjs";
import { crowdCount, parseCount } from "./competition.mjs";
import { readLeadJobs, writeLeadJobs } from "./leads.mjs";

const CACHE_MS = 30 * 60 * 1000;
const MAX_FETCHES = 6;

export function issueTarget(job) {
  const id = String(job?.sourceJobId || job?.id || "").replace(/^draft-/, "");
  const expensify = id.match(/^gh-expensify-(\d+)$/);
  if (expensify) return { id, owner: "Expensify", repo: "App", number: expensify[1], isLead: false };
  const url = [job?.issueUrl, job?.sourceUrl, job?.programUrl].map((value) => String(value || "")).join(" ");
  const match = url.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/issues\/(\d+)/i);
  if (match && (id.startsWith("gh-") || id.startsWith("lead-"))) {
    return { id, owner: match[1], repo: match[2].replace(/\.git$/i, ""), number: match[3], isLead: id.startsWith("lead-") };
  }
  return null;
}

const PAYMENT_PREFIX = /^\[due for payment \d{4}-\d{2}-\d{2}\]/i;

function expensifyLead(target) {
  return target?.isLead && /^expensify$/i.test(target.owner) && /^app$/i.test(target.repo);
}

function expensifyTarget(target) {
  return (/^expensify$/i.test(target?.owner) && /^app$/i.test(target?.repo))
    || /^gh-expensify-/i.test(String(target?.id || ""));
}

const INELIGIBLE_LABELS = ["internal", "reviewing", "proposal accepted", "hold"];
const PAID_LABELS = [
  "paid", "bounty paid", "awarded", "bounty awarded",
  "bounty claimed", "pending payout", "awaiting payout", "payout pending",
  "rewarded", "bounty rewarded",
];
const REJECTED_LABELS = ["duplicate", "wontfix", "won't fix", "invalid"];

function ineligibleLabel(labels) {
  return labels.some((name) => INELIGIBLE_LABELS.includes(String(name || "").trim().toLowerCase()));
}

function paidLabel(labels) {
  return labels.some((name) => PAID_LABELS.includes(String(name || "").trim().toLowerCase()));
}

function rejectedLabel(labels) {
  return labels.some((name) => REJECTED_LABELS.includes(String(name || "").trim().toLowerCase()));
}

function listedRecord(job, listedById) {
  return listedById.get(jobKey(job)) || job;
}

function unmeasuredCodeBountyLead(job, listedById) {
  const listed = listedRecord(job, listedById);
  const target = listedGithubTarget(job, listedById);
  if (!target?.isLead) return false;
  if (listed?.open === false || job?.open === false) return false;
  const kind = listed?.kind || job?.kind;
  if (kind !== "code_bounty") return false;
  return crowdCount(listed) == null && crowdCount(job) == null;
}

function jobKey(job) {
  return String(job?.sourceJobId || job?.id || "").replace(/^draft-/, "");
}

function listedGithubTarget(job, listedById) {
  let target = issueTarget(job);
  if (!target) {
    const id = jobKey(job);
    const listed = listedById.get(id);
    if (listed && listed !== job && (id.startsWith("gh-") || id.startsWith("lead-"))) target = issueTarget(listed);
  }
  return target;
}

function rotateJobs(jobs, offset) {
  if (jobs.length < 2) return jobs.slice();
  const start = ((Math.floor(offset) % jobs.length) + jobs.length) % jobs.length;
  return start ? jobs.slice(start).concat(jobs.slice(0, start)) : jobs.slice();
}

export function githubDecision(issue, target = {}) {
  if (!issue || issue.message === "Not Found" || issue.state === "closed") return { close: true, reason: "github_closed" };
  // /issues/{number} returns pull_request when the target is a PR, not an issue.
  if (issue.pull_request) return { close: true, reason: "pull_request" };
  // A locked conversation cannot take new proposals or submissions.
  if (issue.locked === true) return { close: true, reason: "github_locked" };
  if (target?.isLead && !Array.isArray(issue.labels)) return { close: false };
  const labels = (issue.labels || []).map((label) => (typeof label === "string" ? label : label?.name || ""));
  const bounty = labels.some((name) => /bounty|help wanted/i.test(name));
  // Expensify stops taking proposals once Internal, Reviewing, Proposal Accepted,
  // or HOLD is on the issue, even if Help Wanted is still present.
  if (expensifyTarget(target) && ineligibleLabel(labels)) return { close: true, reason: "ineligible_label" };
  // Unlike an ordinary GitHub job, a lead can be open without a bounty label.
  // Expensify keeps issues open while paying contributors. Only a dated
  // payment marker plus a confirmed absence of an open offer retires the lead.
  if (target?.isLead) {
    if (expensifyLead(target) && issue.state === "open" && !bounty &&
        PAYMENT_PREFIX.test(String(issue.title || ""))) {
      return { close: true, reason: "payment_due" };
    }
    // Non-Expensify GitHub bounty leads stay open after payout unless a
    // terminal paid/awarded label is present. Assignees alone are not enough:
    // maintainers often self-assign open bounties.
    if (!expensifyLead(target) && paidLabel(labels)) return { close: true, reason: "bounty_paid" };
    if (!expensifyLead(target) && rejectedLabel(labels)) return { close: true, reason: "ineligible_label" };
    return { close: false };
  }
  if (!bounty) return { close: true, reason: "bounty_label" };
  return { close: false };
}

export function deadlinePassed(job, now) {
  if (job?.deadline == null || job.deadline === "") return false;
  const at = typeof job.deadline === "number" ? job.deadline : Date.parse(String(job.deadline));
  return Number.isFinite(at) && now > at;
}

async function readCache(kv, key) {
  if (!kv?.get) return null;
  try {
    const raw = await kv.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeCache(kv, key, value) {
  if (!kv?.put) return;
  try { await kv.put(key, JSON.stringify(value)); } catch { /* the next cron checks again */ }
}

function noteComments(competition, target, issue) {
  if (!competition || !target?.id) return;
  const comments = parseCount(issue?.comments);
  if (comments == null) return;
  if (typeof competition.set === "function") competition.set(target.id, comments);
  else competition[target.id] = comments;
}

function commentsOf(competition, id) {
  if (!competition || !id) return null;
  if (typeof competition.get === "function") return parseCount(competition.get(id));
  return parseCount(competition[id]);
}

export async function planDeadJobs({ jobs = [], watch = [], kv, fetchImpl = globalThis.fetch, env = {}, now = Date.now(), competition } = {}) {
  const closures = [];
  const seen = new Set();
  const consider = (id, reason) => {
    const key = String(id || "").replace(/^draft-/, "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    closures.push({ id: key, reason });
  };
  for (const job of [...watch, ...jobs]) {
    const id = String(job?.sourceJobId || job?.id || "").replace(/^draft-/, "");
    if (deadlinePassed(job, now)) consider(id, "deadline");
  }
  let fetches = 0;
  let remaining = Infinity;
  let searchRemaining = Infinity;
  let coreBlocked = false;
  const token = String(env.GITHUB_TOKEN || env.GH_TOKEN || "").trim();
  const headers = { "User-Agent": "Clanksmith-Guild", Accept: "application/vnd.github+json" };
  if (token && !/\s/.test(token)) headers.Authorization = "Bearer " + token;
  const listedById = new Map();
  for (const listed of jobs) {
    const listedId = String(listed?.sourceJobId || listed?.id || "").replace(/^draft-/, "");
    if (listedId && !listedById.has(listedId)) listedById.set(listedId, listed);
  }
  const remember = async (cacheKey, target, issue) => {
    const stored = { state: issue.state, labels: issue.labels || [], message: issue.message || "" };
    // Keep the signal across cache hits and aliases, without storing the task text.
    if (issue.pull_request) stored.pull_request = true;
    if (issue.locked === true) stored.locked = true;
    const marker = String(issue.title || "").match(PAYMENT_PREFIX);
    if (marker && Array.isArray(issue.labels)) stored.title = marker[0];
    const comments = parseCount(issue?.comments);
    if (comments != null) stored.comments = comments;
    await writeCache(kv, cacheKey, { at: now, issue: stored });
    noteComments(competition, target, stored);
    const decision = githubDecision(stored, target);
    if (decision.close) consider(target.id, decision.reason);
  };
  const lookupSearch = async (target, cacheKey) => {
    if (searchRemaining < 2) return "stop";
    if (fetches >= MAX_FETCHES) return "skip";
    fetches += 1;
    let response;
    try {
      response = await fetchImpl(
        "https://api.github.com/search/issues?q=" + encodeURIComponent("repo:" + target.owner + "/" + target.repo + " is:issue " + target.number) + "&per_page=5",
        { headers, signal: AbortSignal.timeout(8000) },
      );
    } catch {
      return "miss";
    }
    const left = Number(response.headers?.get?.("x-ratelimit-remaining"));
    if (Number.isFinite(left)) searchRemaining = left;
    if (response.status === 403 || response.status === 429) return "stop";
    if (!response.ok) return "miss";
    let body = null;
    try { body = await response.json(); } catch { body = null; }
    const items = Array.isArray(body?.items) ? body.items : [];
    const issue = items.find((item) => Number(item?.number) === Number(target.number));
    if (!issue) return "miss";
    await remember(cacheKey, target, issue);
    return "hit";
  };
  // The cache expires at the cron interval. A fixed six-request prefix can
  // otherwise starve watched claims and imported issues forever. Rotate the
  // deduplicated GitHub-target queue by cache bucket, then keep one Expensify
  // lead at the front so payment checks still share the same fetch budget.
  // Unmeasured GitHub code_bounty leads jump ahead of already-measured rotated
  // targets so offer ranking can price competition on the next sweep.
  const bucket = Math.floor(now / CACHE_MS);
  const githubJobs = [];
  const githubIds = new Set();
  for (const job of [...watch, ...jobs]) {
    const target = listedGithubTarget(job, listedById);
    if (!target || githubIds.has(target.id)) continue;
    githubIds.add(target.id);
    githubJobs.push(job);
  }
  const leads = jobs.filter(job => expensifyLead(issueTarget(job)) && !seen.has(job.id));
  const priority = leads.length ? leads[bucket % leads.length] : null;
  const priorityId = priority ? jobKey(priority) : "";
  const queue = [];
  if (priority) queue.push(priority);
  const unmeasured = [];
  const rotated = [];
  for (const job of rotateJobs(githubJobs, bucket)) {
    if (priorityId && jobKey(job) === priorityId) continue;
    if (unmeasuredCodeBountyLead(job, listedById)) unmeasured.push(job);
    else rotated.push(job);
  }
  queue.push(...unmeasured, ...rotated);
  const checked = new Set();
  for (const job of queue) {
    const target = listedGithubTarget(job, listedById);
    if (!target || seen.has(target.id) || checked.has(target.id)) continue;
    checked.add(target.id);
    const cacheKey = "guild:gh-issue:" + target.owner + "/" + target.repo + "/" + target.number;
    const cached = await readCache(kv, cacheKey);
    if (cached && Number.isFinite(cached.at) && now - cached.at < CACHE_MS && cached.issue) {
      noteComments(competition, target, cached.issue);
      const decision = githubDecision(cached.issue, target);
      if (decision.close) consider(target.id, decision.reason);
      continue;
    }
    if (fetches >= MAX_FETCHES) continue;
    if (coreBlocked || remaining < 8) {
      const searched = await lookupSearch(target, cacheKey);
      if (searched === "stop") break;
      continue;
    }
    fetches += 1;
    let response;
    try {
      response = await fetchImpl("https://api.github.com/repos/" + target.owner + "/" + target.repo + "/issues/" + target.number, {
        headers,
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      continue;
    }
    const left = Number(response.headers?.get?.("x-ratelimit-remaining"));
    if (Number.isFinite(left)) remaining = left;
    if (response.status === 429) break;
    if (response.status === 403) {
      coreBlocked = true;
      const searched = await lookupSearch(target, cacheKey);
      if (searched === "stop") break;
      continue;
    }
    if (response.status === 404) {
      const issue = { state: "closed", labels: [] };
      await writeCache(kv, cacheKey, { at: now, issue });
      consider(target.id, "github_closed");
      continue;
    }
    if (!response.ok) continue;
    let issue = null;
    try { issue = await response.json(); } catch { issue = null; }
    if (!issue) continue;
    await remember(cacheKey, target, issue);
  }
  return closures;
}

async function syncLeadCompetition(env, competition) {
  if (!competition) return;
  const observed = typeof competition.size === "number" ? competition.size : Object.keys(competition).length;
  if (!observed) return;
  try {
    const jobs = await readLeadJobs(env?.GUILD);
    let changed = false;
    const next = jobs.map((job) => {
      const id = String(job?.id || "").replace(/^draft-/, "");
      const comments = commentsOf(competition, id);
      if (comments == null) return job;
      if (parseCount(job?.competingProposals) === comments) return job;
      changed = true;
      return { ...job, competingProposals: comments };
    });
    if (changed) await writeLeadJobs(env.GUILD, next);
  } catch {
    // Competition sync must not fail the dead-job sweep.
  }
}

export async function sweepDeadJobs(env, deps = {}) {
  const now = deps.now || Date.now();
  const fetchImpl = deps.fetchImpl || env?.GUILD_FETCH || globalThis.fetch;
  let jobs = [];
  let watch = [];
  try { jobs = await guildJobs(env); } catch { jobs = []; }
  try { watch = await deskCall(env, "watchJobs", { now }) || []; } catch { watch = []; }
  const competition = new Map();
  const closed = await planDeadJobs({ jobs, watch, kv: env?.GUILD, fetchImpl, env, now, competition });
  await syncLeadCompetition(env, competition);
  if (!closed.length) return { ok: true, released: 0 };
  try {
    const result = await deskCall(env, "closeDeadJobs", { closed, now });
    console.log(JSON.stringify({ event: "guild.dead_jobs", result: "closed", count: result?.released || 0 }));
    return result;
  } catch {
    console.log(JSON.stringify({ event: "guild.dead_jobs", result: "error" }));
    return { ok: false, released: 0 };
  }
}
