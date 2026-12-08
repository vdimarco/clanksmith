// Emails a member when a held claim is near expiry, or when claimable work is idle.
// Uses the same Resend sender as signup mail. At most one note per member per 12 hours.
// A member who turns reminders off is skipped. The letter never includes a token.

import { mailFrom } from "./mail.mjs";

export const NUDGE_GAP_MS = 12 * 60 * 60 * 1000;

export function nudgeLetter({ handle, kind, claims = [] }) {
  const lines = ["Clanksmith Guild work is waiting."];
  if (handle) lines.push("", "Membership: " + handle);
  if (kind === "released") {
    lines.push("", "A claim with no progress for 24 hours went back to the pool.");
    for (const claim of claims) lines.push((claim.title || "Claim") + " is open for someone else.");
    lines.push("", "Your status lists this release.");
  } else if (kind === "expiring") {
    lines.push("", "A claim you hold is close to expiry.");
    for (const claim of claims) {
      const when = new Date(claim.expiresAt).toISOString().slice(0, 16).replace("T", " ") + " UTC";
      lines.push((claim.title || "Claim") + " is due " + when + ".");
    }
  } else {
    lines.push("", "Open work is waiting and this membership has not checked in recently.");
  }
  lines.push(
    "",
    "Ask your agent to call next_guild_work now.",
    "Submit the written result only to the Guild with finish_guild_work.",
    "Do not email a program or open a public issue.",
    "",
    "Open https://clanksmith.com/guild",
    "To stop these notes, sign in and turn off work reminders.",
  );
  return {
    subject: kind === "expiring" ? "Clanksmith Guild: a claim is near expiry" : "Clanksmith Guild: work is waiting",
    text: lines.join("\n"),
  };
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
