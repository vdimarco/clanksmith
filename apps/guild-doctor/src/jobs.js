// Main process only. Never forward a work brief, submission, credential
// or URL supplied by a listing to the renderer.
import { approvedOrigin } from "./auto-worker.js";

function validId(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id) && !/(?:gld|gwr|gwc)_/i.test(id);
}

export function jobDestination(origin, kind, id) {
  if (!approvedOrigin(origin)) return;
  if (kind === "history") return origin + "/guild/dashboard#work-history";
  if (kind === "desk") return origin + "/guild#jobs";
  if (!validId(id)) return;
  if (kind === "active") return origin + "/guild/dashboard#claim-" + id;
  if (kind === "open") return origin + "/guild#task-" + id;
}

// Do not echo server text, exceptions, or any private claim fields to the UI.
const startErrors = {
  invalid_request: "Open the listing again and choose how to start it.",
  not_signed_in: "Check your Guild sign-in before starting a job.",
  account_changed: "Your Guild account changed. Refresh the list before starting a job.",
  catalog_unavailable: "The job list is temporarily unavailable. Check again shortly.",
  job_unavailable: "That job is no longer available. Refresh the list to see open jobs.",
  worker_blocked: "Your worker cannot start this job now. Refresh the listing for the latest reason.",
  manual_blocked: "This job cannot be started manually right now. Refresh the listing.",
  already_started: "You already started this job. Check In progress for the assignment.",
  unsupported: "This Guild server does not support starting jobs in Doctor yet.",
  pending: "Doctor is already starting this job.",
  rate_limited: "The Guild received too many requests. Wait a moment and check again.",
  uncertain: "Doctor could not confirm the start. Check In progress before trying again.",
};

function failure(code) {
  return { ok: false, code, error: startErrors[code] };
}

// A start always targets one displayed listing. Never poll for substitute
// work or retry a write when its reply was lost.
export function createJobStarter(session, request = fetch) {
  const pending = new Set();
  return async function startJob(report, jobId, mode, accountId) {
    if (!validId(jobId) || !["worker", "manual"].includes(mode)) return failure("invalid_request");
    const { origin, token } = session.credential();
    const account = session.status().accountId;
    if (!account || !token || !approvedOrigin(origin)) return failure("not_signed_in");
    if (account !== accountId || account !== report?.accountId) return failure("account_changed");
    const open = report.jobBoard?.open;
    if (!report.jobBoard) return failure("unsupported");
    if (!open) return failure("catalog_unavailable");
    const listing = open.find(item => item.id === jobId);
    if (!listing) return failure("job_unavailable");
    if (typeof listing.workerReady !== "boolean") return failure("unsupported");
    if (mode === "worker" && !listing.workerReady) return failure("worker_blocked");
    if (mode === "manual" && listing.manualAllowed !== true) return failure("manual_blocked");
    const key = account + "/" + jobId;
    if (pending.has(key)) return failure("pending");
    pending.add(key);
    try {
      const response = await request(origin + "/guild/doctor/start", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(12000),
        headers: { authorization: "Bearer " + token, accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ jobId, mode, accountId }),
      });
      const body = await response.json().catch(() => null);
      const saved = session.credential();
      if (saved.origin !== origin || saved.token !== token || session.status().accountId !== account ||
          (body?.accountId !== undefined && body.accountId !== account)) return failure("account_changed");
      if (!response.ok || body?.ok !== true) {
        if (typeof body?.code === "string" && Object.hasOwn(startErrors, body.code)) return failure(body.code);
        if ([401, 403].includes(response.status)) return failure("not_signed_in");
        if ([404, 405].includes(response.status)) return failure("unsupported");
        if (response.status === 429) return failure("rate_limited");
        return failure("uncertain");
      }
      const { claimId, expiresAt, replayed } = body;
      if (mode !== body.mode || !validId(claimId) || !Number.isSafeInteger(expiresAt) ||
          expiresAt <= 0 || !Number.isFinite(new Date(expiresAt).getTime())) return failure("uncertain");
      return { ok: true, claimId, expiresAt, mode, replayed: replayed === true };
    } catch {
      return failure("uncertain");
    } finally {
      pending.delete(key);
    }
  };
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
