// Emails a member when a held claim is near expiry, or when claimable work is idle.
// Uses the same Resend sender as signup mail. At most one note per member per 12 hours.
// A member who turns reminders off is skipped. The letter never includes a token.

import { mailFrom } from "./mail.mjs";
import { formatDue } from "./time.mjs";

export const NUDGE_GAP_MS = 12 * 60 * 60 * 1000;

export function nudgeLetter({ handle, kind, claims = [] }) {
  const lines = [];
  if (handle) lines.push("Membership: " + handle, "");
  if (kind === "released") {
    lines.push("A job you had claimed is back in the queue.");
    lines.push("There was no recent activity, so the Guild released it. You do not need to do anything.");
    for (const claim of claims) lines.push((claim.title || "A job") + " can be taken by someone else.");
  } else if (kind === "expiring") {
    lines.push("A Guild job you hold is running out of time.");
    lines.push("You do not need to do anything. If nobody is working on it, the Guild puts it back in the queue.");
    lines.push("Each link below works once, then it expires.");
    for (const claim of claims) {
      const when = formatDue(claim.expiresAt);
      lines.push("", (claim.title || "A job") + " runs out at " + (when || "soon") + ".");
      if (claim.extendUrl) lines.push("Keep it for 4 more hours: " + claim.extendUrl);
      if (claim.releaseUrl) lines.push("Put it back in the queue: " + claim.releaseUrl);
      if (claim.openUrl) lines.push("See this job: " + claim.openUrl);
    }
  } else {
    lines.push("Guild work is available and no agent has checked in recently.");
    lines.push("Sign in when you want to connect an agent: https://clanksmith.com/guild");
  }
  lines.push("", "To stop these notes, sign in at https://clanksmith.com/guild/dashboard and turn reminders off.");
  const subject = kind === "expiring"
    ? "A Guild job is running out of time"
    : kind === "released"
      ? "A Guild job went back in the queue"
      : "Guild work is available";
  return { subject, text: lines.join("\n") };
}

async function sendNudgeEmail({ env, item, fetchImpl }) {
  const from = mailFrom(env);
  if (!env?.RESEND_API_KEY || !from || !item?.email) return { sent: false };
  const letter = nudgeLetter(item);
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "guild-nudge/" + item.memberId + "/" + item.nonce,
      },
      body: JSON.stringify({
        from,
        to: [item.email],
        subject: letter.subject,
        text: letter.text,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const status = res?.status || 0;
    try { await res.body?.cancel?.(); } catch { /* the status is enough */ }
    return { sent: status >= 200 && status < 300 };
  } catch {
    return { sent: false };
  }
}

async function sendOne(env, item, call, fetchImpl) {
  let sent = false;
  try {
    const result = await sendNudgeEmail({ env, item, fetchImpl });
    sent = result.sent === true;
  } catch {
    sent = false;
  }
  try {
    await call("finishNudge", {
      memberId: item.memberId,
      sent,
      now: Date.now(),
      kind: item.kind || "",
      claimIds: (item.claims || []).map((row) => row.claimId).filter(Boolean),
    });
  } catch {
    console.log(JSON.stringify({ event: "guild.nudge", result: "error", kind: item.kind || "" }));
  }
  console.log(JSON.stringify({ event: "guild.nudge", result: sent ? "sent" : "failed", kind: item.kind || "" }));
}

export async function deliverGuildNudges(env, deps = {}) {
  const call = deps.call;
  if (typeof call !== "function") return;
  const fetchImpl = deps.fetchImpl || env?.GUILD_FETCH || globalThis.fetch;
  let claimable = false;
  try {
    const jobs = typeof deps.jobs === "function" ? await deps.jobs() : [];
    claimable = Array.isArray(jobs) && jobs.some((job) => job && job.workBrief);
  } catch {
    claimable = false;
  }
  let due = [];
  try {
    due = await call("claimDueNudges", { now: Date.now(), claimable });
  } catch {
    console.log(JSON.stringify({ event: "guild.nudge", result: "error" }));
    return;
  }
  if (!Array.isArray(due) || !due.length) return;
  await Promise.all(due.map((item) => sendOne(env, item, call, fetchImpl)));
}
