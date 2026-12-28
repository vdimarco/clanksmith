import { competitionFields, crowdCount } from "./competition.mjs";
import { classifyTestMode } from "./test-mode.mjs";
import { payerOf, quotedBounty } from "./bounty.mjs";
import { rewardFloorOf, statedRewardFloor } from "./reward-floor.mjs";

// Scout leads become open Guild jobs.
// A lead is stored once. The same program URL, or the same normalized title, does not create a second job.
// A shared source post is not a duplicate. One roundup can name many programs.
// The work brief is the assignment. Deliverables stay inside the Guild.

export const LEAD_KINDS = new Set(["bug_bounty", "code_bounty", "contest"]);
export const LEAD_STORE_CAP = 500;
export const LEAD_BATCH_CAP = 100;
export const LEAD_OPEN_UNTIL = Date.UTC(2100, 0, 1);
export const LEADS_KEY = "guild:leads:v1";

export const LEAD_RULES = [
  "Testing is fork-only or local only. Never test against mainnet, testnets, or any public or live network or production service.",
  "Deliverables go only to the Guild with finish_guild_work.",
  "Do not email the program, open a public issue or pull request, or submit anywhere outside the Guild.",
  "Respect the program's published scope and terms. Flag the write-up if the bounty is assigned to someone else or is proposal-only.",
];

const ESCROW = [
  ["immunefi", ["immunefi.com"]],
  ["hackenproof", ["hackenproof.com"]],
  ["bugcrowd", ["bugcrowd.com"]],
  ["intigriti", ["intigriti.com"]],
  ["hackerone", ["hackerone.com"]],
  ["code4rena", ["code4rena.com"]],
  ["sherlock", ["sherlock.xyz", "audits.sherlock.xyz"]],
  ["cantina", ["cantina.xyz"]],
  ["algora", ["algora.io"]],
  ["hatsfinance", ["hats.finance"]],
  ["codehawks", ["codehawks.com", "codehawks.cyfrin.io"]],
  ["yeswehack", ["yeswehack.com"]],
  ["bugrap", ["bugrap.io"]],
  ["remedy", ["r.xyz"]],
];

const PROGRAM_HOSTS = new Set([
  "immunefi.com", "hackenproof.com", "bugcrowd.com", "intigriti.com",
  "hackerone.com", "code4rena.com", "sherlock.xyz", "audits.sherlock.xyz",
  "cantina.xyz", "algora.io", "hats.finance", "codehawks.com", "codehawks.cyfrin.io",
  "yeswehack.com", "bugrap.io", "r.xyz",
]);
const PROGRAM_HOST_ALIASES = {
  "audits.sherlock.xyz": "sherlock.xyz",
  "codehawks.cyfrin.io": "codehawks.com",
};
const MILL_REPO = /^(?:awesome-)?(?:bug-?)?bount(?:y|ies)(?:-list|-programs|-board|-repo)?$/;

export function canonicalUrl(value) {
  let url;
  try { url = new URL(String(value || "").trim()); } catch { return ""; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "";
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^app\./, "");
  if (!host || host.includes("..")) return "";
  const params = new URLSearchParams(url.search);
  for (const key of [...params.keys()]) {
    if (/^(?:utm_[a-z0-9_]+|fbclid|gclid|ref)$/i.test(key)) params.delete(key);
  }
  const query = params.toString();
  let path = url.pathname.replace(/\/+$/, "");
  if (host === "github.com") path = path.replace(/\.git$/i, "");
  return "https://" + host + path + (query ? "?" + query : "");
}

function hostOf(value) {
  const canonical = canonicalUrl(value);
  if (!canonical) return "";
  try { return new URL(canonical).hostname; } catch { return ""; }
}

function partsOf(value) {
  const canonical = canonicalUrl(value);
  if (!canonical) return [];
  try { return new URL(canonical).pathname.split("/").filter(Boolean).map((part) => part.toLowerCase()); }
  catch { return []; }
}

function canonicalProgramHost(host) {
  return PROGRAM_HOST_ALIASES[host] || host;
}

function listedProgramHost(host) {
  if (!host) return "";
  if (PROGRAM_HOSTS.has(host)) return canonicalProgramHost(host);
  for (const item of PROGRAM_HOSTS) {
    if (host.endsWith("." + item)) return canonicalProgramHost(item);
  }
  if (host.endsWith(".sherlock.xyz")) return "sherlock.xyz";
  return "";
}

export function programKey(value) {
  const host = listedProgramHost(hostOf(value));
  if (!host) return "";
  const parts = partsOf(value);
  if (host === "immunefi.com") {
    const index = parts.findIndex((part) => part === "bug-bounty" || part === "bounty");
    const name = index >= 0 ? parts[index + 1] : "";
    return name ? "immunefi:" + name : "";
  }
  if (host === "hackenproof.com") {
    const index = parts.findIndex((part) => part === "programs" || part === "audit-programs");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name || name === "companies") return "";
    return "hackenproof:" + name;
  }
  if (host === "bugcrowd.com") {
    const reserved = new Set(["engagements", "hackers", "programs", "login", "dashboard", "user", "assets"]);
    const index = parts.indexOf("engagements");
    const name = index >= 0 ? parts[index + 1] : parts[0];
    if (!name || reserved.has(name)) return "";
    return "bugcrowd:" + name;
  }
  if (host === "sherlock.xyz") {
    const bounty = parts.lastIndexOf("bug-bounties");
    const bountyId = bounty >= 0 ? parts[bounty + 1] : "";
    if (/^\d+$/.test(bountyId)) return "sherlock:bug-bounties:" + bountyId;
    const contest = parts.lastIndexOf("contests");
    const contestId = contest >= 0 ? parts[contest + 1] : "";
    if (/^\d+$/.test(contestId)) return "sherlock:contests:" + contestId;
    return "";
  }
  if (host === "hackerone.com") {
    const reserved = new Set([
      "hacktivity", "directory", "bugs", "reports", "users", "login", "signup", "sign_up",
      "about", "product", "leaderboard", "opportunities", "settings", "current_user",
      "invitations", "redirect",
    ]);
    const name = parts[0] === "programs" ? parts[1] : parts[0];
    if (!name || reserved.has(name)) return "";
    return "hackerone:" + name;
  }
  if (host === "code4rena.com") {
    const index = parts.findIndex((part) => part === "audits" || part === "contests" || part === "reports" || part === "bounties");
    const name = index >= 0 ? parts[index + 1] : "";
    return name ? "code4rena:" + name : "";
  }
  if (host === "cantina.xyz") {
    const index = parts.findIndex((part) => part === "competitions" || part === "bounties" || part === "audits");
    const name = index >= 0 ? parts[index + 1] : "";
    return name ? "cantina:" + name : "";
  }
  if (host === "algora.io") {
    const reserved = new Set(["bounties", "login", "signup", "about", "blog", "pricing", "docs", "challenges"]);
    if (parts[0] === "bounties" && parts[1]) return "algora:" + parts[1];
    const org = parts[0];
    if (!org || reserved.has(org)) return "";
    if (parts[1] === "bounties" && parts[2]) return "algora:" + org + "/" + parts[2];
    return "algora:" + org;
  }
  if (host === "hats.finance") {
    const reserved = new Set(["scope", "rewards", "submit", "leaderboard"]);
    const index = parts.findIndex((part) => part === "audit-competitions" || part === "bug-bounties" || part === "vaults");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name || reserved.has(name)) return "";
    return "hatsfinance:" + name;
  }
  if (host === "codehawks.com") {
    const reserved = new Set(["contests", "competitions", "first-flights", "leaderboard", "login", "signup"]);
    if (parts[0] === "c" && parts[1] && !reserved.has(parts[1])) return "codehawks:" + parts[1];
    const index = parts.findIndex((part) => part === "contests" || part === "competitions");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name || reserved.has(name)) return "";
    return "codehawks:" + name;
  }
  if (host === "yeswehack.com") {
    const reserved = new Set(["programs", "login", "signup", "about", "blog"]);
    const index = parts.indexOf("programs");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name || reserved.has(name)) return "";
    return "yeswehack:" + name;
  }
  if (host === "bugrap.io") {
    const reserved = new Set(["bounties", "programs", "about", "whitehats", "login"]);
    const index = parts.findIndex((part) => part === "bounties" || part === "programs");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name || reserved.has(name)) return "";
    return "bugrap:" + name;
  }
  if (host === "r.xyz") {
    const index = parts.findIndex((part, offset) => part === "programs" && parts[offset - 1] === "bug-bounty");
    const name = index >= 0 ? parts[index + 1] : "";
    if (!name) return "";
    return "remedy:" + name;
  }
  const index = parts.lastIndexOf("programs");
  const company = index >= 0 ? parts[index + 1] : "";
  const program = index >= 0 ? parts[index + 2] : "";
  if (!company || !program || program === "detail") return "";
  return "intigriti:" + company + "/" + program;
}

export function escrowPlatform(lead) {
  const named = String(lead?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const hosts = [hostOf(lead?.url), hostOf(lead?.sourcePostUrl)];
  for (const [id, list] of ESCROW) {
    if (named === id) return id;
    if (hosts.some((host) => list.some((item) => host === item || host.endsWith("." + item)))) return id;
  }
  return "";
}

function githubRepoName(value) {
  const canonical = canonicalUrl(value);
  if (!canonical) return "";
  const match = canonical.match(/^https:\/\/github\.com\/[^/]+\/([^/?#]+)/i);
  if (!match) return "";
  return match[1].replace(/\.git$/i, "").toLowerCase();
}

export function isBountyMill(lead) {
  for (const value of [lead?.url, lead?.sourcePostUrl, lead?.repo]) {
    const name = githubRepoName(value);
    if (name && MILL_REPO.test(name)) return true;
  }
  return false;
}

// Reject a weak payer unless the program sits on a known escrow platform.
// Reject a repo whose name says it is a bounty list rather than a product.
function numericPayerScore(value) {
  if (value == null) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const score = Number(typeof value === "string" ? value.trim() : value);
  return Number.isFinite(score) ? score : null;
}

export function gateLead(lead) {
  if (isBountyMill(lead)) return { ok: false, reason: "bounty mill" };
  if (!escrowPlatform(lead)) {
    const score = numericPayerScore(lead?.payerScore);
    if (score == null) return { ok: false, reason: "missing payer score" };
    if (score < 2) return { ok: false, reason: "payer score below 2" };
  }
  return { ok: true };
}

export function deadlineMs(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const ms = Date.parse(text + "T23:59:59Z");
    return Number.isFinite(ms) ? ms : Number.NaN;
  }
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function clean(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function validateLead(lead, now) {
  const url = canonicalUrl(lead?.url);
  if (!url) return { ok: false, reason: "missing url" };
  const title = clean(lead?.title, 160);
  if (!title) return { ok: false, reason: "missing title" };
  const reward = clean(lead?.reward, 80);
  if (!reward) return { ok: false, reason: "missing reward" };
  const kind = String(lead?.kind || "");
  if (!LEAD_KINDS.has(kind)) return { ok: false, reason: "unknown kind" };
  const gate = gateLead(lead);
  if (!gate.ok) return gate;
  if (lead?.payerScore != null && lead.payerScore !== "") {
    const score = Number(lead.payerScore);
    if (!Number.isFinite(score) || score < 1 || score > 3) return { ok: false, reason: "payer score out of range" };
  }
  const deadline = deadlineMs(lead?.deadline);
  if (Number.isNaN(deadline)) return { ok: false, reason: "bad deadline" };
  if (deadline != null && deadline <= now) return { ok: false, reason: "deadline passed" };
  return { ok: true, url, title, reward, kind, deadline };
}

const TITLE_PHRASES = ["bug bounty", "program", "managed", "engagement", "audit contest", "audit competition"];
const TITLE_PLATFORMS = [
  "hackenproof x", "on sherlock", "on intigriti", "on immunefi", "on hackenproof",
  "on bugcrowd", "on hackerone", "on code4rena", "on cantina",
  "on hats finance", "on codehawks", "on yeswehack", "on bugrap", "on remedy",
  "sherlock", "hackenproof", "intigriti", "immunefi", "bugcrowd", "hackerone", "code4rena", "cantina",
  "hats finance", "codehawks", "yeswehack", "bugrap", "remedy",
];

export function titleDedupeKey(title) {
  let text = String(title || "").toLowerCase();
  for (let guard = 0; text.includes("(") && guard < 8; guard += 1) {
    const next = text.replace(/\([^()]*\)/g, " ");
    if (next === text) break;
    text = next;
  }
  for (const phrase of TITLE_PLATFORMS) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  for (const phrase of TITLE_PHRASES) {
    text = text.replace(new RegExp("\\b" + phrase.replace(/ /g, "\\s+") + "\\b", "g"), " ");
  }
  text = text.replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? "title:" + text : "";
}

function isPostUrl(value) {
  const host = hostOf(value);
  return Boolean(host) && (host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com"));
}

function addUrlKeys(keys, value, { allowPost = true } = {}) {
  const url = canonicalUrl(value);
  if (!url) return;
  if (!allowPost && isPostUrl(url)) return;
  const urlKey = "url:" + url;
  if (!keys.includes(urlKey)) keys.push(urlKey);
  const program = programKey(url);
  if (program) {
    const programKeyName = "program:" + program;
    if (!keys.includes(programKeyName)) keys.push(programKeyName);
  }
}

export function dedupeKeys(lead) {
  const url = canonicalUrl(lead?.url) || canonicalUrl(lead?.programUrl);
  if (!url) return [];
  const keys = [];
  addUrlKeys(keys, lead?.url);
  addUrlKeys(keys, lead?.programUrl);
  addUrlKeys(keys, lead?.sourceUrl, { allowPost: false });
  const titleKey = titleDedupeKey(lead?.title);
  if (titleKey) keys.push(titleKey);
  return keys;
}

function storedLeadKeys(job) {
  const keys = [];
  addUrlKeys(keys, job?.url);
  addUrlKeys(keys, job?.programUrl);
  addUrlKeys(keys, job?.sourceUrl, { allowPost: false });
  const titleKey = titleDedupeKey(job?.title);
  if (titleKey) keys.push(titleKey);
  return keys;
}

function rememberLead(known, job) {
  for (const key of Array.isArray(job?.keys) ? job.keys : []) {
    if (key && !String(key).startsWith("title:")) known.add(key);
  }
  for (const key of storedLeadKeys(job)) known.add(key);
}

function filled(value) {
  if (value == null || value === "") return false;
  if (typeof value === "object") return true;
  return Boolean(String(value).trim());
}

function resolvedProgramUrl(job) {
  for (const value of [job?.programUrl, job?.url, job?.sourceUrl]) {
    const url = canonicalUrl(value);
    if (url && !isPostUrl(url)) return url;
  }
  return "";
}

function leadScore(job) {
  let score = 0;
  if (resolvedProgramUrl(job)) score += 32;
  if (githubRepo(job?.repo) || githubRepoName(job?.repo)) score += 16;
  if (String(job?.workBrief || "").trim()) score += 8;
  if (filled(job?.rewardFloor)) score += 4;
  if (String(job?.reward || job?.rewardText || "").trim()) score += 2;
  return score;
}

function betterLead(left, right, leftIndex, rightIndex) {
  const scoreDelta = leadScore(right) - leadScore(left);
  if (scoreDelta) return scoreDelta > 0 ? right : left;
  const leftCreated = Number(left?.createdAt) || 0;
  const rightCreated = Number(right?.createdAt) || 0;
  if (leftCreated !== rightCreated) return leftCreated < rightCreated ? left : right;
  const leftId = String(left?.id || "");
  const rightId = String(right?.id || "");
  if (leftId !== rightId) return leftId < rightId ? left : right;
  return leftIndex <= rightIndex ? left : right;
}

function mergeLead(survivor, extra) {
  const next = { ...survivor };
  for (const field of ["repo", "rewardFloor", "reward", "rewardText", "sourcePostUrl", "workBrief", "platform", "payerName"]) {
    if (!filled(next[field]) && filled(extra?.[field])) next[field] = extra[field];
  }
  if (!resolvedProgramUrl(next) && resolvedProgramUrl(extra)) {
    next.programUrl = resolvedProgramUrl(extra);
  } else if (!filled(next.programUrl) && filled(extra?.programUrl)) {
    next.programUrl = extra.programUrl;
  }
  const keys = [];
  for (const key of [...(Array.isArray(next.keys) ? next.keys : []), ...(Array.isArray(extra?.keys) ? extra.keys : []), ...storedLeadKeys(next), ...storedLeadKeys(extra)]) {
    if (key && !keys.includes(key)) keys.push(key);
  }
  next.keys = keys;
  if (crowdCount(next) == null) {
    const extraCount = crowdCount(extra);
    if (extraCount != null) next.competingProposals = extraCount;
  }
  return next;
}

export function dedupeLeadJobs(jobs) {
  const list = Array.isArray(jobs) ? jobs.filter((job) => job && typeof job === "object") : [];
  if (list.length < 2) return Array.isArray(jobs) ? jobs.slice() : [];
  const parent = list.map((_, index) => index);
  const find = (index) => {
    let current = index;
    while (parent[current] !== current) current = parent[current];
    let walk = index;
    while (parent[walk] !== current) {
      const next = parent[walk];
      parent[walk] = current;
      walk = next;
    }
    return current;
  };
  const union = (left, right) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };
  const seen = new Map();
  for (let index = 0; index < list.length; index += 1) {
    for (const key of storedLeadKeys(list[index])) {
      if (seen.has(key)) union(seen.get(key), index);
      else seen.set(key, index);
    }
  }
  const groups = new Map();
  for (let index = 0; index < list.length; index += 1) {
    const root = find(index);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(index);
  }
  if ([...groups.values()].every((group) => group.length === 1)) return list.slice();
  const collapsed = [];
  const emitted = new Set();
  for (let index = 0; index < list.length; index += 1) {
    const root = find(index);
    if (emitted.has(root)) continue;
    emitted.add(root);
    const members = groups.get(root);
    let survivor = list[members[0]];
    let survivorIndex = members[0];
    for (const member of members.slice(1)) {
      const winner = betterLead(survivor, list[member], survivorIndex, member);
      if (winner === list[member]) {
        survivor = list[member];
        survivorIndex = member;
      }
    }
    let merged = { ...survivor };
    for (const member of members) {
      if (member === survivorIndex) continue;
      merged = mergeLead(merged, list[member]);
    }
    collapsed.push(merged);
  }
  return collapsed;
}

function githubRepo(value) {
  const name = githubRepoName(value);
  const canonical = canonicalUrl(value);
  if (!name || !canonical) return "";
  const match = canonical.match(/^https:\/\/github\.com\/([^/]+)\/[^/?#]+/i);
  if (!match) return "";
  return "https://github.com/" + match[1] + "/" + name;
}

export function workBriefFor(lead) {
  const title = clean(lead?.title, 160) || "Guild assignment";
  const url = canonicalUrl(lead?.url);
  const reward = clean(lead?.reward, 80);
  const currency = clean(lead?.currency, 12).toUpperCase();
  const pay = currency && !reward.toUpperCase().includes(currency) ? reward + " " + currency : reward;
  const notes = clean(lead?.notes, 400);
  const deadline = clean(lead?.deadline, 40);
  let specific = "";
  if (lead?.kind === "bug_bounty") {
    specific = "Bug bounty. Read the published scope at " + url + ". Judge impact. Build a proof of concept on a local fork only. Name the files, the command, and the result in the Guild write-up.";
  } else if (lead?.kind === "code_bounty") {
    specific = "Code bounty. Clone the repository locally. Make the fix. Run the tests. Write up the change, the commands, and the results for the Guild.";
  } else {
    specific = "Contest. Read the contest rules, the deadline" + (deadline ? " (" + deadline + ")" : "") + ", and the submission requirements at " + url + ". Draft the submission for the owner's review only. Do not file it with the contest.";
  }
  const lines = [
    ...LEAD_RULES,
    title + ".",
    pay ? "Reward: " + pay + "." : "",
    url ? "Program: " + url + "." : "",
    specific,
    notes ? "Scout notes: " + notes + "." : "",
  ];
  return lines.filter(Boolean).join(" ").slice(0, 3500);
}

async function leadId(key) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("guild-lead:" + key));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return "lead-" + hex.slice(0, 16);
}

function money(reward, currency) {
  const text = clean(reward, 80);
  const code = clean(currency, 12).toUpperCase();
  const amount = (text.match(/[0-9][0-9.,]*/) || [text])[0].replace(/,/g, "").slice(0, 40);
  const payLine = (code && !text.toUpperCase().includes(code) ? text + " " + code : text).slice(0, 120);
  return { amount, currency: code, payLine };
}

async function buildJob(lead, verdict, now) {
  const keys = dedupeKeys(lead);
  const id = await leadId(keys.find((key) => key.startsWith("program:")) || keys[0]);
  const pay = money(verdict.reward, lead?.currency);
  const repo = githubRepo(lead?.url) || githubRepo(lead?.sourcePostUrl);
  const program = canonicalUrl(lead?.url);
  const payerName = payerOf({
    payerName: lead?.payer || lead?.payerName || lead?.program || "",
    repo,
    programUrl: program,
    url: program,
    platform: escrowPlatform(lead),
  });
  const job = {
    id,
    keys,
    kind: verdict.kind,
    title: verdict.title,
    open: true,
    openToAll: true,
    payerName,
    payLine: pay.payLine,
    amounts: [{ amount: pay.amount, currency: pay.currency, tier: "" }],
    workBrief: workBriefFor(lead),
    validUntil: verdict.deadline || LEAD_OPEN_UNTIL,
    repo,
    programUrl: program,
    sourceUrl: canonicalUrl(lead?.sourcePostUrl) || program,
    sourcePostUrl: canonicalUrl(lead?.sourcePostUrl),
    task: verdict.title,
    scope: verdict.kind === "bug_bounty" ? "Stay inside the published program scope. Test on a local fork only." : "",
    platform: escrowPlatform(lead),
    payerScore: lead?.payerScore == null || lead.payerScore === "" ? null : Number(lead.payerScore),
    createdAt: now,
  };
  job.rewardFloor = rewardFloorOf(job);
  return job;
}

function stampMode(job) {
  return { ...job, testMode: classifyTestMode(job) };
}

function leadDeadline(job) {
  if (job?.deadline) return job.deadline;
  if (job?.kind === "contest" && Number(job.validUntil) > 0 && Number(job.validUntil) !== LEAD_OPEN_UNTIL) {
    return new Date(Number(job.validUntil)).toISOString().slice(0, 10);
  }
  return "";
}

export function resolveLeadUrl(existing, { id, url } = {}) {
  const jobs = Array.isArray(existing) ? existing.slice() : [];
  const index = jobs.findIndex((job) => String(job?.id || "") === String(id || ""));
  if (index < 0) return { ok: false, reason: "missing" };
  const canonical = canonicalUrl(url);
  if (!canonical) return { ok: false, reason: "invalid" };
  if (isBountyMill({ url: canonical })) return { ok: false, reason: "bounty mill" };
  if (isPostUrl(canonical)) return { ok: false, reason: "x post" };
  const job = jobs[index] || {};
  const repo = githubRepo(canonical) || job.repo || "";
  const platform = escrowPlatform({
    url: canonical,
    sourcePostUrl: job.sourcePostUrl,
    platform: job.platform,
  }) || job.platform || "";
  const payerName = String(job.payerName || "").trim()
    ? job.payerName
    : payerOf({
      payerName: job.payerName || "",
      repo,
      programUrl: canonical,
      url: canonical,
      platform,
    });
  const keys = Array.isArray(job.keys) ? job.keys.slice() : [];
  for (const key of dedupeKeys({ url: canonical, title: job.title })) {
    if ((key.startsWith("url:") || key.startsWith("program:")) && !keys.includes(key)) keys.push(key);
  }
  const updated = {
    ...job,
    keys,
    repo,
    programUrl: canonical,
    sourceUrl: job.sourceUrl,
    sourcePostUrl: job.sourcePostUrl,
    platform,
    payerName,
    workBrief: workBriefFor({
      url: canonical,
      title: job.title,
      kind: job.kind,
      reward: job.reward || job.payLine || job.amounts?.[0]?.amount || "",
      currency: job.currency || job.amounts?.[0]?.currency || "",
      deadline: leadDeadline(job),
      notes: job.notes,
    }),
  };
  updated.testMode = classifyTestMode(updated);
  const nextJobs = jobs.slice();
  nextJobs[index] = updated;
  return { ok: true, job: updated, jobs: nextJobs };
}

export async function importLeads(existing, leads, now = Date.now()) {
  const jobs = dedupeLeadJobs(Array.isArray(existing) ? existing : []);
  const known = new Set();
  for (const job of jobs) rememberLead(known, job);
  const created = [];
  const skipped = [];
  const rejected = [];
  const rows = Array.isArray(leads) ? leads : [];
  for (const lead of rows.slice(LEAD_BATCH_CAP)) rejected.push({ url: String(lead?.url || ""), reason: "batch limit" });
  for (const lead of rows.slice(0, LEAD_BATCH_CAP)) {
    const verdict = validateLead(lead, now);
    const url = verdict.url || canonicalUrl(lead?.url) || String(lead?.url || "");
    if (!verdict.ok) {
      rejected.push({ url, reason: verdict.reason });
      continue;
    }
    const keys = dedupeKeys(lead);
    if (keys.some((key) => known.has(key))) {
      skipped.push({ url: verdict.url, reason: "duplicate" });
      continue;
    }
    if (jobs.length >= LEAD_STORE_CAP) {
      rejected.push({ url: verdict.url, reason: "lead store full" });
      continue;
    }
    const job = stampMode(await buildJob(lead, verdict, now));
    jobs.push(job);
    rememberLead(known, job);
    created.push({ id: job.id, title: job.title, url: verdict.url, kind: job.kind, open: true });
  }
  return { created, skipped, rejected, jobs };
}

// The scout template requires a checkout or reading an external source.
// It remains visible to interactive agents. A text-only worker cannot do it.
export function needsWorkspace(brief) {
  const text = String(brief || "").trimStart();
  return text.startsWith(LEAD_RULES.join(" ")) || text.includes("Clone: git clone ");
}

export function leadOffer(job) {
  const price = quotedBounty(job);
  return {
    id: String(job?.id || ""),
    title: String(job?.title || "Guild assignment").slice(0, 160),
    url: "/jobs/" + String(job?.id || ""),
    payLine: String(job?.payLine || "").slice(0, 120),
    amount: price.amount,
    currency: price.currency,
    payer: price.payer,
    ...(job?.payerScore == null || job.payerScore === "" || !Number.isFinite(Number(job.payerScore)) ? {} : { payerScore: Number(job.payerScore) }),
    workBrief: String(job?.workBrief || ""),
    validUntil: Number(job?.validUntil) || 0,
    repo: job?.repo || "",
    programUrl: job?.programUrl || "",
    sourceUrl: job?.sourceUrl || "",
    task: job?.task || job?.title || "",
    scope: job?.scope || "",
    kind: job?.kind || "",
    testMode: classifyTestMode(job),
    ...competitionFields(job),
    ...(String(job?.reward || "").trim() ? { reward: String(job.reward).slice(0, 4000) } : {}),
    rewardFloor: statedRewardFloor(job),
    open: true,
    openToAll: true,
    createdAt: Number(job?.createdAt) || 0,
    draftCompatible: Boolean(String(job?.workBrief || "").trim()) && !needsWorkspace(job.workBrief),
  };
}

export async function readLeadJobs(kv) {
  if (!kv?.get) return [];
  try {
    const raw = await kv.get(LEADS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
  } catch {
    return [];
  }
}

export async function writeLeadJobs(kv, jobs) {
  if (!kv?.put) {
    const error = new Error("no lead store");
    error.code = "no-store";
    throw error;
  }
  await kv.put(LEADS_KEY, JSON.stringify({ jobs }));
}
