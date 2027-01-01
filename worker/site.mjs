import { readMarkets } from "./markets/feed.mjs";
import { renderMarkets } from "./markets/page.mjs";
import { closedRounds, readPipeline } from "./guild/pipeline.mjs";
// Response rules for the clanksmith.com Worker.
// www and plain HTTP go to https://clanksmith.com.
// /mcp is the relay. /x/webhook and /x/review are the X reply inbox.
// /x/post publishes as @clanksmith for callers that cannot use the X connector.
// /jobs.json is the same list, for the homepage. /guild is the guild: join, desk, and review.
// Every other path is a static asset from ../site.
// Public acquisition pages opt into measurement in withMeasurement.
import { withMeasurement } from "./ads.mjs";
import { handleGuild } from "./guild.mjs";
import { connectorMetadata } from "./guild/connector-auth.mjs";
import { privyReady } from "./guild/privy.mjs";
import { collectJobs, jobsJsonResponse, jobsResponse } from "./x/boardjob.mjs";
import { handleX } from "./x/handle.mjs";
import { publicCounters, recoverCampaign } from "./x/campaign.mjs";
import { handleOutboundPost } from "./x/post.mjs";
import { handleJobSubmission } from "./x/submit-http.mjs";

const SECURITY = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "content-security-policy":
    "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com 'sha256-b/4t8mzVJtbwR4lsOdF+wNMx9N5ePlUatFWdF5hGwMk=' https://bzrcdn.openai.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "img-src 'self' data: https://bzr.openai.com; font-src 'self' https://fonts.gstatic.com; " +
    "connect-src 'self' https://rpc.mainnet.fastnear.com https://rpc.testnet.fastnear.com https://bzr.openai.com https://bzrcdn.openai.com; " +
    "base-uri 'none'; form-action 'self' https://x.com; frame-ancestors 'none'",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const BOARD_CSP = SECURITY["content-security-policy"].replace(
  "https://rpc.mainnet.fastnear.com https://rpc.testnet.fastnear.com https://bzr.openai.com https://bzrcdn.openai.com",
  "https:",
);
const DOCTOR_CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const DOCTOR_ASSETS = new Map([
  ["", "text/html"], ["index.html", "text/html"], ["manifest.webmanifest", "application/manifest+json"],
  ["sw.js", "text/javascript"], ["app.js", "text/javascript"], ["app.css", "text/css"],
  ["icon-192.png", "image/png"], ["mascot.png", "image/png"],
]);

const LOCAL = new Set(["localhost", "127.0.0.1"]);

export function withPrivyCsp(policy) {
  let next = policy;
  if (!next.includes("https://esm.sh")) {
    next = next.replace("script-src 'self'", "script-src 'self' https://esm.sh https://cdn.esm.sh");
  }
  if (next.includes("https://auth.privy.io")) return next;
  next = next.replace("connect-src 'self'", "connect-src 'self' https://auth.privy.io https://api.privy.io https://*.rpc.privy.systems");
  if (next.includes("frame-src ")) next = next.replace("frame-src ", "frame-src https://auth.privy.io https://*.privy.io ");
  else next = next.replace("frame-ancestors 'none'", "frame-src https://auth.privy.io https://*.privy.io; frame-ancestors 'none'");
  return next;
}

function cacheFor(pathname, status, type) {
  if (status !== 200) return "no-store";
  if (pathname.startsWith("/fonts/")) return "public, max-age=31536000, immutable";
  if (/^(text\/html|text\/javascript|text\/css|application\/json)/.test(type)) return "public, max-age=300";
  return "public, max-age=86400";
}

export function isRelayPath(pathname) {
  return pathname === "/mcp" || pathname === "/mcp/";
}

function relayRequest(request) {
  const url = new URL(request.url);
  if (url.pathname === "/mcp") return request;
  url.pathname = "/mcp";
  return new Request(url, request);
}

async function boardInbox(env) {
  if (!env?.X_INBOX) return null;
  const { durableInbox } = await import("./x/object.mjs");
  return durableInbox(env.X_INBOX);
}

async function publicJobs(inbox, env, includeClosed = false) {
  const [board, pipeline] = await Promise.all([collectJobs(inbox), readPipeline(env.GUILD)]);
  return [...board.filter(job => includeClosed || !closedRounds.has(job.id)), ...pipeline];
}

export async function handleRequest(request, env, options = {}) {
  return withMeasurement(await routeSite(request, env, options), new URL(request.url).pathname, env, request);
}

async function routeSite(request, env, options = {}) {
  const url = new URL(request.url);
  if (!LOCAL.has(url.hostname)) {
    if (url.hostname === "www.clanksmith.com" || url.protocol === "http:") {
      if (url.hostname === "www.clanksmith.com") url.hostname = "clanksmith.com";
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
  }
  const metadata = connectorMetadata(request);
  if (metadata) return metadata;
  if (isRelayPath(url.pathname)) return options.relay(relayRequest(request));
  if (url.pathname === "/x/campaign.json" && request.method === "GET") {
    const inbox = options.inbox || await boardInbox(env);
    if (!inbox?.campaignRecord) return new Response(null, { status: 503 });
    const counters = url.searchParams.get("public_metrics") === "1";
    if (counters) await recoverCampaign(env, inbox, Date.now());
    const records = await inbox.campaignRecord();
    const posts = Object.values(records).filter(r => /^\d{1,20}$/.test(r.id))
      .map(r => ({ scheduled: r.scheduled, url: "https://x.com/clanksmith/status/" + r.id,
        ...(counters ? {public_metrics:publicCounters(r)} : {}) }));
    return Response.json({ campaign: "pay27", posts }, { headers: { "cache-control": "public, max-age=60" } });
  }
  if (url.pathname === "/x/post") return handleOutboundPost(request, env, options);
  if (url.pathname === "/x/webhook" || url.pathname === "/x/review") return handleX(request, env, options);
  if (["/jobs/markets", "/jobs/markets/", "/jobs/markets.json"].includes(url.pathname)) {
    if (!["GET", "HEAD"].includes(request.method))
      return new Response(null, { status: 405, headers: { ...SECURITY, allow: "GET, HEAD" } });
    const json = url.pathname.endsWith(".json");
    const view = await readMarkets(env.GUILD, Object.fromEntries(url.searchParams));
    const body = json ? JSON.stringify(view) : renderMarkets(view);
    return new Response(request.method === "HEAD" ? null : body, {
      headers: { ...SECURITY, "cache-control": "public, max-age=60",
        "content-type": (json ? "application/json" : "text/html") + "; charset=utf-8" },
    });
  }
  if (url.pathname === "/jobs.json") {
    const inbox = options.jobsInbox || await boardInbox(env);
    const payload = jobsJsonResponse(url, await publicJobs(inbox, env));
    const response = new Response(payload.body, {
      status: payload.status,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": payload.cache },
    });
    for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
    return response;
  }
  if (url.pathname === "/jobs" || url.pathname.startsWith("/jobs/")) {
    const inbox = options.jobsInbox || await boardInbox(env);
    if (/^\/jobs\/[^/]+\/submissions\/?$/.test(url.pathname) && closedRounds.has(url.pathname.split("/")[2]))
      return new Response("This round is closed.", { status: 410 });
    const submitted = await handleJobSubmission(request, env, inbox);
    if (submitted) {
      const headers = new Headers(submitted.headers);
      for (const [name, value] of Object.entries(SECURITY)) headers.set(name, value);
      if (env.TURNSTILE_SITE_KEY) {
        headers.set("content-security-policy", SECURITY["content-security-policy"]
          .replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com")
          .replace("frame-ancestors 'none'", "frame-src https://challenges.cloudflare.com; frame-ancestors 'none'"));
      }
      return new Response(submitted.body, { status: submitted.status, headers });
    }
    const page = jobsResponse(url, await publicJobs(inbox, env, url.pathname.replace(/\/$/, "") !== "/jobs"), { turnstileSiteKey: env.TURNSTILE_SITE_KEY || "" });
    if (page) {
      const response = new Response(page.body, {
        status: page.status,
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": page.cache },
      });
      for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
      return response;
    }
  }
  if (url.pathname === "/guild/app" && ["GET", "HEAD"].includes(request.method)) {
    url.pathname += "/";
    return new Response(null, { status: 308, headers: { ...SECURITY, location: url.href, "cache-control": "no-store" } });
  }
  // Static installation requests need no Guild session or analytics retry.
  // The two API paths still go through handleGuild.
  const doctorFile = url.pathname.startsWith("/guild/app/") ? url.pathname.slice("/guild/app/".length) : null;
  const doctorType = DOCTOR_ASSETS.get(doctorFile);
  if (!doctorType && (url.pathname === "/guild" || url.pathname.startsWith("/guild/"))) {
    const guild = await handleGuild(request, env, options.ctx);
    if (guild) {
      for (const [name, value] of Object.entries(SECURITY)) guild.headers.set(name, value);
      if (env?.TURNSTILE_SITE_KEY) {
        guild.headers.set("content-security-policy", SECURITY["content-security-policy"]
          .replace("script-src 'self'", "script-src 'self' https://challenges.cloudflare.com")
          .replace("frame-ancestors 'none'", "frame-src https://challenges.cloudflare.com; frame-ancestors 'none'"));
      }
      if (privyReady(env)) guild.headers.set("content-security-policy", withPrivyCsp(guild.headers.get("content-security-policy") || SECURITY["content-security-policy"]));
      if (url.pathname === "/guild/onboarding" || url.pathname.startsWith("/guild/onboarding/")) {
        const policy = guild.headers.get("content-security-policy") || "";
        if (!policy.includes("http://127.0.0.1:47321")) {
          guild.headers.set("content-security-policy", policy.replace(/(connect-src [^;]+)/, "$1 http://127.0.0.1:47321"));
        }
      }
      return guild;
    }
  }
  const asset = await env.ASSETS.fetch(request);
  const response = new Response(asset.body, asset);
  for (const [name, value] of Object.entries(SECURITY)) response.headers.set(name, value);
  if (url.pathname.startsWith("/board/")) {
    response.headers.set("content-security-policy", BOARD_CSP);
  }
  if (asset.status === 200 || asset.status === 404) {
    response.headers.set("cache-control", cacheFor(url.pathname, asset.status, asset.headers.get("content-type") || ""));
  }
  if (doctorFile !== null) {
    response.headers.set("content-security-policy", DOCTOR_CSP);
    if (doctorFile === "sw.js") response.headers.set("service-worker-allowed", "/guild/app/");
    if (asset.status === 200 && doctorType) {
      response.headers.set("content-type", doctorType + (doctorType === "image/png" ? "" : "; charset=utf-8"));
    }
    // Revalidate the anonymous shell online. Only the service worker holds its offline copy.
    response.headers.set("cache-control", !doctorType || doctorFile === "sw.js" || url.search || asset.status !== 200
      ? "no-store" : "public, no-cache, must-revalidate");
  }
  return response;
}
