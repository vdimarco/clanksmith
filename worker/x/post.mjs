// POST /x/post publishes as @clanksmith.
// Callers that cannot use the X connector send a bearer (X_REVIEW_TOKEN) and the post.
// The OAuth user token is the same one mention replies use. Neither token is logged.

import { assertBot } from "../../x/reply.mjs";
import { BOT_USER_ID } from "./policy.mjs";
import { sameSecret } from "./sign.mjs";

export const MAX_POSTS_PER_CALL = 8;
const MAX_BODY = 65536;
const MAX_TEXT = 280;
const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)];
const USERS_ME = "https://api.x.com/2/users/me?user.fields=username";
const TWEETS = "https://api.x.com/2/tweets";

function detailBlob(payload) {
  const messages = Array.isArray(payload?.errors)
    ? payload.errors.map((item) => String(item?.message || ""))
    : [];
  return [payload?.detail, payload?.title, payload?.type, payload?.reason, ...messages].join(" ");
}

// Self-serve X refuses a reply or a quote unless the other author mentioned
// @clanksmith or @clanksmith wrote the post. A later plain post can also be
// refused for a second cashtag; that retry drops the dollar signs.
function replyBlocked(status, payload) {
  if (status !== 403) return false;
  const text = detailBlob(payload).toLowerCase();
  return text.includes("not visible")
    || text.includes("mentioned")
    || text.includes("not allowed to reply")
    || text.includes("only reply")
    || text.includes("are the author")
    || text.includes("not-authorized-for-resource");
}

function statusUrlPattern() {
  return /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/(?:i\/status\/\d{1,20}|[A-Za-z0-9_]{1,15}\/status\/\d{1,20})\/?/gi;
}

function standaloneText(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(statusUrlPattern(), " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.!?])/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function hasStatusUrl(text) {
  return statusUrlPattern().test(String(text || ""));
}

function redact(text) {
  return text
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, "[redacted]");
}

function responseHeader(res, name) {
  const headers = res?.headers;
  if (!headers) return "";
  if (typeof headers.get === "function") return String(headers.get(name) || "").trim();
  const value = headers[name] || headers[String(name).toLowerCase()];
  return typeof value === "string" ? value.trim() : "";
}

function xApiError(status, payload, transactionId = "") {
  const parts = [];
  const detail = typeof payload?.detail === "string" ? payload.detail.trim() : "";
  const messages = Array.isArray(payload?.errors)
    ? payload.errors.map((item) => String(item?.message || "").trim()).filter(Boolean)
    : [];
  const reason = typeof payload?.reason === "string" ? payload.reason.trim() : "";
  const type = typeof payload?.type === "string" && payload.type.startsWith("https://") ? payload.type.trim() : "";
  if (detail) parts.push(detail);
  else if (messages.length) parts.push(messages.join("; "));
  if (reason && !parts.join(" ").toLowerCase().includes(reason.toLowerCase())) parts.push(reason);
  if (type && !parts.join(" ").includes(type)) parts.push(type);
  let text = redact(parts.join(" ").replace(/\s+/g, " ").trim());
  if (transactionId && /^[A-Za-z0-9._:-]{6,80}$/.test(transactionId)) {
    text = (text ? text + " " : "") + "x-transaction-id " + transactionId;
  }
  if (text.length > 300) text = text.slice(0, 297) + "...";
  const base = "X API " + (status || "error");
  return text ? base + ": " + text : base;
}

function cashtagLimited(payload) {
  return detailBlob(payload).toLowerCase().includes("cashtag");
}

function withoutCashtags(text) {
  if (typeof text !== "string") return "";
  return text.replace(/\$(\d[\d,]*(?:\.\d+)?[KkMmBb]?|[A-Za-z]{1,6})\b/g, "$1");
}

function skipStripRetry(payload) {
  const text = detailBlob(payload).toLowerCase();
  return text.includes("duplicate")
    || text.includes("not permitted to access this feature")
    || text.includes("credit")
    || text.includes("client-not-enrolled");
}

function json(payload, status = 200) {
  return Response.json(payload, { status, headers: { "cache-control": "no-store" } });
}

function textError(value) {
  if (typeof value !== "string" || !value.trim()) return "empty";
  if (value.length > MAX_TEXT) return "length";
  if (DASHES.some((dash) => value.includes(dash))) return "dash";
  return "";
}

function snowflake(id) {
  const value = String(id || "");
  if (!value || value.length > 20) return false;
  for (const char of value) {
    if (char < "0" || char > "9") return false;
  }
  return true;
}

function safeKey(value) {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 160) return "";
  for (const char of raw) {
    const ok = (char >= "a" && char <= "z")
      || (char >= "A" && char <= "Z")
      || (char >= "0" && char <= "9")
      || char === "_" || char === "." || char === ":" || char === "-";
    if (!ok) return "";
  }
  return raw;
}

async function textHash(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function statusUrl(id) {
  return "https://x.com/i/status/" + id;
}

async function readLimited(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY) {
      await reader.cancel();
      const error = new Error("too large");
      error.status = 413;
      throw error;
    }
    chunks.push(value);
  }
  const raw = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(raw);
}

async function authorized(request, env) {
  if (!env?.X_REVIEW_TOKEN) return { ok: false, status: 404, error: "not found" };
  const header = request.headers.get("authorization") || "";
  const provided = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!(await sameSecret(provided, env.X_REVIEW_TOKEN))) return { ok: false, status: 401, error: "unauthorized" };
  return { ok: true };
}

async function inboxFor(env, deps) {
  if (deps.inbox) return deps.inbox;
  if (!env?.X_INBOX) return null;
  const { durableInbox } = await import("./object.mjs");
  return durableInbox(env.X_INBOX);
}

function tokenProviderFor(env, deps, inbox) {
  if (typeof deps.tokenProvider === "function") return deps.tokenProvider;
  if (typeof inbox?.accessToken === "function") return (opts) => inbox.accessToken(opts);
  if (env?.X_OAUTH2_USER_TOKEN) return async () => env.X_OAUTH2_USER_TOKEN;
  return null;
}

async function authed(session, url, init = {}) {
  const send = (token) => session.fetchImpl(url, {
    method: init.method || "GET",
    headers: { ...(init.headers || {}), authorization: "Bearer " + token },
    body: init.body,
  });
  let res = await send(session.token);
  if (res?.status === 401 && session.tokenProvider) {
    const next = await session.tokenProvider({ force: true, unacceptable: session.token });
    if (next && next !== session.token) {
      session.token = next;
      res = await send(next);
    }
  }
  return res;
}

async function isClanksmith(session) {
  let res;
  try {
    res = await authed(session, USERS_ME, { method: "GET" });
  } catch {
    return false;
  }
  const payload = await res?.json?.().catch(() => null);
  const id = String(payload?.data?.id || "");
  const username = String(payload?.data?.username || "").replace(/^@/, "").toLowerCase();
  return Boolean(res?.ok) && id === BOT_USER_ID && username === "clanksmith";
}

async function createPost(session, body) {
  const res = await authed(session, TWEETS, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await res?.json?.().catch(() => ({}));
  return {
    ok: Boolean(res?.ok),
    status: res?.status || 0,
    id: String(payload?.data?.id || ""),
    payload: payload || {},
    transactionId: responseHeader(res, "x-transaction-id"),
  };
}

async function prepare(item) {
  const problem = textError(item?.text);
  if (problem) return { ready: false, result: { ok: false, error: problem } };
  if (item.reply_to_id != null && item.reply_to_id !== "" && !snowflake(item.reply_to_id)) {
    return { ready: false, result: { ok: false, error: "bad reply_to_id" } };
  }
  if (item.quote_tweet_id != null && item.quote_tweet_id !== "" && !snowflake(item.quote_tweet_id)) {
    return { ready: false, result: { ok: false, error: "bad quote_tweet_id" } };
  }
  let key = "";
  if (item.dedupe_key == null || String(item.dedupe_key).trim() === "") {
    key = "t:" + await textHash(item.text);
  } else {
    const raw = safeKey(item.dedupe_key);
    if (!raw) return { ready: false, result: { ok: false, error: "bad dedupe_key" } };
    key = "k:" + raw;
  }
  return {
    ready: true,
    text: item.text,
    key,
    replyTo: item.reply_to_id ? String(item.reply_to_id) : "",
    quoteId: item.quote_tweet_id ? String(item.quote_tweet_id) : "",
    fallback: typeof item.fallback_text === "string" ? item.fallback_text : "",
    kind: typeof item.kind === "string" && item.kind.length <= 40 ? item.kind : "",
    arm: typeof item.arm === "boolean" ? item.arm : undefined,
  };
}

function logged(row) {
  const line = { event: "x.post", ok: row.ok === true };
  if (row.id) line.id = row.id;
  if (row.error) line.error = row.error;
  if (row.replayed) line.replayed = true;
  if (row.kind) line.kind = row.kind;
  if (row.arm === true || row.arm === false) line.arm = row.arm;
  if (row.via) line.via = row.via;
  console.log(JSON.stringify(line));
  const out = { ok: row.ok === true };
  if (row.id) out.id = row.id;
  if (row.url) out.url = row.url;
  if (row.error) out.error = row.error;
  if (row.replayed) out.replayed = true;
  return out;
}

async function publish(row, session) {
  const reserved = await session.inbox.reserveOutbound({ key: row.key, now: session.now });
  if (!reserved?.ok) {
    if (reserved?.reason === "duplicate" && reserved.id) {
      return logged({
        ok: true,
        id: reserved.id,
        url: reserved.url || statusUrl(reserved.id),
        replayed: true,
        kind: row.kind, arm: row.arm,
      });
    }
    return logged({ ok: false, error: reserved?.reason || "duplicate", kind: row.kind, arm: row.arm });
  }
  try {
    const sent = await postOrFix(session, row, tweetBody(row.text, row.replyTo, row.quoteId), "");
    if (sent.done) return sent.done;
    const recovered = await recover(session, row, sent.sent);
    if (recovered) return recovered;
    await session.inbox.releaseOutbound({ key: row.key });
    return logged({ ok: false, error: xApiError(sent.sent.status, sent.sent.payload, sent.sent.transactionId), kind: row.kind, arm: row.arm });
  } catch {
    await session.inbox.releaseOutbound({ key: row.key });
    return logged({ ok: false, error: "send-failed", kind: row.kind, arm: row.arm });
  }
}

async function finish(session, row, sent, via) {
  if (!(sent?.ok && sent.id)) return null;
  const url = statusUrl(sent.id);
  await session.inbox.completeOutbound({ key: row.key, id: sent.id, url });
  return logged({ ok: true, id: sent.id, url, kind: row.kind, arm: row.arm, via });
}

async function postOrFix(session, row, body, via) {
  let sent = await sendBody(session, body);
  let posted = await finish(session, row, sent, via);
  if (posted) return { done: posted, sent };
  if (cashtagLimited(sent.payload) && typeof body.text === "string") {
    const plain = withoutCashtags(body.text);
    if (plain && plain !== body.text && !textError(plain)) {
      sent = await sendBody(session, { ...body, text: plain });
      posted = await finish(session, row, sent, "cashtag");
      if (posted) return { done: posted, sent };
    }
  }
  return { done: null, sent };
}

function refusedForLink(payload) {
  if (skipStripRetry(payload) || cashtagLimited(payload)) return false;
  const text = detailBlob(payload).toLowerCase();
  return text.includes("quote") || text.includes("mentioned") || text.includes("not visible");
}

async function recover(session, row, sent) {
  if (replyBlocked(sent.status, sent.payload) && (row.replyTo || row.quoteId)) {
    const plain = standaloneText(row.fallback);
    if (plain && !textError(plain)) {
      if (row.replyTo) {
        const quoted = await postOrFix(session, row, tweetBody(plain, "", row.replyTo), "quote");
        if (quoted.done) return quoted.done;
      }
      const again = await postOrFix(session, row, { text: plain }, "standalone");
      if (again.done) return again.done;
      await session.inbox.releaseOutbound({ key: row.key });
      return logged({ ok: false, error: xApiError(again.sent.status, again.sent.payload, again.sent.transactionId), kind: row.kind, arm: row.arm });
    }
    await session.inbox.releaseOutbound({ key: row.key });
    return logged({ ok: false, error: xApiError(sent.status, sent.payload, sent.transactionId), kind: row.kind, arm: row.arm });
  }
  if (!row.replyTo && !row.quoteId && sent.status === 403 && hasStatusUrl(row.text) && refusedForLink(sent.payload)) {
    const plain = standaloneText(row.text);
    if (plain && plain !== row.text && !textError(plain)) {
      const again = await postOrFix(session, row, { text: plain }, "standalone");
      if (again.done) return again.done;
      await session.inbox.releaseOutbound({ key: row.key });
      return logged({ ok: false, error: xApiError(again.sent.status, again.sent.payload, again.sent.transactionId), kind: row.kind, arm: row.arm });
    }
  }
  return null;
}

function tweetBody(text, replyTo, quoteId) {
  const body = { text };
  if (replyTo) body.reply = { in_reply_to_tweet_id: replyTo };
  if (quoteId) body.quote_tweet_id = quoteId;
  return body;
}

async function sendBody(session, body) {
  try {
    return await createPost(session, body);
  } catch {
    return { ok: false, status: 0, id: "", payload: {} };
  }
}

export async function handleOutboundPost(request, env, deps = {}) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const auth = await authorized(request, env);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  let raw = "";
  try {
    raw = await readLimited(request);
  } catch (error) {
    return json({ error: "too large" }, error.status || 413);
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "bad json" }, 400);
  }
  const many = Array.isArray(body);
  const items = many ? body : [body];
  if (!items.length) return json({ error: "empty" }, 400);
  if (items.length > MAX_POSTS_PER_CALL) return json({ error: "too many" }, 400);
  if (items.some((item) => !item || typeof item !== "object" || Array.isArray(item))) {
    return json({ error: "bad item" }, 400);
  }

  const prepared = [];
  for (const item of items) prepared.push(await prepare(item));
  const ready = prepared.some((row) => row.ready);
  if (!ready) {
    const results = prepared.map((row) => logged(row.result));
    return json(many ? results : results[0]);
  }

  try {
    assertBot(env?.X_BOT_USERNAME || "clanksmith");
  } catch {
    return json({ error: "not clanksmith" }, 403);
  }

  const inbox = await inboxFor(env, deps);
  if (!inbox?.reserveOutbound) return json({ error: "inbox is not configured" }, 503);
  const tokenProvider = tokenProviderFor(env, deps, inbox);
  let token = "";
  try {
    token = tokenProvider ? await tokenProvider() : "";
  } catch {
    token = "";
  }
  if (!token) return json({ error: "user token is not configured" }, 503);

  const session = {
    token,
    tokenProvider,
    // Workers throw "Illegal invocation" when fetch is called as a method of another object.
    fetchImpl: deps.fetchImpl || ((...args) => globalThis.fetch(...args)),
    inbox,
    now: deps.now ? deps.now() : Date.now(),
  };
  if (!(await isClanksmith(session))) return json({ error: "not clanksmith" }, 403);

  const results = [];
  for (const row of prepared) {
    results.push(row.ready ? await publish(row, session) : logged(row.result));
  }
  return json(many ? results : results[0]);
}
