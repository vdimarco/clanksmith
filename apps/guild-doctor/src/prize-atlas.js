// Read the local board in the main process. Only selected plan fields cross
// the desktop bridge. Board links are never followed to obtain more data.
const board = "http://127.0.0.1:8792/";
const maxBytes = 2 * 1024 * 1024;
const plans = new Map([
  ["first-letters", "Vesuvius Challenge"],
  ["rule30-periodicity", "Rule 30"],
]);
const record = value => value && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value.filter(record) : [];

export function planUrl(id) {
  if (id === "board") return board + "#board";
  return plans.has(id) ? board + "#plan/" + id : "";
}

function reportUrl(id, value) {
  if (typeof value !== "string" || value.length > 240) return "";
  const pattern = id === "first-letters"
    ? /^http:\/\/127\.0\.0\.1:8791\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)?$/
    : /^http:\/\/127\.0\.0\.1:8792\/rule30\.html(?:#[a-z0-9]+(?:-[a-z0-9]+)*)?$/;
  return pattern.test(value) ? value : "";
}

function text(value, limit) {
  if (typeof value !== "string") return "";
  const plain = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  return plain.length > limit ? plain.slice(0, limit - 1).trimEnd() + "…" : plain;
}

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return "";
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value) ? value : "";
}

function project(id, entry) {
  const milestones = list(entry.milestones).slice(0, 24)
    .map(item => ({ text: text(item.text, 360), done: item.done === true })).filter(item => item.text);
  // Atlas prepends entries. Preserve its ordering for updates on the same day.
  const updates = list(entry.progress).map(item => ({ item, date: date(item.date) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const report = updates.map(({ item }) => reportUrl(id, item.url)).find(Boolean) || "";
  const progress = updates.slice(0, 3).map(({ item, date }) => ({
    title: text(item.title, 120), date, text: text(item.text, 1200),
  }));
  return {
    id, title: plans.get(id), goal: text(entry.goal, 600), summary: text(entry.summary, 1800),
    next: text(entry.next, 1800), reviewed: date(entry.reviewed), milestones, progress, report,
  };
}

async function readState(response) {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  // The length header can be missing or describe compressed bytes.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let body = "";
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > maxBytes) return null;
    body += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

export async function readPrizeAtlas({ request = fetch } = {}) {
  const unavailable = status => ({ status, revision: null, projects: [] });
  const signal = AbortSignal.timeout(2000);
  let response;
  try {
    response = await request(board + "api/state", {
      method: "GET", credentials: "omit", redirect: "error", cache: "no-store", signal,
    });
    if (response.status !== 200 || response.redirected) {
      await response.body?.cancel();
      return unavailable("offline");
    }
  } catch { return unavailable("offline"); }
  try {
    const state = await readState(response);
    if (!Number.isSafeInteger(state?.revision) || state.revision < 0 || !record(state.entries))
      return unavailable("invalid");
    const projects = [];
    for (const id of plans.keys()) {
      if (!Object.hasOwn(state.entries, id)) continue;
      const entry = state.entries[id];
      if (!record(entry)) return unavailable("invalid");
      projects.push(project(id, entry));
    }
    return { status: "connected", revision: state.revision, projects };
  } catch { return unavailable(signal.aborted ? "offline" : "invalid"); }
}
