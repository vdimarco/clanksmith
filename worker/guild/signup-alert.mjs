// Tells Vaughn when a new person asks to join and when they first verify.
// Mail uses the existing Resend sender. The chat post uses the existing wake webhook.
// Sends run after the response. A channel that fails stays due for the 30 minute cron.

import { guildAds } from "./attribution.mjs";
import { mailFrom } from "./mail.mjs";
import { postNotify } from "../x/notify.mjs";

export function signupAlertTo(env) {
  return String(env?.SIGNUP_ALERT_TO || "").trim() || "v@ug.hn";
}

export function signupAdminUrl(origin) {
  const base = String(origin || "https://clanksmith.com").replace(/\/$/, "");
  return base + "/guild/admin";
}

export function signupAlertLetter({ email, handle, stage, utm = {}, at, adminUrl, anonymous, test, counts }) {
  const label = (test ? "Test · " : "") + (guildAds.get(utm.content) || "Unknown ad");
  const lines = ["New Clanksmith Guild signup.", ""];
  if (!anonymous) lines.push("Email: " + email);
  if (counts) lines.push("Guild totals · " + counts.requested + " requested · " + counts.verified + " verified · " + counts.agents + " agents added");
  if (!anonymous && handle) lines.push("Handle: " + handle);
  if (utm.source === "chatgpt" && utm.medium === "paid" && utm.campaign === "guild_d") {
    lines.push("First-touch ad: " + (guildAds.get(utm.content) || "Unknown"));
  }
  lines.push(
    "Stage: " + stage,
    "UTM source: " + (utm.source || ""),
    "UTM medium: " + (utm.medium || ""),
    "UTM campaign: " + (utm.campaign || ""),
    "UTM content: " + (utm.content || ""),
    "Time: " + at,
    "Review: " + adminUrl,
  );
  return {
    subject: "New Clanksmith Guild signup: " + (anonymous ? label : email) + " (" + stage + ")",
    text: lines.join("\n"),
  };
}

export function signupNotice(alert) {
  const utm = alert.utm || {};
  return {
    type: "guild_signup",
    stage: alert.stage,
    ...(alert.anonymous
      ? { ad: guildAds.get(utm.content) || "Unknown", test: alert.test, counts: alert.counts }
      : { member_id: alert.memberId, email: alert.email, handle: alert.handle || "" }),
    utm: {
      source: utm.source || "",
      medium: utm.medium || "",
      campaign: utm.campaign || "",
      content: utm.content || "",
    },
    at: alert.at,
  };
}

async function sendSignupAlertEmail({ env, alert, fetchImpl }) {
  const from = mailFrom(env);
  if (!env?.RESEND_API_KEY || !from) return { sent: false };
  const letter = signupAlertLetter({
    anonymous: alert.anonymous, test: alert.test, counts: alert.counts,
    email: alert.email,
    handle: alert.handle,
    stage: alert.stage,
    utm: alert.utm,
    at: alert.at,
    adminUrl: signupAdminUrl(alert.origin),
  });
  try {
    const res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "guild-signup/" + alert.memberId + "/" + alert.stage,
      },
      body: JSON.stringify({
        from,
        to: [signupAlertTo(env)],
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

async function sendOne(env, alert, call, fetchImpl) {
  const channels = {};
  try {
    if (alert.sendEmail) {
      const result = await sendSignupAlertEmail({ env, alert, fetchImpl });
      channels.email = result.sent ? "sent" : "failed";
    }
    if (alert.sendChat) {
      const result = await postNotify(env, signupNotice(alert), { fetchImpl });
      channels.chat = result?.sent ? "sent" : "failed";
    }
  } catch {
    if (alert.sendEmail && !channels.email) channels.email = "failed";
    if (alert.sendChat && !channels.chat) channels.chat = "failed";
  }
  try {
    await call("finishSignupAlert", { memberId: alert.memberId, stage: alert.stage, channels });
  } catch {
    console.log(JSON.stringify({ event: "guild.signup_alert", result: "error", stage: alert.stage }));
  }
  console.log(JSON.stringify({
    event: "guild.signup_alert",
    stage: alert.stage,
    mail: channels.email || "",
    chat: channels.chat || "",
  }));
}

export async function deliverSignupAlerts(env, deps = {}) {
  const call = deps.call;
  if (typeof call !== "function") return;
  const fetchImpl = deps.fetchImpl || env?.GUILD_FETCH || globalThis.fetch;
  let due = [];
  try {
    due = await call("claimDueSignupAlerts", { now: Date.now() });
  } catch {
    console.log(JSON.stringify({ event: "guild.signup_alert", result: "error" }));
    return;
  }
  if (!Array.isArray(due) || !due.length) return;
  await Promise.all(due.map((alert) => sendOne(env, alert, call, fetchImpl)));
}
