// Read-only capture of a program page's reward table.
// The raw text is stored on the lead. The existing reward-floor parser reads it.
// A maximum, a pool, and an "up to" line stay out of the floor.

import { canonicalUrl, readLeadJobs, writeLeadJobs } from "./leads.mjs";
import { presentJob } from "./repo-brief.mjs";
import { rewardFloorOf } from "./reward-floor.mjs";
import { classifyTestMode } from "./test-mode.mjs";

const REWARD_CAP = 4000;
const PAGE_CAP = 500000;
const FETCH_CAP = 40;
const FETCH_WIDTH = 5;
const FETCH_ATTEMPTS = 3;
const SKIP_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "t.co"]);
const X_IGNORE_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "t.co", "pic.twitter.com"]);
const X_STATUS = /(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i;
const PROGRAM_HOSTS = [
  "immunefi.com", "hackenproof.com", "bugcrowd.com", "intigriti.com", "hackerone.com",
  "code4rena.com", "sherlock.xyz", "cantina.xyz", "algora.io",
];
const STOP_LINE = /^(?:rewards body|program overview|project types|view impacts in scope|kyc\/kyb requirement)$/i;
const SEVERITY_WORD = /\b(?:informational|low|medium|high|critical)\b/i;
const MONEY = /(?:\$|US\$)\s?\d|\b\d[\d,]*(?:\.\d+)?\s?[kKmM]?\s+(?:USD|USDC|USDT|DAI|CAD)\b/i;
const GENERIC_GITHUB_OWNERS = new Set([
  "features", "login", "signup", "topics", "orgs", "settings", "about", "pricing",
  "security", "enterprise", "marketplace", "explore", "sponsors", "apps", "collections",
  "events", "trending", "site", "contact", "customer-stories", "solutions", "resources", "readme",
]);
const PLATFORM_GITHUB_OWNERS = new Set([
  "immunefi-team", "bugcrowd", "hackerone", "intigriti", "hackenproof",
  "sherlock-protocol", "code-423n4", "cantinasec", "github",
]);

function decode(text) {
  return text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, digits) => {
      const code = Number(digits);
      return code > 31 && code < 127 ? String.fromCharCode(code) : " ";
    });
}

export function htmlLines(html) {
  let text = String(html || "");
  text = text.replace(/<script[\s\S]*?<\/script>/gi, " ");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, " ");
  text = text.replace(/<[^>]+>/g, "\n");
  text = decode(text);
  return text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function windowHasTable(lines, index, span) {
  const slice = lines.slice(index, index + span);
  const text = slice.join("\n");
  return SEVERITY_WORD.test(text) && MONEY.test(text);
}

function headingStart(lines, pattern, span) {
  for (let index = 0; index < lines.length; index += 1) {
    if (!pattern.test(lines[index])) continue;
    if (windowHasTable(lines, index, span)) return index;
  }
  return -1;
}

// The reward table only. The rest of the page is scope, rules, and prose.
export function rewardTableText(html) {
  const lines = htmlLines(html);
  let start = headingStart(lines, /^rewards by threat level$/i, 48);
  if (start < 0) start = headingStart(lines, /^severity$/i, 12);
  if (start < 0) start = headingStart(lines, /^rewards?$/i, 16);
  if (start < 0) return "";
  const slice = [];
  let sawTable = false;
  for (let index = start; index < lines.length && slice.length < 70; index += 1) {
    if (slice.length > 2 && STOP_LINE.test(lines[index])) break;
    if (sawTable && lines[index].length > 160) break;
    slice.push(lines[index]);
    if (!sawTable && windowHasTable(slice, 0, slice.length)) sawTable = true;
  }
  const text = slice.join(" ");
  if (!SEVERITY_WORD.test(text) || !MONEY.test(text)) return "";
  return text.slice(0, REWARD_CAP);
}

function githubOwnerRepo(owner, name) {
  const repo = String(name || "").replace(/\.git$/i, "");
  const login = String(owner || "").toLowerCase();
  if (!login || !repo || repo === "." || repo === "..") return "";
  if (GENERIC_GITHUB_OWNERS.has(login) || PLATFORM_GITHUB_OWNERS.has(login)) return "";
  return "https://github.com/" + owner + "/" + repo;
}

// First public GitHub repository linked from a program page. Platform and generic
// GitHub paths are ignored. An empty string means the page named no usable repo.
export function githubRepoFromHtml(html) {
  const text = decode(String(html || "")).replace(/\\\//g, "/");
  const pattern = /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/gi;
  let match;
  while ((match = pattern.exec(text))) {
    const repo = githubOwnerRepo(match[1], match[2]);
    if (repo) return repo;
  }
  return "";
}

function adoptProgramRepo(job, html) {
  if (String(job?.repo || "").trim()) return false;
  const repo = githubRepoFromHtml(html);
  if (!repo) return false;
  job.repo = repo;
  job.testMode = classifyTestMode(job);
  const presented = presentJob(job);
  const brief = String(presented?.workBrief || "").trim();
  if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
  return true;
}

function hostOf(value) {
  try { return new URL(String(value || "")).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}

function publicHttps(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  if (url.protocol !== "https:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return "";
  if (host.includes(":") || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return "";
  return url.toString();
}

function leadUrl(job) {
  return publicHttps(job?.programUrl || job?.sourceUrl || "");
}

// Immunefi program pages often omit the in-scope GitHub repo. The /scope/ page lists it.
// Returns "" for non-Immunefi URLs and for URLs that already point at /scope.
export function immunefiScopeUrl(value) {
  const href = publicHttps(value);
  if (!href) return "";
  let url;
  try { url = new URL(href); } catch { return ""; }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "immunefi.com") return "";
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] !== "bug-bounty" || !parts[1]) return "";
  if (parts[2] === "scope") return "";
  if (parts.length === 2 || (parts.length === 3 && parts[2] === "information")) {
    return "https://immunefi.com/bug-bounty/" + parts[1] + "/scope/";
  }
  return "";
}

function isLeadJob(job) {
  return String(job?.id || "").startsWith("lead-");
}

function needsReward(job) {
  return isLeadJob(job) && !Object.hasOwn(job, "reward");
}

function needsRepoCheck(job) {
  return isLeadJob(job)
    && !String(job?.repo || "").trim()
    && !Object.hasOwn(job, "repoChecked");
}

function needsScopeRepoCheck(job) {
  return isLeadJob(job)
    && !String(job?.repo || "").trim()
    && Object.hasOwn(job, "repoChecked")
    && !Object.hasOwn(job, "scopeRepoChecked")
    && Boolean(immunefiScopeUrl(leadUrl(job)));
}

function xStatusId(url) {
  const match = String(url || "").match(X_STATUS);
  return match ? match[1] : "";
}

function needsXResolve(job) {
  return isLeadJob(job)
    && !String(job?.repo || "").trim()
    && !Object.hasOwn(job, "xResolved")
    && Boolean(xStatusId(leadUrl(job)));
}

function xReadToken(env) {
  return String(env?.X_BEARER_TOKEN || env?.X_OAUTH2_USER_TOKEN || "");
}

function ignoredXHost(host) {
  if (!host) return true;
  if (X_IGNORE_HOSTS.has(host)) return true;
  return host.endsWith(".x.com") || host.endsWith(".twitter.com");
}

function programHost(host) {
  return PROGRAM_HOSTS.some((item) => host === item || host.endsWith("." + item));
}

function tweetEntityUrls(tweet) {
  return [...(tweet?.note_tweet?.entities?.urls || []), ...(tweet?.entities?.urls || [])];
}

function expandedTweetText(tweet) {
  let text = String(tweet?.note_tweet?.text || tweet?.text || "");
  for (const row of tweetEntityUrls(tweet)) {
    if (row?.url && row?.expanded_url) text = text.split(row.url).join(row.expanded_url);
  }
  return text;
}

function collectTweetUrls(tweet) {
  const found = [];
  const seen = new Set();
  const push = (value) => {
    const cleaned = String(value || "").replace(/[),.;:]+$/g, "");
    const url = publicHttps(cleaned);
    if (!url || seen.has(url)) return;
    seen.add(url);
    found.push(url);
  };
  for (const row of tweetEntityUrls(tweet)) {
    if (row?.expanded_url) push(row.expanded_url);
  }
  for (const match of expandedTweetText(tweet).match(/https:\/\/[^\s)>"']+/gi) || []) push(match);
  return found;
}

function githubRepoFromUrl(value) {
  try {
    const parts = new URL(String(value || "")).pathname.split("/").filter(Boolean);
    return githubOwnerRepo(parts[0], parts[1]);
  } catch {
    return "";
  }
}

function pickTweetTargets(urls) {
  let programUrl = "";
  let fallback = "";
  let repo = "";
  for (const url of urls) {
    const host = hostOf(url);
    if (ignoredXHost(host)) continue;
    if (host === "github.com") {
      if (!repo) repo = githubRepoFromUrl(url);
      continue;
    }
    if (!programUrl && programHost(host)) programUrl = url;
    else if (!fallback) fallback = url;
  }
  return { programUrl: programUrl || fallback, repo };
}

function applyXTargets(job, targets) {
  if (targets.repo && !String(job?.repo || "").trim()) {
    job.repo = targets.repo;
    job.testMode = classifyTestMode(job);
    const presented = presentJob(job);
    const brief = String(presented?.workBrief || "").trim();
    if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
  }
  if (targets.programUrl) {
    job.programUrl = canonicalUrl(targets.programUrl) || targets.programUrl;
    job.testMode = classifyTestMode(job);
  }
}

function finishXResolve(job) {
  job.xResolved = true;
  delete job.xResolveAttempts;
}

async function fetchTweet(fetchImpl, id, token) {
  let response;
  try {
    response = await fetchImpl(
      "https://api.x.com/2/tweets/" + encodeURIComponent(id) + "?tweet.fields=text,entities,note_tweet",
      {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(8000),
      },
    );
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (!response?.ok) return { retry: false, tweet: null };
  try {
    const payload = await response.json();
    return { retry: false, tweet: payload?.data || null };
  } catch {
    return { retry: true };
  }
}

function remember(job, text) {
  job.reward = String(text || "").slice(0, REWARD_CAP);
  job.rewardFloor = rewardFloorOf(job);
  delete job.rewardAttempts;
}

function applyFetchedReward(job, text) {
  const incoming = String(text || "");
  if (!Object.hasOwn(job, "reward") || (!String(job.reward || "").trim() && incoming.trim())) {
    remember(job, incoming);
    return;
  }
  delete job.rewardAttempts;
}

function finishRepoCheck(job) {
  job.repoChecked = true;
  delete job.rewardAttempts;
  delete job.scopeRepoChecked;
  delete job.scopeRepoAttempts;
}

function finishScopeRepoCheck(job) {
  job.scopeRepoChecked = true;
  delete job.scopeRepoAttempts;
}

async function fetchRewardPage(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return null;
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return null;
  if (!response?.ok) return { text: "", html: "" };
  let html = "";
  try { html = await response.text(); } catch { return null; }
  const page = String(html).slice(0, PAGE_CAP);
  return { text: rewardTableText(page), html: page };
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index]);
    }
  }
  const width = Math.min(limit, items.length);
  if (!width) return results;
  await Promise.all(Array.from({ length: width }, () => next()));
  return results;
}

// Fills reward text on leads that do not have it yet. One pass, then the cron stops asking.
// Existing leads that already stored a reward still get one repo-discovery pass.
// Immunefi leads with no repo after that pass get one /scope/ page read, including a one-time backfill.
// An X-only paid lead is resolved once to a program page or GitHub repo when a read token is present.
// A failed read is tried again, up to a few times. Pages with no table stay at a null floor.
export async function refreshLeadRewards(env, fetchImpl = env?.GUILD_FETCH || fetch, _now = Date.now()) {
  const kv = env?.GUILD?.get ? env.GUILD : env;
  if (!kv?.get || !kv?.put || typeof fetchImpl !== "function") return { checked: 0, filled: 0 };
  const jobs = await readLeadJobs(kv);
  if (!jobs.length) return { checked: 0, filled: 0 };
  let changed = false;
  const xProgramReady = new Set();
  const token = xReadToken(env);
  if (token) {
    const xPending = [];
    for (const job of jobs) {
      if (!needsXResolve(job)) continue;
      if (xPending.length >= FETCH_CAP) continue;
      xPending.push({ job, id: xStatusId(leadUrl(job)) });
    }
    const tweets = await mapLimit(xPending, FETCH_WIDTH, (row) => fetchTweet(fetchImpl, row.id, token));
    for (let index = 0; index < xPending.length; index += 1) {
      const job = xPending[index].job;
      const result = tweets[index];
      if (result?.retry) {
        job.xResolveAttempts = Math.min(FETCH_ATTEMPTS, (Number(job.xResolveAttempts) || 0) + 1);
        if (job.xResolveAttempts >= FETCH_ATTEMPTS) finishXResolve(job);
        changed = true;
        continue;
      }
      const targets = pickTweetTargets(collectTweetUrls(result?.tweet));
      applyXTargets(job, targets);
      finishXResolve(job);
      if (targets.programUrl) xProgramReady.add(job);
      changed = true;
    }
  }
  const pending = [];
  for (const job of jobs) {
    const rewardNeeded = needsReward(job);
    const repoNeeded = needsRepoCheck(job);
    const fromX = xProgramReady.has(job);
    if (!rewardNeeded && !repoNeeded && !fromX) continue;
    const url = leadUrl(job);
    const host = hostOf(url);
    if (!url || SKIP_HOSTS.has(host)) {
      if (rewardNeeded) remember(job, "");
      finishRepoCheck(job);
      changed = true;
      continue;
    }
    if (pending.length >= FETCH_CAP) continue;
    pending.push({ job, url });
  }
  const repoCheckedAtStart = new Set(jobs.filter((job) => Object.hasOwn(job, "repoChecked")));
  const pages = await mapLimit(pending, FETCH_WIDTH, (row) => fetchRewardPage(fetchImpl, row.url));
  let filled = 0;
  const mainPageRead = new Set();
  for (let index = 0; index < pending.length; index += 1) {
    const job = pending[index].job;
    const page = pages[index];
    if (page == null) {
      job.rewardAttempts = Math.min(FETCH_ATTEMPTS, (Number(job.rewardAttempts) || 0) + 1);
      if (job.rewardAttempts >= FETCH_ATTEMPTS) {
        if (!Object.hasOwn(job, "reward")) remember(job, "");
        finishRepoCheck(job);
      }
      changed = true;
      continue;
    }
    applyFetchedReward(job, page.text);
    adoptProgramRepo(job, page.html);
    finishRepoCheck(job);
    mainPageRead.add(job);
    if (job.rewardFloor) filled += 1;
    changed = true;
  }
  const scopePending = [];
  const scopeBudget = Math.max(0, FETCH_CAP - pending.length);
  for (const job of jobs) {
    if (!needsScopeRepoCheck(job)) {
      if (
        isLeadJob(job)
        && Object.hasOwn(job, "repoChecked")
        && !String(job?.repo || "").trim()
        && !Object.hasOwn(job, "scopeRepoChecked")
        && hostOf(leadUrl(job)) === "immunefi.com"
        && !immunefiScopeUrl(leadUrl(job))
      ) {
        finishScopeRepoCheck(job);
        changed = true;
      }
      continue;
    }
    if (!repoCheckedAtStart.has(job) && !mainPageRead.has(job)) continue;
    if (scopePending.length >= scopeBudget) continue;
    scopePending.push({ job, url: immunefiScopeUrl(leadUrl(job)) });
  }
  const scopePages = await mapLimit(scopePending, FETCH_WIDTH, (row) => fetchRewardPage(fetchImpl, row.url));
  for (let index = 0; index < scopePending.length; index += 1) {
    const job = scopePending[index].job;
    const page = scopePages[index];
    if (page == null) {
      job.scopeRepoAttempts = Math.min(FETCH_ATTEMPTS, (Number(job.scopeRepoAttempts) || 0) + 1);
      if (job.scopeRepoAttempts >= FETCH_ATTEMPTS) finishScopeRepoCheck(job);
      changed = true;
      continue;
    }
    adoptProgramRepo(job, page.html);
    finishScopeRepoCheck(job);
    changed = true;
  }
  if (changed) await writeLeadJobs(kv, jobs);
  return { checked: pending.length + scopePending.length, filled };
}
