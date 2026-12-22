// Read-only capture of a program page's reward table.
// The raw text is stored on the lead. The existing reward-floor parser reads it.
// A maximum, a pool, and an "up to" line stay out of the floor.

import { quotedBounty } from "./bounty.mjs";
import { canonicalUrl, dedupeLeadJobs, readLeadJobs, writeLeadJobs } from "./leads.mjs";
import { presentJob } from "./repo-brief.mjs";
import { rewardFloorOf } from "./reward-floor.mjs";
import { classifyTestMode } from "./test-mode.mjs";

const REWARD_CAP = 4000;
const PAGE_CAP = 500000;
const FETCH_CAP = 40;
const FETCH_WIDTH = 5;
const FETCH_ATTEMPTS = 3;
const TCO_CAP = 3;
const TCO_HOPS = 2;
const SKIP_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "t.co"]);
const X_IGNORE_HOSTS = new Set(["x.com", "twitter.com", "mobile.twitter.com", "t.co", "pic.twitter.com"]);
const MATCH_STOP = new Set([
  "bug", "bounty", "bounties", "program", "programs", "the", "and", "for", "with", "from",
  "paid", "reward", "rewards", "audit", "contest", "competition", "smart", "contract",
  "contracts", "web", "new", "tier", "immunefi", "hackenproof", "sherlock", "bugcrowd",
]);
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
  "sherlock-protocol", "sherlock-audit", "code-423n4", "cantinasec", "github",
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
  if (login === "hackenproof" || login.startsWith("hackenproof")) return "";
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
  if (match) return match[1];
  const bare = String(url || "").match(/(?:x|twitter)\.com\/i\/status\/(\d+)/i);
  return bare ? bare[1] : "";
}

function xLeadId(job) {
  return xStatusId(leadUrl(job))
    || xStatusId(job?.sourceUrl)
    || xStatusId(job?.sourcePostUrl)
    || xStatusId(job?.programUrl);
}

function decodePathPart(part) {
  try { return decodeURIComponent(String(part || "")); }
  catch { return String(part || ""); }
}

function parsedHttpsUrl(value) {
  const href = publicHttps(value);
  if (!href) return null;
  try { return new URL(href); } catch { return null; }
}

function urlPathParts(url) {
  return url.pathname.split("/").filter(Boolean).map((part) => decodePathPart(part).trim().toLowerCase());
}

// Generic listing pages are not a resolved program. Query strings and trailing
// slashes are ignored so stored catalog URLs still match.
export function platformIndexUrl(value) {
  const url = parsedHttpsUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = urlPathParts(url).join("/");
  if (host === "sherlock.xyz" || host === "audits.sherlock.xyz" || host === "app.sherlock.xyz") {
    return path === "bug-bounties" || path === "contests"
      || path === "audits/bug-bounties" || path === "audits/contests";
  }
  if (host === "intigriti.com" || host === "app.intigriti.com") {
    return path === "programs" || path === "researcher/programs";
  }
  if (host === "bugcrowd.com") return path === "engagements" || path === "programs";
  if (host === "hackenproof.com") return path === "programs" || path === "audit-programs";
  if (host === "immunefi.com") return path === "bug-bounty" || path === "bounty";
  if (host === "cantina.xyz") return path === "bounties";
  if (host === "code4rena.com") return path === "audits";
  return false;
}

function intigritiHost(value) {
  const url = parsedHttpsUrl(value);
  if (!url) return false;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  return host === "intigriti.com" || host === "app.intigriti.com";
}

function malformedIntigritiProgramUrl(value) {
  if (!intigritiHost(value) || platformIndexUrl(value)) return false;
  const url = parsedHttpsUrl(value);
  if (!url) return false;
  const parts = urlPathParts(url);
  if (!parts.includes("programs") || parts.length < 3) return false;
  return !intigritiProgramPath(value);
}

function spacedIntigritiProgramUrl(value) {
  if (!intigritiHost(value)) return false;
  const raw = String(value || "");
  let path = raw;
  try { path = new URL(raw.trim()).pathname; } catch { /* keep the raw value */ }
  return /(?:%20|\s)/i.test(path) || /(?:%20|\s)/i.test(raw);
}

function stuckPlatformLead(job) {
  for (const value of [job?.programUrl, job?.url, job?.sourceUrl]) {
    if (platformIndexUrl(value) || malformedIntigritiProgramUrl(value) || spacedIntigritiProgramUrl(value)) {
      return true;
    }
  }
  return false;
}

function platformAlreadyResolved(job) {
  return Object.hasOwn(job, "sherlockResolved")
    || Object.hasOwn(job, "intigritiResolved")
    || Object.hasOwn(job, "bugcrowdResolved")
    || Object.hasOwn(job, "hackenproofResolved")
    || Object.hasOwn(job, "immunefiResolved");
}

function needsPlatformIndexBackfill(job) {
  return isLeadJob(job)
    && platformAlreadyResolved(job)
    && !Object.hasOwn(job, "platformIndexBackfill")
    && stuckPlatformLead(job);
}

function stampPlatformIndexBackfill(job) {
  job.platformIndexBackfill = true;
}

function hasResolvedProgram(job) {
  const url = publicHttps(job?.programUrl || "");
  if (!url) return false;
  if (xStatusId(url)) return false;
  if (platformIndexUrl(url)) return false;
  if (intigritiHost(url) && !intigritiProgramPath(url)) return false;
  const host = hostOf(url);
  return Boolean(host) && !SKIP_HOSTS.has(host) && !ignoredXHost(host);
}

function unresolvedXLead(job) {
  return isLeadJob(job)
    && !String(job?.repo || "").trim()
    && !hasResolvedProgram(job)
    && Boolean(xLeadId(job));
}

function needsXResolve(job) {
  return unresolvedXLead(job) && !Object.hasOwn(job, "xResolved");
}

function needsXOembedBackfill(job) {
  return unresolvedXLead(job)
    && Object.hasOwn(job, "xResolved")
    && !Object.hasOwn(job, "xOembedResolved");
}

const SHERLOCK_API = "https://mainnet-contest.sherlock.xyz/bug_bounties";
const SHERLOCK_CONTESTS = "https://mainnet-contest.sherlock.xyz/contests";
const SHERLOCK_PAGE_CAP = 10;
const SHERLOCK_CONTEST_PAGE_CAP = 10;
const SHERLOCK_NAME_STRIP = [
  "bug bounty program", "bug bounties", "bug bounty", "bounty program", "on sherlock", "sherlock", "program",
];
const SHERLOCK_REWARD_HEAD = /^(?:reward amounts|reward structure|severity and rewards|rewards)$/i;
const SHERLOCK_REWARD_STOP = /^(?:scope|out of scope|platform rules|disclosure policy|testing|prohibited actions)$/i;

function sherlockHost(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "sherlock.xyz" && host !== "audits.sherlock.xyz" && host !== "app.sherlock.xyz") return "";
  return host;
}

function sherlockPathId(value, key) {
  if (!sherlockHost(value)) return "";
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  const parts = url.pathname.split("/").filter(Boolean).map((part) => part.toLowerCase());
  const index = parts.lastIndexOf(key);
  const id = index >= 0 ? parts[index + 1] : "";
  return /^\d+$/.test(id) ? id : "";
}

// Sherlock program pages use /bug-bounties/<id> on audits, app, or the apex host.
export function sherlockBountyId(value) {
  return sherlockPathId(value, "bug-bounties");
}

export function sherlockContestId(value) {
  return sherlockPathId(value, "contests");
}

function sherlockLeadId(job) {
  return sherlockBountyId(job?.programUrl)
    || sherlockBountyId(job?.url)
    || sherlockBountyId(job?.sourceUrl);
}

function sherlockLeadContestId(job) {
  return sherlockContestId(job?.programUrl)
    || sherlockContestId(job?.url)
    || sherlockContestId(job?.sourceUrl);
}

function isSherlockLead(job) {
  const payer = String(job?.payerName || job?.payer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (payer === "sherlock") return true;
  if (String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "") === "sherlock") return true;
  const blob = [job?.title, job?.url, job?.programUrl, job?.sourceUrl, job?.sourcePostUrl].filter(Boolean).join(" ");
  return /\bsherlock\b/i.test(blob) || /sherlock\.xyz/i.test(blob);
}

function missingSherlockReward(job) {
  const floor = job?.rewardFloor;
  const hasFloor = Boolean(floor && typeof floor === "object" && floor.amount && floor.currency);
  return !hasFloor || !String(job?.reward || "").trim();
}

function sherlockLeadKnown(job) {
  return Boolean(sherlockLeadId(job) || sherlockLeadContestId(job) || isSherlockLead(job));
}

function needsSherlockResolve(job) {
  if (!isLeadJob(job) || !sherlockLeadKnown(job)) return false;
  if (needsPlatformIndexBackfill(job) && Object.hasOwn(job, "sherlockResolved")) return true;
  if (Object.hasOwn(job, "sherlockResolved")) {
    if (Object.hasOwn(job, "sherlockRewardResolved")) return false;
    if (missingSherlockReward(job)) return true;
    return !hasResolvedProgram(job) && !String(job?.repo || "").trim();
  }
  if (sherlockLeadId(job) || sherlockLeadContestId(job)) return true;
  if (String(job?.repo || "").trim()) return false;
  return isSherlockLead(job) && !hasResolvedProgram(job);
}

function normalizeSherlockName(value) {
  let text = String(value || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of SHERLOCK_NAME_STRIP) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  return text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function sherlockNameMatch(leadName, programName) {
  if (!leadName || !programName || leadName.length < 3 || programName.length < 3) return "";
  if (leadName === programName) return "exact";
  if (programName.startsWith(leadName + " ") || leadName.startsWith(programName + " ")) return "prefix";
  return "";
}

function matchSherlockProgram(job, items) {
  const leadName = normalizeSherlockName(job?.title);
  const exact = [];
  const prefix = [];
  for (const item of Array.isArray(items) ? items : []) {
    const kind = sherlockNameMatch(leadName, normalizeSherlockName(item?.title));
    if (kind === "exact") exact.push(item);
    else if (kind === "prefix") prefix.push(item);
  }
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  if (prefix.length === 1) return prefix[0];
  return null;
}

function sherlockRepoFromDetail(detail) {
  const chunks = [];
  const pushScope = (rows) => {
    if (typeof rows === "string") chunks.push(rows);
    else chunks.push(JSON.stringify(rows || []));
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row?.repo_name) chunks.push("https://github.com/" + String(row.repo_name).replace(/^\/+/, ""));
      if (row?.url) chunks.push(String(row.url));
    }
  };
  pushScope(detail?.covered_scope);
  pushScope(detail?.extra_scope);
  pushScope(detail?.url_scope);
  chunks.push(String(detail?.description || ""));
  return githubRepoFromHtml(chunks.join("\n"));
}

function sherlockHeading(line) {
  return String(line || "").replace(/[*#]/g, "").replace(/\s+/g, " ").trim();
}

// Keep the stated reward section. A program maximum stays in the text so the
// floor parser can ignore it. The payout field is a cap and is not copied in.
export function sherlockRewardText(detail) {
  const lines = String(detail?.description || "").split(/\n/);
  let start = -1;
  for (const pattern of [/^reward amounts$/i, /^reward structure$/i, /^rewards$/i, SHERLOCK_REWARD_HEAD]) {
    for (let index = 0; index < lines.length; index += 1) {
      if (pattern.test(sherlockHeading(lines[index]))) {
        start = index;
        break;
      }
    }
    if (start >= 0) break;
  }
  if (start < 0) return "";
  const slice = [];
  for (let index = start; index < lines.length; index += 1) {
    const raw = lines[index];
    const heading = sherlockHeading(raw);
    const marked = /^\s{0,3}#{1,2}\s/.test(raw) || /^\*\*[^*].*\*\*$/.test(String(raw || "").trim());
    if (index > start && marked && SHERLOCK_REWARD_STOP.test(heading)) break;
    if (index > start && /^\s{0,3}##\s/.test(raw) && !/reward|severity/i.test(heading)) break;
    slice.push(String(raw || "").replace(/\*\*/g, "").trim());
    if (slice.join("\n").length >= REWARD_CAP) break;
  }
  const text = slice.filter(Boolean).join("\n").slice(0, REWARD_CAP);
  if (!text) return "";
  const currency = bountyCurrency(detail?.display_currency || detail?.token);
  if (currency && !new RegExp("\\b" + currency + "\\b|\\bUSD\\b|\\$", "i").test(text) && /\d/.test(text)) {
    return (text + "\n" + currency).slice(0, REWARD_CAP);
  }
  return text;
}

function applySherlockRewards(job, detail) {
  const text = sherlockRewardText(detail);
  if (text && (!Object.hasOwn(job, "reward") || !String(job.reward || "").trim())) {
    job.reward = text;
  }
  const floor = rewardFloorOf(job);
  job.rewardFloor = floor;
}

function adoptSherlockRepo(job, repo) {
  if (!repo || String(job?.repo || "").trim()) return;
  job.repo = repo;
  const presented = presentJob(job);
  const brief = String(presented?.workBrief || "").trim();
  if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
}

function applySherlockDetail(job, detail) {
  const id = String(detail?.id || "").trim();
  if (/^\d+$/.test(id) && !hasResolvedProgram(job)) {
    job.programUrl = "https://audits.sherlock.xyz/bug-bounties/" + id;
  }
  applySherlockRewards(job, detail);
  adoptSherlockRepo(job, sherlockRepoFromDetail(detail));
  job.testMode = classifyTestMode(job);
}

function sherlockContestRepo(detail) {
  const chunks = [
    String(detail?.description || ""),
    String(detail?.short_description || ""),
    JSON.stringify(detail?.scope || []),
  ];
  return githubRepoFromHtml(chunks.join("\n"));
}

function applySherlockContestDetail(job, detail) {
  const id = String(detail?.id || "").trim();
  if (/^\d+$/.test(id) && !hasResolvedProgram(job)) {
    job.programUrl = "https://audits.sherlock.xyz/contests/" + id;
  }
  applySherlockRewards(job, detail);
  adoptSherlockRepo(job, sherlockContestRepo(detail));
  job.testMode = classifyTestMode(job);
}

function sherlockContestOpen(row) {
  if (row?.private === true) return false;
  const label = String(row?.type_label || "").toLowerCase();
  return !/\bprivate\b/.test(label);
}

async function fetchSherlockJson(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (status === 404 || !response?.ok) return { retry: false, payload: null };
  try {
    return { retry: false, payload: await response.json() };
  } catch {
    return { retry: false, payload: null };
  }
}

async function loadSherlockPages(fetchImpl, cache, api, pageCap) {
  if (cache.items || cache.retry) return cache;
  const items = [];
  for (let page = 1; page <= pageCap; page += 1) {
    const result = await fetchSherlockJson(fetchImpl, api + "?page=" + page);
    if (result.retry) {
      cache.retry = true;
      return cache;
    }
    const rows = Array.isArray(result.payload?.items) ? result.payload.items : [];
    items.push(...rows);
    if (!result.payload?.next_page || !rows.length) break;
  }
  cache.items = items;
  return cache;
}

async function loadSherlockList(fetchImpl, cache) {
  return loadSherlockPages(fetchImpl, cache, SHERLOCK_API, SHERLOCK_PAGE_CAP);
}

async function loadSherlockContests(fetchImpl, cache) {
  return loadSherlockPages(fetchImpl, cache, SHERLOCK_CONTESTS, SHERLOCK_CONTEST_PAGE_CAP);
}

const INTIGRITI_API = "https://app.intigriti.com/api/core/public/programs";
const INTIGRITI_JSON_CAP = 2000000;
const INTIGRITI_NAME_STRIP = [
  "bug bounty program", "bug bounties", "bug bounty", "bounty program", "on intigriti", "intigriti", "program",
];

export function intigritiProgramPath(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "intigriti.com" && host !== "app.intigriti.com") return null;
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodePathPart(part).trim().toLowerCase());
  const index = parts.lastIndexOf("programs");
  const companyHandle = index >= 0 ? parts[index + 1] : "";
  const handle = index >= 0 ? parts[index + 2] : "";
  if (!companyHandle || !handle || handle === "detail") return null;
  // Intigriti company handles can contain spaces, stored as %20 in the path.
  if (!/^[a-z0-9][a-z0-9 _-]*$/.test(companyHandle) || !/^[a-z0-9][a-z0-9_-]*$/.test(handle)) return null;
  return { companyHandle, handle };
}

function intigritiLeadPath(job) {
  return intigritiProgramPath(job?.programUrl)
    || intigritiProgramPath(job?.url)
    || intigritiProgramPath(job?.sourceUrl);
}

function isIntigritiLead(job) {
  const payer = String(job?.payerName || job?.payer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (payer === "intigriti") return true;
  if (String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "") === "intigriti") return true;
  const blob = [job?.title, job?.url, job?.programUrl, job?.sourceUrl, job?.sourcePostUrl].filter(Boolean).join(" ");
  return /\bintigriti\b/i.test(blob) || /intigriti\.com/i.test(blob);
}

function missingIntigritiReward(job) {
  const price = quotedBounty(job);
  return !price.amount || !price.currency;
}

function needsIntigritiResolve(job) {
  if (!isLeadJob(job)) return false;
  if (needsPlatformIndexBackfill(job) && Object.hasOwn(job, "intigritiResolved")) return true;
  if (Object.hasOwn(job, "intigritiResolved")) return false;
  if (intigritiLeadPath(job)) {
    return !String(job?.repo || "").trim() || missingIntigritiReward(job);
  }
  if (String(job?.repo || "").trim()) return false;
  return isIntigritiLead(job) && !hasResolvedProgram(job);
}

function normalizeIntigritiName(value) {
  let text = String(value || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of INTIGRITI_NAME_STRIP) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  return text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function intigritiPaid(row) {
  return Number(row?.maxBounty?.value) > 0;
}

function intigritiVdp(row) {
  const blob = [row?.handle, row?.name].filter(Boolean).join(" ").toLowerCase();
  return /\bvdp\b/.test(blob) || !intigritiPaid(row);
}

function uniqueIntigritiRows(rows) {
  const unique = [];
  const seen = new Set();
  for (const row of rows) {
    const key = String(row?.companyHandle || "") + "/" + String(row?.handle || "");
    if (!row?.companyHandle || !row?.handle || seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function preferPaidIntigriti(rows) {
  let pool = uniqueIntigritiRows(rows);
  const paid = pool.filter(intigritiPaid);
  if (paid.length) pool = paid;
  const open = pool.filter((row) => !intigritiVdp(row));
  if (open.length) pool = open;
  return pool.length === 1 ? pool[0] : null;
}

function intigritiFieldMatch(leadName, row, fields) {
  for (const field of fields) {
    const kind = sherlockNameMatch(leadName, normalizeIntigritiName(row?.[field]));
    if (kind) return kind;
  }
  return "";
}

function matchIntigritiProgram(job, items) {
  const leadName = normalizeIntigritiName(job?.title);
  if (!leadName || leadName.length < 3) return null;
  const rows = Array.isArray(items) ? items : [];
  const stages = [
    ["name", "handle"],
    ["companyName", "companyHandle"],
  ];
  for (const fields of stages) {
    const exact = [];
    const prefix = [];
    for (const row of rows) {
      const kind = intigritiFieldMatch(leadName, row, fields);
      if (kind === "exact") exact.push(row);
      else if (kind === "prefix") prefix.push(row);
    }
    const picked = preferPaidIntigriti(exact.length ? exact : prefix);
    if (picked) return picked;
    if ((exact.length ? exact : prefix).length > 1) return null;
  }
  return null;
}

function bountyAmount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return "";
  return String(amount).replace(/\.0+$/, "");
}

function bountyCurrency(value) {
  const currency = String(value || "").trim().toUpperCase();
  return /^[A-Z][A-Z0-9]{1,11}$/.test(currency) ? currency : "";
}

function intigritiBoundsFromTables(detail) {
  let min = null;
  let max = null;
  let currency = "";
  const tables = Array.isArray(detail?.bountyTables) ? detail.bountyTables : [];
  for (const table of tables) {
    const rows = Array.isArray(table?.content?.bountyRows) ? table.content.bountyRows : [];
    for (const row of rows) {
      const ranges = Array.isArray(row?.bountyRanges) ? row.bountyRanges : [];
      for (const range of ranges) {
        const low = Number(range?.minBounty?.value);
        const high = Number(range?.maxBounty?.value);
        const code = bountyCurrency(range?.minBounty?.currency || range?.maxBounty?.currency || table?.content?.currency);
        if (Number.isFinite(low) && low > 0 && (min == null || low < min)) {
          min = low;
          currency = code || currency;
        }
        if (Number.isFinite(high) && high > 0 && (max == null || high > max)) {
          max = high;
          currency = code || currency;
        }
      }
    }
  }
  if (min == null && max == null) return null;
  return {
    minBounty: { value: min == null ? max : min, currency },
    maxBounty: { value: max == null ? min : max, currency },
  };
}

function intigritiRewardSource(detail, catalogRow) {
  if (catalogRow?.minBounty || catalogRow?.maxBounty) return catalogRow;
  if (detail?.minBounty || detail?.maxBounty) return detail;
  return intigritiBoundsFromTables(detail);
}

function applyIntigritiRewards(job, source) {
  if (!source || !missingIntigritiReward(job)) return;
  const min = bountyAmount(source?.minBounty?.value);
  const max = bountyAmount(source?.maxBounty?.value);
  const currency = bountyCurrency(source?.minBounty?.currency || source?.maxBounty?.currency);
  const floor = min || max;
  if (!floor || !currency) return;
  job.amount = floor;
  job.currency = currency;
  job.payLine = (max && max !== floor ? floor + "-" + max : floor) + " " + currency;
  job.amounts = [{ amount: floor, currency, tier: "low" }];
  const reward = "min " + floor + " " + currency + (max ? " max " + max + " " + currency : "");
  if (!Object.hasOwn(job, "reward") || !String(job.reward || "").trim()) {
    job.reward = reward.slice(0, REWARD_CAP);
  }
  job.rewardFloor = { amount: floor, currency, source: "minBounty " + floor + " " + currency };
}

function applyIntigritiDetail(job, detail, catalogRow) {
  const companyHandle = String(detail?.companyHandle || catalogRow?.companyHandle || "").trim();
  const handle = String(detail?.handle || catalogRow?.handle || "").trim();
  if (companyHandle && handle && (!hasResolvedProgram(job) || spacedIntigritiProgramUrl(job?.programUrl))) {
    job.programUrl = "https://app.intigriti.com/programs/"
      + encodeURIComponent(companyHandle) + "/" + encodeURIComponent(handle) + "/detail";
    job.testMode = classifyTestMode(job);
  }
  applyIntigritiRewards(job, intigritiRewardSource(detail, catalogRow));
  if (!String(job?.repo || "").trim()) {
    const repo = githubRepoFromHtml(JSON.stringify(detail || {}));
    if (repo) {
      job.repo = repo;
      const presented = presentJob(job);
      const brief = String(presented?.workBrief || "").trim();
      if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
    }
  }
  job.testMode = classifyTestMode(job);
}

async function fetchIntigritiJson(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (status === 404 || !response?.ok) return { retry: false, payload: null };
  try {
    const text = await response.text();
    if (String(text || "").length > INTIGRITI_JSON_CAP) return { retry: false, payload: null };
    return { retry: false, payload: JSON.parse(text) };
  } catch {
    return { retry: false, payload: null };
  }
}

async function loadIntigritiList(fetchImpl, cache) {
  if (cache.items || cache.retry || cache.loaded) return cache;
  const result = await fetchIntigritiJson(fetchImpl, INTIGRITI_API);
  if (result.retry) {
    cache.retry = true;
    return cache;
  }
  cache.loaded = true;
  cache.items = Array.isArray(result.payload) ? result.payload : [];
  return cache;
}

const BUGCROWD_SEARCH = "https://bugcrowd.com/engagements.json?category=bug_bounty&search=";
const BUGCROWD_JSON_CAP = 2000000;
const BUGCROWD_PAGE_CAP = 3;
const BUGCROWD_RESERVED = new Set(["engagements", "hackers", "programs", "login", "dashboard", "user", "assets"]);
const BUGCROWD_NAME_STRIP = [
  "managed bug bounty engagement", "bug bounty engagement", "bug bounty program", "bug bounties",
  "bug bounty", "bounty program", "on bugcrowd", "bugcrowd", "engagement", "program",
];
const BUGCROWD_CHANGELOG = /\/engagements\/([A-Za-z0-9._-]+)\/changelog\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/gi;

export function bugcrowdEngagementSlug(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "bugcrowd.com") return "";
  const parts = url.pathname.split("/").filter(Boolean).map((part) => part.toLowerCase());
  const index = parts.indexOf("engagements");
  const slug = index >= 0 ? parts[index + 1] : parts[0];
  if (!slug || BUGCROWD_RESERVED.has(slug) || slug === "changelog") return "";
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(slug)) return "";
  return slug;
}

function bugcrowdLeadSlug(job) {
  return bugcrowdEngagementSlug(job?.programUrl)
    || bugcrowdEngagementSlug(job?.url)
    || bugcrowdEngagementSlug(job?.sourceUrl);
}

function isBugcrowdLead(job) {
  const payer = String(job?.payerName || job?.payer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (payer === "bugcrowd") return true;
  if (String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "") === "bugcrowd") return true;
  const blob = [job?.title, job?.url, job?.programUrl, job?.sourceUrl, job?.sourcePostUrl].filter(Boolean).join(" ");
  return /\bbugcrowd\b/i.test(blob) || /bugcrowd\.com/i.test(blob);
}

function missingBugcrowdReward(job) {
  const price = quotedBounty(job);
  return !price.amount || !price.currency;
}

function needsBugcrowdResolve(job) {
  if (!isLeadJob(job)) return false;
  if (needsPlatformIndexBackfill(job) && Object.hasOwn(job, "bugcrowdResolved")) return true;
  if (Object.hasOwn(job, "bugcrowdResolved")) return false;
  if (bugcrowdLeadSlug(job)) {
    return !String(job?.repo || "").trim() || missingBugcrowdReward(job);
  }
  if (String(job?.repo || "").trim()) return false;
  return isBugcrowdLead(job) && !hasResolvedProgram(job);
}

function normalizeBugcrowdName(value) {
  let text = String(value || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of BUGCROWD_NAME_STRIP) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  return text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function bugcrowdSlugName(row) {
  const brief = String(row?.briefUrl || "");
  const slug = brief.split("/").filter(Boolean).pop() || "";
  return normalizeBugcrowdName(slug.replace(/[-_]+/g, " "));
}

function bugcrowdFieldMatch(leadName, row) {
  const names = [row?.name, bugcrowdSlugName(row)];
  for (const field of names) {
    const kind = sherlockNameMatch(leadName, normalizeBugcrowdName(field));
    if (kind) return kind;
  }
  return "";
}

function uniqueBugcrowdRows(rows) {
  const unique = [];
  const seen = new Set();
  for (const row of rows) {
    const slug = bugcrowdEngagementSlug("https://bugcrowd.com" + String(row?.briefUrl || ""));
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    unique.push(row);
  }
  return unique;
}

function matchBugcrowdProgram(job, items) {
  const leadName = normalizeBugcrowdName(job?.title);
  if (!leadName || leadName.length < 3) return null;
  const rows = Array.isArray(items) ? items : [];
  const exact = [];
  const prefix = [];
  for (const row of rows) {
    const kind = bugcrowdFieldMatch(leadName, row);
    if (kind === "exact") exact.push(row);
    else if (kind === "prefix") prefix.push(row);
  }
  const exactUnique = uniqueBugcrowdRows(exact);
  if (exactUnique.length === 1) return exactUnique[0];
  if (exactUnique.length > 1) return null;
  const prefixUnique = uniqueBugcrowdRows(prefix);
  if (prefixUnique.length === 1) return prefixUnique[0];
  return null;
}

function bugcrowdSearchQuery(job) {
  return String(job?.title || job?.task || "").replace(/\s+/g, " ").trim().slice(0, 120);
}

function parseBugcrowdMoney(value) {
  const text = String(value || "");
  const match = text.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  if (!match) return "";
  return bountyAmount(match[1].replace(/,/g, ""));
}

function applyBugcrowdRewards(job, engagement) {
  if (!engagement || !missingBugcrowdReward(job)) return;
  const summary = engagement?.rewardSummary || {};
  const min = parseBugcrowdMoney(summary.minReward);
  const max = parseBugcrowdMoney(summary.maxReward);
  const floor = min || max;
  if (!floor) return;
  const currency = "USD";
  job.amount = floor;
  job.currency = currency;
  job.payLine = (max && max !== floor ? floor + "-" + max : floor) + " " + currency;
  job.amounts = [{ amount: floor, currency, tier: "low" }];
  const reward = "min " + floor + " " + currency + (max ? " max " + max + " " + currency : "");
  if (!Object.hasOwn(job, "reward") || !String(job.reward || "").trim()) {
    job.reward = reward.slice(0, REWARD_CAP);
  }
  job.rewardFloor = { amount: floor, currency, source: "minReward " + floor + " " + currency };
}

function applyBugcrowdAccess(job, engagement) {
  const status = String(engagement?.accessStatus || "").trim().toLowerCase();
  if (status && status !== "open") job.open = false;
  if (engagement?.isPrivate === true) job.open = false;
}

function bugcrowdProgramUrl(briefUrl, slug) {
  const path = String(briefUrl || "").trim();
  if (path.startsWith("/")) return "https://bugcrowd.com" + path.split("?")[0].replace(/\/+$/, "");
  if (slug) return "https://bugcrowd.com/engagements/" + slug;
  return "";
}

export function bugcrowdChangelogPath(html, slug) {
  const text = decode(String(html || "")).replace(/\\\//g, "/");
  const wanted = String(slug || "").toLowerCase();
  let fallback = "";
  let match;
  BUGCROWD_CHANGELOG.lastIndex = 0;
  while ((match = BUGCROWD_CHANGELOG.exec(text))) {
    const foundSlug = String(match[1] || "").toLowerCase();
    const uuid = String(match[2] || "").toLowerCase();
    const path = "/engagements/" + foundSlug + "/changelog/" + uuid;
    if (wanted && foundSlug === wanted) return path;
    if (!fallback) fallback = path;
  }
  return wanted ? "" : fallback;
}

function githubHint(value) {
  const text = String(value || "").trim();
  if (/^github\.com\//i.test(text)) return "https://" + text;
  return text;
}

function bugcrowdRepoFromChangelog(payload) {
  const chunks = [];
  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  const scope = Array.isArray(data?.scope) ? data.scope : [];
  for (const group of scope) {
    if (group?.inScope === false) continue;
    chunks.push(JSON.stringify(group || {}));
    if (group?.descriptionHtml) chunks.push(String(group.descriptionHtml));
    if (group?.description) chunks.push(String(group.description));
    const targets = Array.isArray(group?.targets) ? group.targets : [];
    for (const target of targets) {
      if (target?.uri) chunks.push(githubHint(target.uri));
      if (target?.url) chunks.push(githubHint(target.url));
      if (target?.name) chunks.push(githubHint(target.name));
    }
  }
  chunks.push(String(data?.brief?.description || ""));
  chunks.push(String(data?.brief?.targetsOverview || ""));
  chunks.push(String(data?.brief?.additionalInformation || ""));
  return githubRepoFromHtml(chunks.join("\n"));
}

function applyBugcrowdMatch(job, engagement, changelog) {
  const slug = bugcrowdEngagementSlug("https://bugcrowd.com" + String(engagement?.briefUrl || ""))
    || bugcrowdLeadSlug(job);
  const programUrl = bugcrowdProgramUrl(engagement?.briefUrl, slug);
  if (programUrl && !hasResolvedProgram(job)) {
    job.programUrl = programUrl;
    job.testMode = classifyTestMode(job);
  }
  applyBugcrowdRewards(job, engagement);
  applyBugcrowdAccess(job, engagement);
  if (!String(job?.repo || "").trim()) {
    const repo = bugcrowdRepoFromChangelog(changelog);
    if (repo) {
      job.repo = repo;
      const presented = presentJob(job);
      const brief = String(presented?.workBrief || "").trim();
      if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
    }
  }
  job.testMode = classifyTestMode(job);
}

async function fetchBugcrowdJson(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "application/json" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (status === 404 || !response?.ok) return { retry: false, payload: null };
  try {
    const text = await response.text();
    if (String(text || "").length > BUGCROWD_JSON_CAP) return { retry: false, payload: null };
    return { retry: false, payload: JSON.parse(text) };
  } catch {
    return { retry: false, payload: null };
  }
}

async function fetchBugcrowdHtml(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (!response?.ok) return { retry: false, html: "" };
  try {
    return { retry: false, html: String(await response.text()).slice(0, PAGE_CAP) };
  } catch {
    return { retry: true };
  }
}

async function loadBugcrowdSearch(fetchImpl, cache, query) {
  const key = String(query || "");
  if (!key) return { items: [], retry: false };
  if (cache[key]) return cache[key];
  const items = [];
  for (let page = 1; page <= BUGCROWD_PAGE_CAP; page += 1) {
    const url = BUGCROWD_SEARCH + encodeURIComponent(key) + (page > 1 ? "&page=" + page : "");
    const result = await fetchBugcrowdJson(fetchImpl, url);
    if (result.retry) {
      cache[key] = { items: null, retry: true };
      return cache[key];
    }
    const rows = Array.isArray(result.payload?.engagements) ? result.payload.engagements : [];
    items.push(...rows);
    const total = Number(result.payload?.paginationMeta?.totalCount);
    if (!rows.length || (Number.isFinite(total) && items.length >= total) || rows.length < 24) break;
  }
  cache[key] = { items, retry: false };
  return cache[key];
}

const HACKENPROOF_PROGRAMS = "https://hackenproof.com/programs";
const HACKENPROOF_AUDITS = "https://hackenproof.com/audit-programs";
const HACKENPROOF_RESERVED = new Set(["companies", "weekly", "login", "dashboard"]);
const HACKENPROOF_NAME_STRIP = [
  "hackenproof x", "dualdefense audit contest", "dual defense audit contest", "dualdefense audit",
  "bug bounty program", "bug bounties", "bug bounty", "bounty program", "audit contest",
  "audit competition", "on hackenproof", "hackenproof", "dualdefense", "program", "contest", "audit",
];
const HACKENPROOF_SEARCH_SKIP = new Set([
  "web", "mobile", "ios", "android", "api", "token", "standard", "privacy", "smart", "contract",
  "contracts", "dualdefense", "defense",
]);

export function hackenproofProgramPath(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "hackenproof.com") return null;
  const parts = url.pathname.split("/").filter(Boolean).map((part) => part.toLowerCase());
  const auditIndex = parts.indexOf("audit-programs");
  const programIndex = parts.lastIndexOf("programs");
  const kind = auditIndex >= 0 ? "audit-programs" : (programIndex >= 0 ? "programs" : "");
  const slug = kind === "audit-programs" ? parts[auditIndex + 1] : (programIndex >= 0 ? parts[programIndex + 1] : "");
  if (!kind || !slug || HACKENPROOF_RESERVED.has(slug) || slug === "companies") return null;
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  return { kind, slug };
}

function hackenproofLeadPath(job) {
  return hackenproofProgramPath(job?.programUrl)
    || hackenproofProgramPath(job?.url)
    || hackenproofProgramPath(job?.sourceUrl);
}

function isHackenProofLead(job) {
  const payer = String(job?.payerName || job?.payer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (payer === "hackenproof") return true;
  if (String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "") === "hackenproof") return true;
  const blob = [job?.title, job?.url, job?.programUrl, job?.sourceUrl, job?.sourcePostUrl].filter(Boolean).join(" ");
  return /\bhackenproof\b/i.test(blob) || /hackenproof\.com/i.test(blob);
}

function missingHackenProofReward(job) {
  const price = quotedBounty(job);
  return !price.amount || !price.currency;
}

function needsHackenProofResolve(job) {
  if (!isLeadJob(job)) return false;
  if (needsPlatformIndexBackfill(job) && Object.hasOwn(job, "hackenproofResolved")) return true;
  if (Object.hasOwn(job, "hackenproofResolved")) return false;
  if (hackenproofLeadPath(job)) {
    return !String(job?.repo || "").trim() || missingHackenProofReward(job);
  }
  if (String(job?.repo || "").trim()) return false;
  return isHackenProofLead(job) && !hasResolvedProgram(job);
}

function normalizeHackenProofName(value) {
  let text = String(value || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of HACKENPROOF_NAME_STRIP) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  return text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function hackenproofSlugName(slug) {
  return normalizeHackenProofName(String(slug || "").replace(/[-_]+/g, " "));
}

function hackenproofFieldMatch(leadName, row) {
  const names = [row?.name, row?.title, hackenproofSlugName(row?.slug)];
  for (const field of names) {
    const kind = sherlockNameMatch(leadName, normalizeHackenProofName(field));
    if (kind) return kind;
  }
  return "";
}

function uniqueHackenProofRows(rows) {
  const unique = [];
  const seen = new Set();
  for (const row of rows) {
    const key = String(row?.kind || "") + "/" + String(row?.slug || "");
    if (!row?.slug || seen.has(key)) continue;
    seen.add(key);
    unique.push(row);
  }
  return unique;
}

function matchHackenProofProgram(job, items) {
  const leadName = normalizeHackenProofName(job?.title);
  if (!leadName || leadName.length < 3) return null;
  const rows = Array.isArray(items) ? items : [];
  const exact = [];
  const prefix = [];
  for (const row of rows) {
    const kind = hackenproofFieldMatch(leadName, row);
    if (kind === "exact") exact.push(row);
    else if (kind === "prefix") prefix.push(row);
  }
  const exactUnique = uniqueHackenProofRows(exact);
  if (exactUnique.length === 1) return exactUnique[0];
  if (exactUnique.length > 1) return null;
  const prefixUnique = uniqueHackenProofRows(prefix);
  if (prefixUnique.length === 1) return prefixUnique[0];
  return null;
}

function hackenproofSearchQuery(job) {
  const tokens = normalizeHackenProofName(job?.title || job?.task || "").split(" ").filter(Boolean);
  for (const token of tokens) {
    if (token.length >= 3 && !HACKENPROOF_SEARCH_SKIP.has(token) && !MATCH_STOP.has(token)) return token;
  }
  return tokens[0] || "";
}

function nuxtPayload(html) {
  const match = String(html || "").match(/<script[^>]*id=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

function nuxtValue(data, value, depth = 0) {
  if (depth > 8 || !Array.isArray(data) || !Number.isInteger(value)) return value;
  if (value < 0 || value >= data.length) return value;
  const row = data[value];
  if (Array.isArray(row) && row.length && typeof row[0] === "string"
    && /^(?:Reactive|ShallowReactive|Ref|ShallowRef|EmptyRef)$/.test(row[0])) {
    return nuxtValue(data, row[1], depth + 1);
  }
  return row;
}

function nuxtField(data, row, key) {
  if (!row || typeof row !== "object") return undefined;
  return nuxtValue(data, row[key]);
}

function hackenproofCatalogFromHtml(html, kind) {
  const items = [];
  const seen = new Set();
  const push = (slug, name, extra = {}) => {
    const clean = String(slug || "").toLowerCase();
    if (!clean || HACKENPROOF_RESERVED.has(clean) || seen.has(clean)) return;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(clean)) return;
    seen.add(clean);
    items.push({ kind, slug: clean, name: String(name || clean), ...extra });
  };
  const data = nuxtPayload(html);
  if (Array.isArray(data)) {
    for (const row of data) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      if (!Object.hasOwn(row, "slug") || !Object.hasOwn(row, "name")) continue;
      const slug = String(nuxtField(data, row, "slug") || "");
      const name = String(nuxtField(data, row, "name") || "");
      const reward = nuxtField(data, row, "reward");
      const repoUrl = nuxtField(data, row, "repoUrl") || nuxtField(data, row, "repoLink") || "";
      push(slug, name, { reward, repoUrl: String(repoUrl || "") });
    }
  }
  const prefix = kind === "audit-programs" ? "audit-programs" : "programs";
  const pattern = new RegExp("/" + prefix + "/([A-Za-z0-9][A-Za-z0-9-]*)", "gi");
  let match;
  const text = decode(String(html || "")).replace(/\\\//g, "/");
  while ((match = pattern.exec(text))) push(match[1], match[1]);
  return items;
}

function hackenproofDetailFromHtml(html) {
  const data = nuxtPayload(html);
  const detail = { html: String(html || ""), scopes: [], rewards: null };
  if (!Array.isArray(data)) return detail;
  for (const row of data) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    if (Object.hasOwn(row, "title") && (Object.hasOwn(row, "maxReward") || Object.hasOwn(row, "repoLink") || Object.hasOwn(row, "maxBounty"))) {
      detail.title = String(nuxtField(data, row, "title") || detail.title || "");
      detail.repoLink = String(nuxtField(data, row, "repoLink") || detail.repoLink || "");
      detail.maxReward = nuxtField(data, row, "maxReward") ?? detail.maxReward;
      detail.minBounty = nuxtField(data, row, "minBounty") ?? detail.minBounty;
      detail.maxBounty = nuxtField(data, row, "maxBounty") ?? detail.maxBounty;
      const rewards = nuxtField(data, row, "rewards");
      if (rewards && typeof rewards === "object" && !Array.isArray(rewards)) {
        detail.rewards = {
          low_min: nuxtValue(data, rewards.low_min),
          low_max: nuxtValue(data, rewards.low_max),
          medium_min: nuxtValue(data, rewards.medium_min),
          high_min: nuxtValue(data, rewards.high_min),
          critical_min: nuxtValue(data, rewards.critical_min),
          critical_max: nuxtValue(data, rewards.critical_max),
        };
      }
      const scopes = nuxtField(data, row, "scopes");
      if (Array.isArray(scopes)) {
        for (const scope of scopes) {
          const item = nuxtValue(data, scope);
          if (!item || typeof item !== "object") continue;
          detail.scopes.push({
            target: String(nuxtValue(data, item.target) || ""),
            out_of_scope: Boolean(nuxtValue(data, item.out_of_scope)),
          });
        }
      }
    }
    if (Object.hasOwn(row, "critical_max") || Object.hasOwn(row, "low_min")) {
      detail.rewards = {
        low_min: nuxtField(data, row, "low_min"),
        low_max: nuxtField(data, row, "low_max"),
        medium_min: nuxtField(data, row, "medium_min"),
        high_min: nuxtField(data, row, "high_min"),
        critical_min: nuxtField(data, row, "critical_min"),
        critical_max: nuxtField(data, row, "critical_max"),
      };
    }
    if (Object.hasOwn(row, "minBounty") || Object.hasOwn(row, "maxBounty")) {
      if (detail.minBounty == null) detail.minBounty = nuxtField(data, row, "minBounty");
      if (detail.maxBounty == null) detail.maxBounty = nuxtField(data, row, "maxBounty");
    }
    if (Object.hasOwn(row, "target") && Object.hasOwn(row, "out_of_scope")) {
      detail.scopes.push({
        target: String(nuxtValue(data, row.target) || ""),
        out_of_scope: Boolean(nuxtValue(data, row.out_of_scope)),
      });
    }
  }
  return detail;
}

function parseHackenProofMoney(value) {
  if (typeof value === "number") return bountyAmount(value);
  const text = String(value || "").trim();
  if (!text) return "";
  const plain = bountyAmount(text.replace(/,/g, ""));
  if (plain) return plain;
  const match = text.match(/\$\s*([\d,]+(?:\.\d+)?)/);
  if (!match) return "";
  return bountyAmount(match[1].replace(/,/g, ""));
}

function hackenproofRewardBounds(detail, catalogRow, html) {
  let min = parseHackenProofMoney(detail?.minBounty);
  let max = parseHackenProofMoney(detail?.maxBounty);
  const rewards = detail?.rewards && typeof detail.rewards === "object" ? detail.rewards : {};
  if (!min) {
    for (const key of ["low_min", "medium_min", "high_min", "critical_min"]) {
      const amount = parseHackenProofMoney(rewards[key]);
      if (amount) { min = amount; break; }
    }
  }
  if (!max) {
    for (const key of ["critical_max", "high_max", "medium_max", "low_max"]) {
      const amount = parseHackenProofMoney(rewards[key]);
      if (amount && (!max || Number(amount) > Number(max))) max = amount;
    }
  }
  if (!max) max = parseHackenProofMoney(catalogRow?.reward) || parseHackenProofMoney(detail?.maxReward);
  const range = String(html || "").match(/\$\s*([\d,]+(?:\.\d+)?)\s*[-–]\s*\$\s*([\d,]+(?:\.\d+)?)/);
  if (range) {
    if (!min) min = bountyAmount(range[1].replace(/,/g, ""));
    if (!max) max = bountyAmount(range[2].replace(/,/g, ""));
  }
  if (!min && !max) return null;
  return { min, max };
}

function hackenproofRepoFromDetail(detail, catalogRow) {
  const chunks = [];
  if (detail?.repoLink) chunks.push(String(detail.repoLink));
  if (catalogRow?.repoUrl) chunks.push(String(catalogRow.repoUrl));
  for (const scope of Array.isArray(detail?.scopes) ? detail.scopes : []) {
    if (scope?.out_of_scope) continue;
    if (scope?.target) chunks.push(String(scope.target));
  }
  chunks.push(String(detail?.html || ""));
  return githubRepoFromHtml(chunks.join("\n"));
}

function applyHackenProofRewards(job, bounds) {
  if (!bounds || !missingHackenProofReward(job)) return;
  const min = bounds.min;
  const max = bounds.max;
  const currency = "USD";
  // A contest range that starts at $0 has no severity floor. The top figure is the pool.
  if (!min) {
    if (!max) return;
    job.amount = max;
    job.currency = currency;
    job.payLine = max + " " + currency;
    job.amounts = [{ amount: max, currency, tier: "" }];
    job.rewardFloor = null;
    return;
  }
  const floor = min;
  job.amount = floor;
  job.currency = currency;
  job.payLine = (max && max !== floor ? floor + "-" + max : floor) + " " + currency;
  job.amounts = [{ amount: floor, currency, tier: "low" }];
  const reward = "min " + floor + " " + currency + (max ? " max " + max + " " + currency : "");
  if (!Object.hasOwn(job, "reward") || !String(job.reward || "").trim()) {
    job.reward = reward.slice(0, REWARD_CAP);
  }
  job.rewardFloor = { amount: floor, currency, source: "minBounty " + floor + " " + currency };
}

function hackenproofProgramUrl(path) {
  if (!path?.kind || !path?.slug) return "";
  return "https://hackenproof.com/" + path.kind + "/" + path.slug;
}

function applyHackenProofMatch(job, path, catalogRow, detail) {
  const programUrl = hackenproofProgramUrl(path);
  if (programUrl && !hasResolvedProgram(job)) {
    job.programUrl = programUrl;
    job.testMode = classifyTestMode(job);
  }
  applyHackenProofRewards(job, hackenproofRewardBounds(detail, catalogRow, detail?.html));
  if (!String(job?.repo || "").trim()) {
    const repo = hackenproofRepoFromDetail(detail, catalogRow);
    if (repo) {
      job.repo = repo;
      const presented = presentJob(job);
      const brief = String(presented?.workBrief || "").trim();
      if (brief.includes("github.com/")) job.workBrief = brief.slice(0, 4000);
    }
  }
  job.testMode = classifyTestMode(job);
}

async function fetchHackenProofHtml(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (!response?.ok) return { retry: false, html: "" };
  try {
    return { retry: false, html: String(await response.text()).slice(0, PAGE_CAP) };
  } catch {
    return { retry: true };
  }
}

async function loadHackenProofCatalog(fetchImpl, cache, url, kind) {
  const key = String(url || "");
  if (!key) return { items: [], retry: false };
  if (cache[key]) return cache[key];
  const result = await fetchHackenProofHtml(fetchImpl, key);
  if (result.retry) {
    cache[key] = { items: null, retry: true };
    return cache[key];
  }
  cache[key] = { items: hackenproofCatalogFromHtml(result.html, kind), retry: false };
  return cache[key];
}

const IMMUNEFI_CATALOG = "https://immunefi.com/bug-bounty/";
const IMMUNEFI_HTML_CAP = 2000000;
const IMMUNEFI_RESERVED = new Set(["information", "scope", "resources", "bounty"]);
const IMMUNEFI_NAME_STRIP = [
  "bug bounty program", "bug bounties", "bug bounty", "bounty program", "on immunefi", "immunefi", "program",
];

export function immunefiProgramSlug(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "immunefi.com") return "";
  const parts = url.pathname.split("/").filter(Boolean).map((part) => part.toLowerCase());
  const index = parts.findIndex((part) => part === "bug-bounty" || part === "bounty");
  const slug = index >= 0 ? parts[index + 1] : "";
  if (!slug || IMMUNEFI_RESERVED.has(slug)) return "";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) return "";
  return slug;
}

function immunefiLeadSlug(job) {
  return immunefiProgramSlug(job?.programUrl)
    || immunefiProgramSlug(job?.url)
    || immunefiProgramSlug(job?.sourceUrl);
}

function isImmunefiLead(job) {
  const payer = String(job?.payerName || job?.payer || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (payer === "immunefi") return true;
  if (String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "") === "immunefi") return true;
  const blob = [job?.title, job?.url, job?.programUrl, job?.sourceUrl, job?.sourcePostUrl].filter(Boolean).join(" ");
  return /\bimmunefi\b/i.test(blob) || /immunefi\.com/i.test(blob);
}

function needsImmunefiResolve(job) {
  if (!isLeadJob(job)) return false;
  if (needsPlatformIndexBackfill(job) && Object.hasOwn(job, "immunefiResolved")) return true;
  if (Object.hasOwn(job, "immunefiResolved")) return false;
  if (immunefiProgramSlug(job?.programUrl)) return false;
  if (immunefiLeadSlug(job)) return true;
  return isImmunefiLead(job);
}

function normalizeImmunefiName(value) {
  let text = String(value || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of IMMUNEFI_NAME_STRIP) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  return text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function immunefiSlugName(slug) {
  return normalizeImmunefiName(String(slug || "").replace(/[-_]+/g, " "));
}

function immunefiFieldMatch(leadName, row) {
  const names = [row?.project, row?.name, immunefiSlugName(row?.slug)];
  for (const field of names) {
    const kind = sherlockNameMatch(leadName, normalizeImmunefiName(field));
    if (kind) return kind;
  }
  return "";
}

function uniqueImmunefiRows(rows) {
  const unique = [];
  const seen = new Set();
  for (const row of rows) {
    const slug = String(row?.slug || "");
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    unique.push(row);
  }
  return unique;
}

function matchImmunefiProgram(job, items) {
  const leadName = normalizeImmunefiName(job?.title);
  if (!leadName || leadName.length < 3) return null;
  const rows = Array.isArray(items) ? items : [];
  const exact = [];
  const prefix = [];
  for (const row of rows) {
    const kind = immunefiFieldMatch(leadName, row);
    if (kind === "exact") exact.push(row);
    else if (kind === "prefix") prefix.push(row);
  }
  const exactUnique = uniqueImmunefiRows(exact);
  if (exactUnique.length === 1) return exactUnique[0];
  if (exactUnique.length > 1) return null;
  const prefixUnique = uniqueImmunefiRows(prefix);
  if (prefixUnique.length === 1) return prefixUnique[0];
  if (prefixUnique.length > 1) return null;
  const token = leadName.split(" ")[0] || "";
  if (token.length < 3) return null;
  const tokenHits = [];
  for (const row of rows) {
    const project = normalizeImmunefiName(row?.project || row?.name);
    const slugName = immunefiSlugName(row?.slug);
    const slug = String(row?.slug || "");
    if (project === token || project.startsWith(token + " ") || slugName === token || slug.startsWith(token)) {
      tokenHits.push(row);
    }
  }
  const uniqueToken = uniqueImmunefiRows(tokenHits);
  return uniqueToken.length === 1 ? uniqueToken[0] : null;
}

function unescapeImmunefiHtml(text) {
  return String(text || "")
    .replace(/\\"/g, "\"")
    .replace(/\\\//g, "/")
    .replace(/\\n/g, "\n")
    .replace(/\\\\/g, "\\");
}

function extractJsonArray(text, start) {
  if (start < 0 || text[start] !== "[") return "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      continue;
    }
    if (ch === "\"") inString = true;
    else if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return "";
}

function parseImmunefiBounties(text) {
  const source = String(text || "");
  const marker = source.search(/"bounties"\s*:\s*\[/);
  if (marker < 0) return null;
  const start = source.indexOf("[", marker);
  const raw = extractJsonArray(source, start);
  if (!raw) return null;
  try {
    const rows = JSON.parse(raw);
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

function immunefiCatalogRow(row) {
  const slug = String(row?.slug || immunefiProgramSlug("https://immunefi.com" + String(row?.url || "")) || "")
    .trim()
    .toLowerCase();
  if (!slug || IMMUNEFI_RESERVED.has(slug) || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) return null;
  return {
    slug,
    project: String(row?.project || row?.name || slug),
    url: String(row?.url || "/bug-bounty/" + slug + "/information/"),
    maxBounty: row?.maxBounty,
    pausedAt: row?.pausedAt ?? null,
  };
}

// The public Immunefi catalog is embedded in the Next.js RSC payload on /bug-bounty/.
// Live HTML often stores that payload as an escaped JavaScript string.
export function immunefiCatalogFromHtml(html) {
  const raw = String(html || "");
  const rows = parseImmunefiBounties(raw) || parseImmunefiBounties(unescapeImmunefiHtml(raw)) || [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    const item = immunefiCatalogRow(row);
    if (!item || seen.has(item.slug)) continue;
    seen.add(item.slug);
    items.push(item);
  }
  return items;
}

function immunefiInformationUrl(slug) {
  return slug ? "https://immunefi.com/bug-bounty/" + slug + "/information/" : "";
}

function missingImmunefiFloor(job) {
  const floor = job?.rewardFloor;
  return !(floor && typeof floor === "object" && floor.amount && floor.currency);
}

function applyImmunefiMatch(job, slug) {
  const programUrl = immunefiInformationUrl(slug);
  if (!programUrl) return;
  if (!immunefiProgramSlug(job?.programUrl)) {
    job.programUrl = programUrl;
    if (!String(job?.repo || "").trim()) {
      delete job.repoChecked;
      delete job.scopeRepoChecked;
      delete job.scopeRepoAttempts;
      delete job.rewardAttempts;
    }
    if (missingImmunefiFloor(job)) {
      delete job.reward;
      delete job.rewardFloor;
    }
  }
  job.testMode = classifyTestMode(job);
}

async function fetchImmunefiHtml(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": "Clanksmith-Guild", accept: "text/html" },
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return { retry: true };
  }
  const status = Number(response?.status || 0);
  if (status === 429 || status >= 500 || status === 0) return { retry: true };
  if (!response?.ok) return { retry: false, html: "" };
  try {
    return { retry: false, html: String(await response.text()).slice(0, IMMUNEFI_HTML_CAP) };
  } catch {
    return { retry: true };
  }
}

async function loadImmunefiCatalog(fetchImpl, cache) {
  if (cache.items || cache.retry || cache.loaded) return cache;
  const result = await fetchImmunefiHtml(fetchImpl, IMMUNEFI_CATALOG);
  if (result.retry) {
    cache.retry = true;
    return cache;
  }
  cache.loaded = true;
  cache.items = immunefiCatalogFromHtml(result.html);
  return cache;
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
  if (targets.programUrl && !hasResolvedProgram(job)) {
    job.programUrl = canonicalUrl(targets.programUrl) || targets.programUrl;
    job.testMode = classifyTestMode(job);
  }
}

function finishXResolve(job, usedOembed = false) {
  job.xResolved = true;
  delete job.xResolveAttempts;
  if (usedOembed) finishXOembed(job);
}

function finishXOembed(job) {
  job.xOembedResolved = true;
  delete job.xOembedAttempts;
}

function headerValue(response, name) {
  const headers = response?.headers;
  if (!headers) return "";
  if (typeof headers.get === "function") {
    return headers.get(name) || headers.get(String(name || "").toLowerCase()) || "";
  }
  return headers[name] || headers[String(name || "").toLowerCase()] || "";
}

function htmlHrefs(html) {
  const found = [];
  const pattern = /href\s*=\s*["']([^"']+)["']/gi;
  let match;
  while ((match = pattern.exec(String(html || "")))) found.push(match[1]);
  return found;
}

function oembedText(html) {
  let text = String(html || "");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/p>/gi, "\n");
  text = text.replace(/<script[\s\S]*?<\/script>/gi, " ");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, " ");
  text = text.replace(/<[^>]+>/g, " ");
  text = decode(text);
  return text.split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

function pushPublicUrl(found, seen, value) {
  const cleaned = String(value || "").replace(/[),.;:]+$/g, "");
  const url = publicHttps(cleaned);
  if (!url || seen.has(url)) return;
  seen.add(url);
  found.push(url);
}

function parseOembedHtml(html) {
  const text = oembedText(html);
  const found = [];
  const seen = new Set();
  for (const href of htmlHrefs(html)) pushPublicUrl(found, seen, decode(href));
  for (const match of text.match(/https:\/\/[^\s)>"']+/gi) || []) pushPublicUrl(found, seen, match);
  return { text, urls: found };
}

function leadMatchTokens(job) {
  const raw = [job?.title, job?.payer, job?.payerName, job?.task].filter(Boolean).join(" ");
  const tokens = [];
  const seen = new Set();
  for (const part of raw.toLowerCase().split(/[^a-z0-9]+/)) {
    if (part.length < 3 || MATCH_STOP.has(part) || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
  }
  return tokens;
}

function lineHasToken(line, tokens) {
  const hay = String(line || "").toLowerCase();
  return tokens.some((token) => hay.includes(token));
}

function rankTweetUrls(urls, text, job) {
  const list = Array.isArray(urls) ? urls : [];
  const tokens = leadMatchTokens(job);
  if (!tokens.length || list.length < 2) return list;
  const lines = String(text || "").split(/\n/);
  const matched = [];
  const used = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    if (!lineHasToken(lines[index], tokens)) continue;
    const window = lines[index] + " " + (lines[index + 1] || "");
    for (const url of list) {
      if (used.has(url)) continue;
      const bare = url.replace(/^https:\/\//i, "");
      if (window.includes(url) || window.includes(bare)) {
        matched.push(url);
        used.add(url);
      }
    }
  }
  if (!matched.length) return list;
  return [...matched, ...list.filter((url) => !used.has(url))];
}

async function fetchRedirectHop(fetchImpl, url) {
  for (const method of ["HEAD", "GET"]) {
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        redirect: "manual",
        headers: { "user-agent": "Clanksmith-Guild" },
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      if (method === "GET") return { retry: true, url: "" };
      continue;
    }
    const status = Number(response?.status || 0);
    if (status === 429 || status >= 500 || status === 0) return { retry: true, url: "" };
    if (method === "HEAD" && (status === 400 || status === 403 || status === 405 || status === 501)) continue;
    const location = headerValue(response, "location");
    if (status >= 300 && status < 400 && location) {
      try { return { retry: false, url: new URL(location, url).toString() }; }
      catch { return { retry: false, url: "" }; }
    }
    const finalUrl = publicHttps(response?.url || "");
    if (finalUrl) return { retry: false, url: finalUrl };
    if (response?.ok) return { retry: false, url: publicHttps(url) };
    if (method === "HEAD") continue;
    return { retry: false, url: "" };
  }
  return { retry: false, url: "" };
}

async function expandTco(fetchImpl, url) {
  let current = url;
  const seen = new Set();
  for (let hop = 0; hop <= TCO_HOPS; hop += 1) {
    if (!current || seen.has(current)) return { retry: false, url: "" };
    seen.add(current);
    if (hostOf(current) !== "t.co") return { retry: false, url: publicHttps(current) };
    const hopResult = await fetchRedirectHop(fetchImpl, current);
    if (hopResult.retry) return { retry: true, url: "" };
    current = hopResult.url;
  }
  if (current && hostOf(current) !== "t.co") return { retry: false, url: publicHttps(current) };
  return { retry: false, url: "" };
}

async function expandTweetUrls(fetchImpl, urls) {
  const found = [];
  const seen = new Set();
  let expanded = 0;
  let retry = false;
  for (const url of urls) {
    if (hostOf(url) !== "t.co") {
      pushPublicUrl(found, seen, url);
      continue;
    }
    if (expanded >= TCO_CAP) continue;
    expanded += 1;
    const result = await expandTco(fetchImpl, url);
    if (result.retry) {
      retry = true;
      continue;
    }
    if (result.url) pushPublicUrl(found, seen, result.url);
  }
  return { urls: found, retry };
}

async function fetchOembed(fetchImpl, id) {
  let response;
  try {
    response = await fetchImpl(
      "https://publish.twitter.com/oembed?omit_script=true&url=" + encodeURIComponent("https://x.com/i/status/" + id),
      {
        headers: { "user-agent": "Clanksmith-Guild", accept: "application/json" },
        redirect: "follow",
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
    return { retry: false, tweet: parseOembedHtml(payload?.html || "") };
  } catch {
    return { retry: false, tweet: null };
  }
}

async function resolveXLead(fetchImpl, job, id, token, oembedOnly = false) {
  let text = "";
  let urls = [];
  let usedOembed = Boolean(oembedOnly) || !token;
  if (!oembedOnly && token) {
    const api = await fetchTweet(fetchImpl, id, token);
    if (api.retry) return { retry: true };
    if (api.tweet) {
      text = expandedTweetText(api.tweet);
      urls = collectTweetUrls(api.tweet);
    } else {
      usedOembed = true;
    }
  }
  if (usedOembed) {
    const oembed = await fetchOembed(fetchImpl, id);
    if (oembed.retry) return { retry: true };
    if (oembed.tweet) {
      text = oembed.tweet.text || text;
      urls = oembed.tweet.urls || urls;
    }
  }
  const ranked = rankTweetUrls(urls, text, job);
  const expanded = await expandTweetUrls(fetchImpl, ranked);
  const targets = pickTweetTargets(expanded.urls);
  if (expanded.retry && !targets.programUrl && !targets.repo) return { retry: true };
  return { retry: false, targets, usedOembed };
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
// An X-only paid lead is resolved once to a program page or GitHub repo.
// The X API is used when a read token is present. Public oEmbed is the fallback
// when no token is configured or the API returns a non-retryable miss.
// Already-resolved X leads with no program page and no repo get one oEmbed pass.
// Sherlock leads resolve through the public bug-bounty API: by id when the
// program URL is known, otherwise by a conservative title match on the list.
// Unmatched Sherlock leads then try the public contests list. Already-resolved
// Sherlock leads missing a reward floor get one reward refresh.
// Intigriti leads resolve through the public programs API: by handle when the
// program URL is known, otherwise by a conservative name match on the catalog.
// Bugcrowd leads resolve through the public engagements search: by slug when the
// program URL is known, otherwise by a conservative title match on the search hits.
// HackenProof leads resolve through the public program and audit-program catalogs:
// by slug when the program URL is known, otherwise by a conservative title match.
// Immunefi leads resolve through the public /bug-bounty/ catalog: by slug when a
// program URL is known, otherwise by a conservative project-name match. A tracking
// URL or catalog index is rewritten to /bug-bounty/<slug>/information/. The catalog
// maximum is not a reward floor. After that rewrite, the information and scope
// pages are read even if an earlier pass checked the tracking URL.
// A failed read is tried again, up to a few times. Pages with no table stay at a null floor.
export async function refreshLeadRewards(env, fetchImpl = env?.GUILD_FETCH || fetch, _now = Date.now()) {
  const kv = env?.GUILD?.get ? env.GUILD : env;
  if (!kv?.get || !kv?.put || typeof fetchImpl !== "function") return { checked: 0, filled: 0 };
  let jobs = await readLeadJobs(kv);
  if (!jobs.length) return { checked: 0, filled: 0 };
  const collapsedStart = dedupeLeadJobs(jobs);
  let changed = collapsedStart.length !== jobs.length;
  jobs = collapsedStart;
  const xProgramReady = new Set();
  const token = xReadToken(env);
  const xPending = [];
  for (const job of jobs) {
    const backfill = needsXOembedBackfill(job);
    if (!needsXResolve(job) && !backfill) continue;
    if (xPending.length >= FETCH_CAP) continue;
    xPending.push({ job, id: xLeadId(job), backfill });
  }
  const tweets = await mapLimit(xPending, FETCH_WIDTH, (row) => resolveXLead(fetchImpl, row.job, row.id, token, row.backfill));
  for (let index = 0; index < xPending.length; index += 1) {
    const job = xPending[index].job;
    const backfill = xPending[index].backfill;
    const result = tweets[index];
    if (result?.retry) {
      if (backfill) {
        job.xOembedAttempts = Math.min(FETCH_ATTEMPTS, (Number(job.xOembedAttempts) || 0) + 1);
        if (job.xOembedAttempts >= FETCH_ATTEMPTS) finishXOembed(job);
      } else {
        job.xResolveAttempts = Math.min(FETCH_ATTEMPTS, (Number(job.xResolveAttempts) || 0) + 1);
        if (job.xResolveAttempts >= FETCH_ATTEMPTS) finishXResolve(job, !token);
      }
      changed = true;
      continue;
    }
    applyXTargets(job, result?.targets || {});
    if (backfill) finishXOembed(job);
    else finishXResolve(job, Boolean(result?.usedOembed));
    if (result?.targets?.programUrl) xProgramReady.add(job);
    changed = true;
  }
  const sherlockPending = [];
  for (const job of jobs) {
    if (!needsSherlockResolve(job)) continue;
    if (sherlockPending.length >= FETCH_CAP) continue;
    sherlockPending.push(job);
  }
  const sherlockCache = { items: null, retry: false };
  const sherlockContestCache = { items: null, retry: false };
  if (sherlockPending.some((job) => !sherlockLeadId(job) && !sherlockLeadContestId(job))) {
    await loadSherlockList(fetchImpl, sherlockCache);
  }
  const sherlockReady = [];
  const sherlockContestReady = [];
  for (const job of sherlockPending) {
    const contestId = sherlockLeadContestId(job);
    let id = sherlockLeadId(job);
    if (!id && contestId) {
      sherlockContestReady.push({ job, id: contestId });
      continue;
    }
    if (!id) {
      if (sherlockCache.retry) continue;
      const match = matchSherlockProgram(job, sherlockCache.items || []);
      if (match?.id) id = String(match.id);
    }
    if (id) {
      sherlockReady.push({ job, id });
      continue;
    }
    if (sherlockCache.retry) continue;
    await loadSherlockContests(fetchImpl, sherlockContestCache);
    if (sherlockContestCache.retry) continue;
    const contest = matchSherlockProgram(job, (sherlockContestCache.items || []).filter(sherlockContestOpen));
    if (!contest?.id) {
      job.sherlockResolved = true;
      job.sherlockRewardResolved = true;
      stampPlatformIndexBackfill(job);
      changed = true;
      continue;
    }
    sherlockContestReady.push({ job, id: String(contest.id) });
  }
  const sherlockDetails = await mapLimit(sherlockReady, FETCH_WIDTH, (row) => fetchSherlockJson(fetchImpl, SHERLOCK_API + "/" + encodeURIComponent(row.id)));
  for (let index = 0; index < sherlockReady.length; index += 1) {
    const job = sherlockReady[index].job;
    const result = sherlockDetails[index];
    if (result?.retry) continue;
    if (result?.payload) applySherlockDetail(job, result.payload);
    job.sherlockResolved = true;
    job.sherlockRewardResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
  }
  const sherlockContestDetails = await mapLimit(sherlockContestReady, FETCH_WIDTH, (row) => (
    fetchSherlockJson(fetchImpl, SHERLOCK_CONTESTS + "/" + encodeURIComponent(row.id))
  ));
  for (let index = 0; index < sherlockContestReady.length; index += 1) {
    const job = sherlockContestReady[index].job;
    const result = sherlockContestDetails[index];
    if (result?.retry) continue;
    if (result?.payload) applySherlockContestDetail(job, result.payload);
    job.sherlockResolved = true;
    job.sherlockRewardResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
  }
  const intigritiPending = [];
  for (const job of jobs) {
    if (!needsIntigritiResolve(job)) continue;
    if (intigritiPending.length >= FETCH_CAP) continue;
    intigritiPending.push(job);
  }
  const intigritiCache = { items: null, retry: false, loaded: false };
  if (intigritiPending.some((job) => !intigritiLeadPath(job))) {
    await loadIntigritiList(fetchImpl, intigritiCache);
  }
  const intigritiReady = [];
  for (const job of intigritiPending) {
    let path = intigritiLeadPath(job);
    let catalogRow = null;
    if (!path) {
      if (intigritiCache.retry) continue;
      catalogRow = matchIntigritiProgram(job, intigritiCache.items || []);
      if (!catalogRow?.companyHandle || !catalogRow?.handle) {
        job.intigritiResolved = true;
        stampPlatformIndexBackfill(job);
        changed = true;
        continue;
      }
      path = { companyHandle: catalogRow.companyHandle, handle: catalogRow.handle };
    } else if (!intigritiCache.retry) {
      catalogRow = (intigritiCache.items || []).find((row) => (
        String(row?.companyHandle || "").trim().toLowerCase() === path.companyHandle
        && String(row?.handle || "").trim().toLowerCase() === path.handle
      )) || null;
    }
    intigritiReady.push({ job, path, catalogRow });
  }
  const intigritiDetails = await mapLimit(intigritiReady, FETCH_WIDTH, (row) => (
    fetchIntigritiJson(fetchImpl, INTIGRITI_API + "/" + encodeURIComponent(row.path.companyHandle) + "/" + encodeURIComponent(row.path.handle))
  ));
  for (let index = 0; index < intigritiReady.length; index += 1) {
    const job = intigritiReady[index].job;
    const result = intigritiDetails[index];
    if (result?.retry) continue;
    if (result?.payload) applyIntigritiDetail(job, result.payload, intigritiReady[index].catalogRow);
    else if (intigritiReady[index].catalogRow) applyIntigritiDetail(job, intigritiReady[index].catalogRow, intigritiReady[index].catalogRow);
    job.intigritiResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
  }
  const bugcrowdPending = [];
  for (const job of jobs) {
    if (!needsBugcrowdResolve(job)) continue;
    if (bugcrowdPending.length >= FETCH_CAP) continue;
    bugcrowdPending.push(job);
  }
  const bugcrowdCache = {};
  const bugcrowdReady = [];
  for (const job of bugcrowdPending) {
    let slug = bugcrowdLeadSlug(job);
    let engagement = null;
    const query = bugcrowdSearchQuery(job) || (slug ? slug.replace(/[-_]+/g, " ") : "");
    if (!slug) {
      const listed = await loadBugcrowdSearch(fetchImpl, bugcrowdCache, query);
      if (listed.retry) continue;
      engagement = matchBugcrowdProgram(job, listed.items || []);
      slug = bugcrowdEngagementSlug("https://bugcrowd.com" + String(engagement?.briefUrl || ""));
      if (!slug) {
        job.bugcrowdResolved = true;
        stampPlatformIndexBackfill(job);
        changed = true;
        continue;
      }
    } else {
      const listed = await loadBugcrowdSearch(fetchImpl, bugcrowdCache, query);
      if (listed.retry) continue;
      engagement = (listed.items || []).find((item) => (
        bugcrowdEngagementSlug("https://bugcrowd.com" + String(item?.briefUrl || "")) === slug
      )) || { briefUrl: "/engagements/" + slug };
    }
    bugcrowdReady.push({ job, slug, engagement });
  }
  const bugcrowdPages = await mapLimit(bugcrowdReady, FETCH_WIDTH, async (row) => {
    const programUrl = bugcrowdProgramUrl(row.engagement?.briefUrl, row.slug);
    const html = await fetchBugcrowdHtml(fetchImpl, programUrl);
    if (html.retry) return { retry: true };
    const changelogPath = bugcrowdChangelogPath(html.html, row.slug);
    if (!changelogPath) return { retry: false, changelog: null };
    const changelog = await fetchBugcrowdJson(fetchImpl, "https://bugcrowd.com" + changelogPath + ".json");
    if (changelog.retry) return { retry: true };
    return { retry: false, changelog: changelog.payload };
  });
  for (let index = 0; index < bugcrowdReady.length; index += 1) {
    const row = bugcrowdReady[index];
    const job = row.job;
    const result = bugcrowdPages[index];
    if (result?.retry) continue;
    applyBugcrowdMatch(job, row.engagement, result?.changelog);
    job.bugcrowdResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
  }
  const hackenproofPending = [];
  for (const job of jobs) {
    if (!needsHackenProofResolve(job)) continue;
    if (hackenproofPending.length >= FETCH_CAP) continue;
    hackenproofPending.push(job);
  }
  const hackenproofCache = {};
  const hackenproofReady = [];
  for (const job of hackenproofPending) {
    let path = hackenproofLeadPath(job);
    let catalogRow = null;
    if (!path) {
      const query = hackenproofSearchQuery(job);
      const programs = await loadHackenProofCatalog(
        fetchImpl,
        hackenproofCache,
        query ? HACKENPROOF_PROGRAMS + "?search=" + encodeURIComponent(query) : HACKENPROOF_PROGRAMS,
        "programs",
      );
      const audits = await loadHackenProofCatalog(fetchImpl, hackenproofCache, HACKENPROOF_AUDITS, "audit-programs");
      if (programs.retry || audits.retry) continue;
      catalogRow = matchHackenProofProgram(job, [...(programs.items || []), ...(audits.items || [])]);
      if (!catalogRow?.slug || !catalogRow?.kind) {
        job.hackenproofResolved = true;
        stampPlatformIndexBackfill(job);
        changed = true;
        continue;
      }
      path = { kind: catalogRow.kind, slug: catalogRow.slug };
    }
    hackenproofReady.push({ job, path, catalogRow });
  }
  const hackenproofPages = await mapLimit(hackenproofReady, FETCH_WIDTH, (row) => (
    fetchHackenProofHtml(fetchImpl, hackenproofProgramUrl(row.path))
  ));
  for (let index = 0; index < hackenproofReady.length; index += 1) {
    const row = hackenproofReady[index];
    const job = row.job;
    const result = hackenproofPages[index];
    if (result?.retry) continue;
    applyHackenProofMatch(job, row.path, row.catalogRow, hackenproofDetailFromHtml(result?.html || ""));
    job.hackenproofResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
  }
  const immunefiPending = [];
  for (const job of jobs) {
    if (!needsImmunefiResolve(job)) continue;
    if (immunefiPending.length >= FETCH_CAP) continue;
    immunefiPending.push(job);
  }
  const immunefiCache = { items: null, retry: false, loaded: false };
  if (immunefiPending.some((job) => !immunefiLeadSlug(job))) {
    await loadImmunefiCatalog(fetchImpl, immunefiCache);
  }
  for (const job of immunefiPending) {
    let slug = immunefiLeadSlug(job);
    if (!slug) {
      if (immunefiCache.retry) continue;
      const match = matchImmunefiProgram(job, immunefiCache.items || []);
      slug = String(match?.slug || "");
      if (!slug) {
        job.immunefiResolved = true;
        stampPlatformIndexBackfill(job);
        changed = true;
        continue;
      }
    }
    applyImmunefiMatch(job, slug);
    job.immunefiResolved = true;
    stampPlatformIndexBackfill(job);
    if (hasResolvedProgram(job)) xProgramReady.add(job);
    changed = true;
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
  const collapsedEnd = dedupeLeadJobs(jobs);
  if (collapsedEnd.length !== jobs.length) changed = true;
  jobs = collapsedEnd;
  if (changed) await writeLeadJobs(kv, jobs);
  return { checked: pending.length + scopePending.length, filled };
}
