// Main process only. Never forward a work brief, submission, credential
// or URL supplied by a listing to the renderer.
import { approvedOrigin } from "./auto-worker.js";

export function jobDestination(origin, kind, id) {
  if (!approvedOrigin(origin)) return;
  if (kind === "history") return origin + "/guild/dashboard#work-history";
  if (kind === "desk") return origin + "/guild#jobs";
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || /(?:gld|gwr|gwc)_/i.test(id)) return;
  if (kind === "active") return origin + "/guild/dashboard#claim-" + id;
  if (kind === "open") return origin + "/guild#task-" + id;
}

// Older servers only return counts from Doctor. list_guild_jobs lists
// manual claims without the check-in or private drafts returned by my_status.
function legacyBoard(data) {
  if (!data?.ok || !Array.isArray(data.jobs)) return;
  const active = data.jobs.filter(row => row?.state === "yours")
    .map(row => ({ id: row.claimId, title: row.title, expiresAt: row.expiresAt, automatic: false }));
  for (const row of Array.isArray(data.dueSoon) ? data.dueSoon : []) {
    if (row?.claimId && !active.some(claim => claim.id === row.claimId))
      active.push({ id: row.claimId, title: row.title, expiresAt: row.expiresAt, automatic: null });
  }
  return { active, open: data.jobs.filter(row => row?.state === "open") };
}

export async function readJobs({ session, report, parse, request = fetch }) {
  const account = session.status().accountId;
  const { origin, token } = session.credential();
  if (!account || !token || report?.accountId !== account || !approvedOrigin(origin)) return;
  const options = {
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    redirect: "error", signal: AbortSignal.timeout(8000),
  };
  let board;
  if (report.jobBoard) {
    const response = await request(origin + "/guild/doctor?jobs=1", options);
    if (!response.ok) return;
    const data = await response.json();
    if (!data?.ok || data.accountId !== account) return;
    board = parse(data.jobBoard, data.now || Date.now());
  } else {
    const response = await request(origin + "/guild/mcp", {
      ...options, method: "POST",
      headers: { ...options.headers, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_guild_jobs", arguments: {} } }),
    });
    if (!response.ok) return;
    const data = await response.json();
    board = parse(legacyBoard(data?.result?.structuredContent), Date.now());
  }
  const saved = session.credential();
  if (saved.origin === origin && saved.token === token && session.status().accountId === account) return board;
}
