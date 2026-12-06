// Waitlist for /guild. Rows live in the GUILD_SIGNUPS KV binding.
// GET /guild/signups uses the same bearer as /x/review. The route stays closed when that secret is unset.
// Logs name the event and a status code. They do not include the email, the handle, or the token.

import { sameSecret } from "./x/sign.mjs";

const MAX_BODY = 8192;
const HOUR_MS = 3_600_000;
const RATE_LIMIT = 5;
const UTM = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];
const AGENTS = new Set(["claude-code", "codex", "other"]);

const MESSAGES = {
  email: "Enter a valid email.",
  agent: "Choose Claude Code, Codex, or other.",
  handle: "Use letters, numbers, dots, or underscores.",
  rate: "Too many tries from this network. Wait an hour and try again.",
  unavailable: "The waitlist is not ready yet. Try again later.",
  origin: "That request came from another site.",
  large: "That form is too large.",
  method: "Use POST to join the list.",
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function json(payload, status = 200) {
  return Response.json(payload, {
    status,
    headers: { "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

function html(title, heading, text, status) {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
@font-face{font-family:"IBM Plex Sans";src:url("/fonts/ibm-plex-sans.woff2") format("woff2");font-weight:400 600;font-display:swap}
@font-face{font-family:"Big Shoulders Display";src:url("/fonts/big-shoulders-display.woff2") format("woff2");font-weight:700 900;font-display:swap}
body{margin:0;background:#EEEEEC;color:#101010;font:400 17px/1.55 "IBM Plex Sans",system-ui,sans-serif}
main{max-width:40rem;margin:0 auto;padding:48px 18px}
h1{margin:0;font:900 clamp(2.6rem,8vw,4.4rem)/.9 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;text-transform:uppercase}
p{margin:16px 0 0}
a{color:inherit;font-weight:600}
:focus-visible{outline:3px solid #FF6A1A;outline-offset:2px}
</style>
</head>
<body>
<main>
<h1>${esc(heading)}</h1>
<p>${esc(text)}</p>
<p><a href="/guild">Back to the guild</a></p>
</main>
</body>
</html>`;
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}

function fail(code, status, request) {
  console.log(JSON.stringify({ event: "guild.signup", ok: false, error: code }));
  const message = MESSAGES[code] || "Something went wrong. Try again.";
  if (wantsJson(request)) return json({ ok: false, error: code, message }, status);
  return html("Clanksmith Guild", "Try that again.", message, status);
}

function wantsJson(request) {
  const type = request.headers.get("content-type") || "";
  const accept = request.headers.get("accept") || "";
  return type.includes("application/json") || accept.includes("application/json");
}

function guildPath(pathname) {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
}

function kvReady(env) {
  const kv = env?.GUILD_SIGNUPS;
  return kv && typeof kv.get === "function" && typeof kv.put === "function" && typeof kv.list === "function";
}

async function readBody(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    const error = new Error("large");
    error.code = "large";
    throw error;
  }
  const text = await request.text();
  if (text.length > MAX_BODY) {
    const error = new Error("large");
    error.code = "large";
    throw error;
  }
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

function cleanUtm(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .replace(/[^\w .,:/+|@-]/g, "")
    .slice(0, 120);
}

function pickUtm(source) {
  const out = {};
  for (const name of UTM) {
    const raw = source && typeof source.get === "function" ? source.get(name) : source?.[name];
    out[name] = cleanUtm(raw);
  }
  return out;
}

function mergeUtm(...parts) {
  const out = {};
  for (const name of UTM) {
    out[name] = "";
    for (const part of parts) {
      if (part?.[name]) {
        out[name] = part[name];
        break;
      }
    }
  }
  return out;
}

function utmFromReferer(request) {
  const header = request.headers.get("referer") || "";
  if (!header) return {};
  let referer;
  try {
    referer = new URL(header);
  } catch {
    return {};
  }
  if (referer.origin !== new URL(request.url).origin) return {};
  return pickUtm(referer.searchParams);
}

function cleanEmail(value) {
  const email = String(value ?? "").trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  if (email.includes("..")) return "";
  return email;
}

function cleanHandle(value) {
  let text = String(value ?? "").trim();
  if (!text) return "";
  text = text.replace(/^@+/, "");
  text = text.replace(/^https?:\/\/(www\.)?(x\.com|twitter\.com|github\.com)\//i, "");
  text = text.replace(/\/+$/, "");
  if (!text) return "";
  if (!/^[A-Za-z0-9._-]{1,39}$/.test(text)) return null;
  return text;
}

function cleanAgent(value) {
  const agent = String(value ?? "").trim().toLowerCase();
  return AGENTS.has(agent) ? agent : "";
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function rateKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  return (await sha256Hex("guild:" + ip)).slice(0, 16);
}

async function allow(kv, key, now) {
  const hour = Math.floor(Number(now) / HOUR_MS);
  const bucket = "rate:" + hour + ":" + key;
  const count = Number(await kv.get(bucket) || 0);
  if (count >= RATE_LIMIT) return false;
  await kv.put(bucket, String(count + 1), { expirationTtl: 60 * 60 * 2 });
  return true;
}

function success(request) {
  if (wantsJson(request)) return json({ ok: true });
  return new Response(null, {
    status: 303,
    headers: { location: "/guild/joined", "cache-control": "no-store", "x-robots-tag": "noindex" },
  });
}

async function createSignup(request, env, now) {
  if (!kvReady(env)) return fail("unavailable", 503, request);
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return fail("origin", 403, request);
  let input;
  try {
    input = await readBody(request);
  } catch (error) {
    return fail(error.code || "large", error.code === "large" ? 413 : 400, request);
  }
  const kv = env.GUILD_SIGNUPS;
  let allowed = false;
  try {
    allowed = await allow(kv, await rateKey(request), now);
  } catch {
    return fail("unavailable", 503, request);
  }
  if (!allowed) return fail("rate", 429, request);
  if (String(input.company ?? "").trim()) {
    console.log(JSON.stringify({ event: "guild.signup", ok: true, dropped: "honeypot" }));
    return success(request);
  }
  const email = cleanEmail(input.email);
  if (!email) return fail("email", 400, request);
  const agent = cleanAgent(input.agent);
  if (!agent) return fail("agent", 400, request);
  const handle = cleanHandle(input.handle);
  if (handle === null) return fail("handle", 400, request);
  const utm = mergeUtm(pickUtm(input), pickUtm(new URL(request.url).searchParams), utmFromReferer(request));
  try {
    const digest = await sha256Hex(email);
    const existingId = await kv.get("email:" + digest);
    let id = "";
    let createdAt = new Date(now).toISOString();
    let duplicate = false;
    if (existingId) {
      const previous = await kv.get("signup:" + existingId);
      if (previous) {
        const parsed = JSON.parse(previous);
        if (parsed?.id && parsed?.createdAt) {
          id = parsed.id;
          createdAt = parsed.createdAt;
          duplicate = true;
        }
      }
    }
    if (!id) id = crypto.randomUUID();
    const record = {
      id,
      email,
      agent,
      handle,
      utm_source: utm.utm_source,
      utm_medium: utm.utm_medium,
      utm_campaign: utm.utm_campaign,
      utm_content: utm.utm_content,
      createdAt,
    };
    await kv.put("signup:" + id, JSON.stringify(record));
    await kv.put("email:" + digest, id);
    console.log(JSON.stringify({ event: "guild.signup", ok: true, agent, duplicate }));
  } catch {
    return fail("unavailable", 503, request);
  }
  return success(request);
}

function csvCell(value) {
  const text = String(value ?? "");
  const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

async function listSignups(kv) {
  const signups = [];
  let cursor = undefined;
  for (let page = 0; page < 20; page++) {
    const listed = await kv.list({ prefix: "signup:", cursor, limit: 1000 });
    for (const key of listed.keys || []) {
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try {
        const row = JSON.parse(raw);
        if (row?.id && row?.email) signups.push(row);
      } catch {
        // Skip a corrupt row. The rest of the list still exports.
      }
    }
    if (listed.list_complete || !listed.cursor) break;
    cursor = listed.cursor;
  }
  signups.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  return signups;
}

async function exportSignups(request, env) {
  if (!env?.X_REVIEW_TOKEN) return json({ error: "not found" }, 404);
  const header = request.headers.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!(await sameSecret(provided, env.X_REVIEW_TOKEN))) return json({ error: "unauthorized" }, 401);
  if (!kvReady(env)) return json({ error: "not configured" }, 503);
  let signups;
  try {
    signups = await listSignups(env.GUILD_SIGNUPS);
  } catch {
    console.log(JSON.stringify({ event: "guild.export", ok: false }));
    return json({ error: "not configured" }, 503);
  }
  const format = new URL(request.url).searchParams.get("format");
  console.log(JSON.stringify({ event: "guild.export", ok: true, count: signups.length, format: format === "csv" ? "csv" : "json" }));
  if (format === "csv") {
    const headerRow = ["id", "email", "agent", "handle", "utm_source", "utm_medium", "utm_campaign", "utm_content", "createdAt"];
    const lines = [headerRow.join(",")];
    for (const row of signups) lines.push(headerRow.map((name) => csvCell(row[name] || "")).join(","));
    return new Response(lines.join("\n") + "\n", {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": "attachment; filename=\"guild-signups.csv\"",
        "cache-control": "no-store",
        "x-robots-tag": "noindex",
      },
    });
  }
  return json({ signups });
}

export async function handleGuild(request, env, options = {}) {
  const path = guildPath(new URL(request.url).pathname);
  if (path === "/guild/signups") {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    return exportSignups(request, env);
  }
  if (path === "/guild" && request.method === "POST") return createSignup(request, env, options.now ?? Date.now());
  return null;
}
