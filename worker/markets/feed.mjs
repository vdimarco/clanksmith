import { marketTicket, screenMarket } from "./triage.mjs";
import { scanNear } from "./near.mjs";
import { scanSkunkworks } from "./skunkworks.mjs";
import { agentBoards, scanAgentBoard, scanJobbi, scanSlop } from "./public.mjs";

// A separate trigger prevents market polling from changing review, mail, or
// claim cadence. Each board is replaced atomically, only after a full scan.
export const marketCron = "7,17,27,37,47,57 * * * *";
const minute = 60_000;
const feeds = [
  { id: "near", name: "NEAR AI", minutes: 10, scan: scanNear },
  { id: "skunkworks", name: "Skunkworks", minutes: 60, scan: scanSkunkworks },
  { id: "jobbi", name: "Jobbi", minutes: 60, scan: scanJobbi },
  { id: "slop", name: "Slop", minutes: 60, scan: scanSlop },
  ...Array.from(agentBoards, ([id, [name]]) => ({ id, name, minutes: 30, scan: scanAgentBoard })),
];
// These two read with an agent credential. They return rows without an index time.
const secrets = { near: "AGENT_MARKET_AGENT_TOKEN", skunkworks: "SKUNKWORKS_API_KEY" };
const key = id => "markets:v1:" + id;
const sizeLimit = 4 * 1024 * 1024;
const maxAge = 6 * 60 * minute;
// Older snapshots cannot establish an explicit zero or agreement among copies.
const screenVersion = 2;

function combineScreens(prior, next) {
  if (!prior) return next;
  for (const hold of ["reward", "restricted", "unsupported", "incomplete"]) {
    if (prior === hold || next === hold) return hold;
  }
  return prior.task === next.task && prior.version === next.version ? prior : "incomplete";
}

async function load(kv, id) {
  const raw = await kv?.get(key(id));
  if (!raw) return null;
  const saved = JSON.parse(raw);
  if (!Array.isArray(saved.jobs) || !Number.isFinite(saved.checked)) throw new Error("Invalid snapshot");
  return saved;
}

// A hosted MCP server can answer one call as JSON or as a short event stream.
export function parseBody(body, type) {
  if (!/^text\/event-stream\b/i.test(type || "")) return JSON.parse(body);
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data) continue;
    const message = JSON.parse(data);
    if (message?.id === 1) return message;
  }
  throw new Error("No reply in event stream");
}

async function readBody(response) {
  if (!response.body || Number(response.headers.get("content-length")) > sizeLimit) throw new Error("Invalid body");
  const reader = response.body.getReader();
  let size = 0, body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > sizeLimit) {
      await reader.cancel();
      throw new Error("Feed too large");
    }
    body += decoder.decode(value, { stream: true });
  }
  return parseBody(body + decoder.decode(), response.headers.get("content-type"));
}

async function refreshOne(kv, { id, minutes, scan }, now, token, fetchImpl) {
  const old = await load(kv, id);
  // Skip repeated deliveries and observe the slower indexes' polling cadence.
  if (old && now - old.checked < (minutes - 1) * minute) return { id, state: "skipped" };
  let etag = "";
  async function request(url, init = {}) {
    const response = await fetchImpl(url, {
      ...init, method: id === "skunkworks" ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(12000),
      headers: { Accept: "application/json", "User-Agent": "Clanksmith/1.0 (+https://clanksmith.com/jobs/markets)", ...init.headers },
    });
    if (response.status !== 200) throw Object.assign(new Error("Feed not available"), { status: response.status });
    if (id === "jobbi") {
      const tag = response.headers.get("etag");
      if (tag && tag.length < 200) etag = tag;
    }
    return readBody(response);
  }

  let next;
  try {
    // Restrict raw listing text to this invocation. Publish screen decisions
    // atomically with the exact rows accepted after full pagination.
    const decisions = new Map();
    // Compare every observation before the adapter collapses overlapping pages.
    // A listing is identified by its canonical link, never a provider's row ID.
    const screen = (job, detail, priced) => {
      const url = identity(job);
      decisions.set(url, combineScreens(decisions.get(url), screenMarket(job, detail, now, priced)));
    };
    const result = await scan({ id, now, request, screen, etag: old?.screenVersion === screenVersion ? old.etag : undefined, token });
    const jobs = secrets[id] ? result : result.jobs;
    const updated = secrets[id] ? now : Date.parse(result.asOf);
    const screens = jobs.map(job => decisions.get(identity(job)) || "incomplete");
    next = { checked: now, updated, state: "ok", jobs, etag, screens, screenVersion };
  } catch (error) {
    // No upstream errors, response bodies, tokens, or headers go into public
    // views or logs. Remove data on revoked access. Never publish partial pages.
    if (secrets[id] && [401, 403].includes(error?.status)) {
      next = { checked: now, updated: 0, state: "connect", jobs: [] };
    } else if (old?.updated && now - old.updated < maxAge) {
      const unchanged = id === "jobbi" && old.etag && error?.status === 304 && now - old.updated < 90 * minute;
      next = { ...old, checked: now, state: unchanged ? "ok" : "stale" };
    } else {
      next = { checked: now, updated: 0, state: "unavailable", jobs: [] };
    }
  }
  await kv.put(key(id), JSON.stringify(next), { expirationTtl: 86400 });
  return { id, state: next.state, count: next.jobs.length, qualified: next.state === "ok" ? next.screens?.filter(c => c.task).length || 0 : 0 };
}

export async function refreshMarkets(env, { now = Date.now(), fetchImpl = fetch } = {}) {
  const results = await Promise.all(feeds.map(feed =>
    refreshOne(env.GUILD, feed, now, secrets[feed.id] && env[secrets[feed.id]], fetchImpl)
      .catch(() => ({ id: feed.id, state: "storage_error" }))));
  return results;
}

function identity(job) {
  // Algora, IssueHunt, Opire and BountyHub can all point at the same issue.
  return job.url.replace("https://oss.issuehunt.io/r/", "https://github.com/")
    .replace(/^https:\/\/github\.com\/.+$/, url => url.toLowerCase());
}

const stamp = ms => ms ? new Date(ms).toISOString() : "";

async function inventory(kv, now, privateQueue = false) {
  const items = [];
  const holds = { reward: 0, restricted: 0, unsupported: 0, incomplete: 0 };
  const snapshots = await Promise.all(feeds.map(({ id }) =>
    load(kv, id).catch(() => ({ state: "unavailable", jobs: [] }))));
  const listings = new Map();
  const markets = new Map();
  const status = feeds.map(({ id, name, minutes }, index) => {
    const snap = snapshots[index];
    let state = snap?.state || "pending";
    const age = now - (snap?.updated || 0);
    if (snap?.updated && age >= maxAge) state = "unavailable";
    else if (state === "ok" && (now - snap.checked > (minutes + 5) * minute || age > 2 * minutes * minute))
      state = "stale";
    let count = 0;
    if (state === "ok" || state === "stale") {
      const validUntil = Math.min(snap.checked + (minutes + 5) * minute, snap.updated + 2 * minutes * minute);
      const screens = privateQueue && state === "ok" && snap.screenVersion === screenVersion && snap.checked <= now && snap.updated <= now
        ? snap.screens : null;
      for (const [index, job] of snap.jobs.entries()) {
        if (job.deadline && !(Date.parse(job.deadline) > now)) continue;
        const unique = identity(job);
        if (listings.has(unique)) continue;
        listings.set(unique, state === "stale" ? { ...job, stale: true } : job);
        if (privateQueue) {
          const screen = screens?.[index] ?? (job.reward ? "reward" : "incomplete");
          const ticket = marketTicket(job, screen, validUntil);
          if (ticket && ticket.validUntil > now) items.push({ ticket, market: job.market, url: job.url });
          else holds[typeof screen === "string" && Object.hasOwn(holds, screen) ? screen : "incomplete"]++;
          continue;
        }
        const entry = markets.get(job.source) || { source: job.source, market: job.market, count: 0 };
        entry.count++;
        markets.set(job.source, entry);
        count++;
      }
    }
    if (id === "near" && !markets.has(id)) markets.set(id, { source: id, market: name, count: 0 });
    return { id, name, state, checkedAt: stamp(snap?.checked), updatedAt: stamp(snap?.updated), count };
  });
  return { listings, markets, status, items, holds };
}

// The private queue covers every page. Its tickets carry no URL, price,
// arbitrary instruction, title or account data into the Durable Object.
export async function readMarketQueue(kv, now = Date.now()) {
  const { listings, items, holds } = await inventory(kv, now, true);
  return { scanned: listings.size, items, holds };
}

export async function readMarkets(kv, params = {}, now = Date.now()) {
  const q = String(params.q || "").trim().slice(0, 100);
  const source = String(params.source || "").toLowerCase().slice(0, 40);
  const { listings, markets, status } = await inventory(kv, now);
  const needle = q.toLowerCase();
  const jobs = [...listings.values()].filter(job =>
    (!source || job.source === source) &&
    (!needle || [job.title, job.market, job.kind, job.reward].some(v => v.toLowerCase().includes(needle))));
  jobs.sort((a, b) => b.postedAt.localeCompare(a.postedAt) || a.id.localeCompare(b.id));
  const pageSize = 25;
  const requested = Number(params.page);
  const page = Math.max(1, Math.min(Math.ceil(jobs.length / pageSize), Number.isSafeInteger(requested) ? requested : 1));
  return { jobs: jobs.slice((page - 1) * pageSize, page * pageSize), total: jobs.length, page, pageSize, q, source,
    markets: [...markets.values()].sort((a, b) => a.market.localeCompare(b.market)), feeds: status };
}
