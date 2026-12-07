// Waitlist for the Clanksmith guild. Signups live in the GUILD KV namespace.
// GET /guild/signups reuses the X_REVIEW_TOKEN bearer. The token is never logged.

import { sameSecret } from "./x/sign.mjs";

const MAX_BODY = 8192;
export const GUILD_RATE_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];

const AGENTS = new Map([
  ["claude-code", "claude-code"],
  ["claude code", "claude-code"],
  ["claudecode", "claude-code"],
  ["codex", "codex"],
  ["other", "other"],
]);

const encoder = new TextEncoder();

function json(payload, status = 200) {
  return Response.json(payload, {
    status,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

function html(body, status) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

function wantsJson(request) {
  const type = request.headers.get("content-type") || "";
  const accept = request.headers.get("accept") || "";
  return type.includes("application/json") || accept.includes("application/json");
}

function cleanUtm(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
}

function firstUtm(values) {
  for (const value of values) {
    const clean = cleanUtm(value);
    if (clean) return clean;
  }
  return "";
}

function refererParams(request) {
  const raw = request.headers.get("referer") || "";
  if (!raw) return new URLSearchParams();
  try {
    const referer = new URL(raw);
    if (referer.origin !== new URL(request.url).origin) return new URLSearchParams();
    return referer.searchParams;
  } catch {
    return new URLSearchParams();
  }
}

export function readUtm(input, request) {
  const url = new URL(request.url);
  const referer = refererParams(request);
  const utm = {};
  for (const key of UTM_KEYS) {
    const name = key.slice(4);
    utm[name] = firstUtm([input?.[key], url.searchParams.get(key), referer.get(key)]);
  }
  return utm;
}

export function validateGuild(input = {}) {
  if (String(input.guild_hp ?? "").trim()) return { ok: false, honeypot: true };
  const email = String(input.email ?? "").trim().toLowerCase();
  const agent = AGENTS.get(String(input.agent ?? "").trim().toLowerCase()) || "";
  let handle = String(input.handle ?? "").trim();
  if (handle.startsWith("@")) handle = handle.slice(1);
  const errors = [];
  if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) errors.push("Enter a valid email.");
  if (!agent) errors.push("Choose Claude Code, Codex, or other.");
  if (handle && !/^[A-Za-z0-9_-]{1,39}$/.test(handle)) errors.push("Use a short X or GitHub handle, or leave it blank.");
  if (errors.length) return { ok: false, error: errors[0] };
  return { ok: true, value: { email, agent, handle } };
}

function originOk(request) {
  const expected = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) return origin === expected;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  return true;
}

async function readBody(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  const text = await request.text();
  if (text.length > MAX_BODY) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try { return JSON.parse(text); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function rateKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  return (await sha256("guild:" + ip)).slice(0, 16);
}

async function allow(kv, key, now) {
  const hour = Math.floor(Number(now) / HOUR_MS);
  const bucket = "rate:" + hour + ":" + key;
  const count = Number(await kv.get(bucket) || 0);
  if (count >= GUILD_RATE_LIMIT) return false;
  await kv.put(bucket, String(count + 1), { expirationTtl: 60 * 60 * 2 });
  return true;
}

function recordFrom(id, value, utm, nowIso, prev) {
  return {
    id,
    email: value.email,
    agent: value.agent,
    handle: value.handle || prev?.handle || "",
    utmSource: utm.source || prev?.utmSource || "",
    utmMedium: utm.medium || prev?.utmMedium || "",
    utmCampaign: utm.campaign || prev?.utmCampaign || "",
    utmContent: utm.content || prev?.utmContent || "",
    createdAt: prev?.createdAt || nowIso,
    updatedAt: nowIso,
  };
}

async function storeSignup(kv, value, utm, now) {
  const nowIso = new Date(now).toISOString();
  const indexKey = "email:" + await sha256(value.email);
  const existingId = await kv.get(indexKey);
  if (existingId) {
    let prev = null;
    try { prev = JSON.parse(await kv.get("signup:" + existingId) || "null"); } catch { prev = null; }
    const record = recordFrom(existingId, value, utm, nowIso, prev);
    await kv.put("signup:" + existingId, JSON.stringify(record));
    return record;
  }
  const id = crypto.randomUUID();
  const record = recordFrom(id, value, utm, nowIso, null);
  await kv.put(indexKey, id);
  await kv.put("signup:" + id, JSON.stringify(record));
  return record;
}

export async function listSignups(kv) {
  const signups = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: "signup:", cursor, limit: 100 });
    for (const key of page.keys || []) {
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try { signups.push(JSON.parse(raw)); } catch { /* skip a corrupt row */ }
      if (signups.length >= 2000) return signups.sort(byCreated);
    }
    cursor = page.list_complete === false ? page.cursor : "";
  } while (cursor);
  return signups.sort(byCreated);
}

function byCreated(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt));
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"]/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
  }[ch]));
}

const RESULT_CSS = `
@font-face{font-family:"Big Shoulders Display";src:url("/fonts/big-shoulders-display.woff2") format("woff2");font-weight:700 900;font-style:normal;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url("/fonts/ibm-plex-sans.woff2") format("woff2");font-weight:400 600;font-style:normal;font-display:swap}
body{margin:0;background:#EEEEEC;color:#101010;font:400 17px/1.55 "IBM Plex Sans",system-ui,sans-serif}
.pg{max-width:720px;margin:0 auto;padding:28px 18px 64px}
a{color:inherit}
h1{font:900 clamp(3rem,12vw,5.5rem)/.88 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;text-transform:uppercase;margin:18px 0}
h1 span{background:#FF6A1A;padding:0 .08em}
p{margin:0 0 14px}
.links{display:flex;flex-wrap:wrap;gap:8px 22px;margin-top:22px;font-weight:600}
.links a{display:inline-flex;align-items:center;min-height:44px}
`;

function resultPage({ title, message }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="robots" content="noindex">
<style>${RESULT_CSS}</style>
</head>
<body>
<main class="pg">
<p><a href="/guild">Clanksmith guild</a></p>
<h1>${esc(title)}</h1>
<p>${esc(message)}</p>
<p class="links"><a href="/jobs">See the live jobs</a><a href="https://x.com/clanksmith">Follow @clanksmith on X</a></p>
</main>
</body>
</html>`;
}

function respond(request, payload, status) {
  if (wantsJson(request)) return json(payload, status);
  if (payload.ok) {
    return html(resultPage({
      title: "You're on the list.",
      message: "We'll email you when there is a spot. Joining does not promise work, earnings, or income. Your agent still runs on your own subscription.",
    }), status);
  }
  return html(resultPage({
    title: "Try again.",
    message: payload.error || "Something went wrong. Try again.",
  }), status);
}

async function bearerOk(request, env) {
  if (!env?.X_REVIEW_TOKEN) return json({ error: "not found" }, 404);
  const header = request.headers.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!(await sameSecret(provided, env.X_REVIEW_TOKEN))) return json({ error: "unauthorized" }, 401);
  return null;
}

async function exportSignups(request, env) {
  if (request.method !== "GET") return json({ error: "method" }, 405);
  const denied = await bearerOk(request, env);
  if (denied) return denied;
  if (!env.GUILD) return json({ error: "guild store is not configured" }, 503);
  try {
    const signups = await listSignups(env.GUILD);
    return json({ signups });
  } catch {
    console.log(JSON.stringify({ event: "guild.export", result: "error" }));
    return json({ error: "guild store is not configured" }, 503);
  }
}

async function submitGuild(request, env) {
  if (!originOk(request)) return respond(request, { ok: false, error: "That request came from the wrong site." }, 403);
  if (!env.GUILD) return respond(request, { ok: false, error: "The waitlist is not ready yet. Try again soon." }, 503);
  let input;
  try {
    input = await readBody(request);
  } catch (error) {
    return respond(request, { ok: false, error: "That form is too large." }, error.status || 413);
  }
  let allowed = false;
  try {
    allowed = await allow(env.GUILD, await rateKey(request), Date.now());
  } catch {
    console.log(JSON.stringify({ event: "guild.signup", result: "error" }));
    return respond(request, { ok: false, error: "The waitlist is not ready yet. Try again soon." }, 503);
  }
  if (!allowed) {
    console.log(JSON.stringify({ event: "guild.signup", result: "rate" }));
    return respond(request, { ok: false, error: "Too many tries from this network. Wait an hour and try again." }, 429);
  }
  const parsed = validateGuild(input);
  if (parsed.honeypot) {
    console.log(JSON.stringify({ event: "guild.signup", result: "dropped" }));
    return respond(request, { ok: true }, 200);
  }
  if (!parsed.ok) {
    console.log(JSON.stringify({ event: "guild.signup", result: "invalid" }));
    return respond(request, { ok: false, error: parsed.error }, 400);
  }
  try {
    await storeSignup(env.GUILD, parsed.value, readUtm(input, request), Date.now());
  } catch {
    console.log(JSON.stringify({ event: "guild.signup", result: "error" }));
    return respond(request, { ok: false, error: "The waitlist is not ready yet. Try again soon." }, 503);
  }
  console.log(JSON.stringify({ event: "guild.signup", result: "stored" }));
  return respond(request, { ok: true }, 200);
}

async function guildPage(request, env) {
  if (!env?.ASSETS) return html(resultPage({ title: "Guild", message: "The page is missing." }), 404);
  const url = new URL(request.url);
  url.pathname = "/guild/index.html";
  const asset = await env.ASSETS.fetch(new Request(url, request));
  const response = new Response(asset.body, asset);
  if (asset.status === 200) response.headers.set("cache-control", "public, max-age=300");
  else response.headers.set("cache-control", "no-store");
  return response;
}

function guildPath(pathname) {
  const path = pathname.replace(/\/+$/, "") || "/";
  if (path === "/guild/signups") return "export";
  if (path === "/guild") return "page";
  return "";
}

export async function handleGuild(request, env) {
  const kind = guildPath(new URL(request.url).pathname);
  if (!kind) return null;
  if (kind === "export") return exportSignups(request, env);
  if (request.method === "POST") return submitGuild(request, env);
  if (request.method === "GET" || request.method === "HEAD") return guildPage(request, env);
  return json({ error: "method" }, 405);
}
