// Fork-only Guild work can run against a public repo on a local checkout.
// A live website, app, or testnet has no such checkout, so workers should not be handed it.
// An X or Twitter post with no other link is unresolved, so workers are not offered it.

const SOURCE_HOSTS = ["github.com", "gitlab.com", "bitbucket.org", "codeberg.org"];
const PLATFORM_HOSTS = [
  "immunefi.com", "hackenproof.com", "bugcrowd.com", "intigriti.com", "hackerone.com",
  "code4rena.com", "sherlock.xyz", "cantina.xyz", "algora.io", "clanksmith.com", "x.com", "twitter.com",
];
const SAAS_HOSTS = ["bugcrowd.com", "hackerone.com", "intigriti.com", "hackenproof.com", "sherlock.xyz"];

function hostOf(value) {
  try { return new URL(String(value)).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}

function urlsIn(text) {
  return String(text || "").match(/https?:\/\/[^\s)>"']+/gi) || [];
}

function isSourceHost(host) {
  return SOURCE_HOSTS.some((item) => host === item || host.endsWith("." + item));
}

function isSourceUrl(value) {
  const host = hostOf(value);
  if (!host || !isSourceHost(host)) return false;
  try {
    return new URL(String(value)).pathname.split("/").filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

function isPlatformHost(host) {
  return PLATFORM_HOSTS.some((item) => host === item || host.endsWith("." + item));
}

function isPostHost(host) {
  return host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com");
}

function fields(job) {
  return [job?.title, job?.task, job?.scope, job?.notes, job?.program, job?.kind, job?.platform, job?.programUrl, job?.sourceUrl, job?.url, job?.repo, job?.workBrief]
    .filter(Boolean)
    .join("\n");
}

function hasPublicSource(job, text) {
  const listed = [job?.repo, job?.programUrl, job?.sourceUrl, job?.url, ...urlsIn(text)];
  if (listed.some((value) => isSourceUrl(value))) return true;
  return /\b(?:public source|source code|open[- ]source|github\.com\/[\w.-]+\/[\w.-]+)\b/i.test(text);
}

function surfaceWords(job) {
  const label = [job?.title, job?.scope, job?.task, job?.notes, job?.program, job?.programUrl].filter(Boolean).join("\n");
  return /\b(?:web\s*&\s*mobile|web|mobile|ios|android|saas)\b/i.test(label)
    || /\/(?:web|mobile|ios|android)(?:\/|$)/i.test(label)
    || /[-_](?:web|mobile|ios|android)\b/i.test(label);
}

function testnetTarget(text) {
  return /\*\.testnet\.|\.testnet\.[a-z0-9.-]+|\.testnet\b|testnet\.[a-z0-9.-]+/i.test(text);
}

function liveServiceUrls(job, text) {
  const listed = [job?.programUrl, job?.sourceUrl, job?.url, job?.repo, ...urlsIn(text)];
  return listed.filter((value) => {
    const host = hostOf(value);
    if (!host || isSourceHost(host) || isPlatformHost(host)) return false;
    return /^https?:\/\//i.test(String(value));
  });
}

function saasPlatform(job, text) {
  const hosts = [hostOf(job?.programUrl), hostOf(job?.url), hostOf(job?.sourceUrl)];
  if (hosts.some((host) => SAAS_HOSTS.some((item) => host === item || host.endsWith("." + item)))) return true;
  const named = String(job?.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (["bugcrowd", "hackerone", "intigriti"].includes(named)) return true;
  return /\b(?:bugcrowd|hackerone|intigriti)\b/i.test(text);
}

export function classifyTestMode(job) {
  if (!job || typeof job !== "object") return "unknown";
  if (job.research || job.researchKind === "proof") return "local";
  const text = fields(job);
  if (hasPublicSource(job, text)) return "local";
  if (testnetTarget(text)) return "live";
  if (surfaceWords(job)) return "live";
  if (saasPlatform(job, text)) return "live";
  if (liveServiceUrls(job, text).length) return "live";
  const httpUrls = [job?.repo, job?.programUrl, job?.sourceUrl, job?.url, ...urlsIn(text)]
    .map((value) => String(value || "").trim())
    .filter((value) => /^https?:\/\//i.test(value));
  // A listing path such as /jobs/id is not a program link. No http URL stays unknown.
  if (httpUrls.length && !hasPublicSource(job, text) && httpUrls.every((value) => isPostHost(hostOf(value)))) return "unresolved";
  return "unknown";
}

export function withTestMode(job) {
  if (!job || typeof job !== "object") return job;
  const testMode = classifyTestMode(job);
  return job.testMode === testMode ? job : { ...job, testMode };
}

export function countLiveJobs(jobs) {
  const open = (jobs || []).filter((job) => job && job.workBrief && job.open !== false);
  const live = open.filter((job) => classifyTestMode(job) === "live");
  return { open: open.length, live: live.length, titles: live.map((job) => job.title || job.id) };
}
