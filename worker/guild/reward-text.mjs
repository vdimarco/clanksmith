// Read-only capture of a program page's reward table.
// The raw text is stored on the lead. The existing reward-floor parser reads it.
// A maximum, a pool, and an "up to" line stay out of the floor.

import { readLeadJobs, writeLeadJobs } from "./leads.mjs";
import { presentJob } from "./repo-brief.mjs";
import { rewardFloorOf } from "./reward-floor.mjs";
import { classifyTestMode } from "./test-mode.mjs";

const REWARD_CAP = 4000;
const PAGE_CAP = 500000;
const FETCH_CAP = 40;
const FETCH_WIDTH = 5;
const FETCH_ATTEMPTS = 3;
const SKIP_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "t.co"]);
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
// A failed read is tried again, up to a few times. Pages with no table stay at a null floor.
export async function refreshLeadRewards(env, fetchImpl = env?.GUILD_FETCH || fetch, _now = Date.now()) {
  const kv = env?.GUILD?.get ? env.GUILD : env;
  if (!kv?.get || !kv?.put || typeof fetchImpl !== "function") return { checked: 0, filled: 0 };
  const jobs = await readLeadJobs(kv);
  if (!jobs.length) return { checked: 0, filled: 0 };
  let changed = false;
  const pending = [];
  for (const job of jobs) {
    const rewardNeeded = needsReward(job);
    const repoNeeded = needsRepoCheck(job);
    if (!rewardNeeded && !repoNeeded) continue;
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
  const pages = await mapLimit(pending, FETCH_WIDTH, (row) => fetchRewardPage(fetchImpl, row.url));
  let filled = 0;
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
    if (job.rewardFloor) filled += 1;
    changed = true;
  }
  if (changed) await writeLeadJobs(kv, jobs);
  return { checked: pending.length, filled };
}
