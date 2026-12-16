// Magic-link mail for the guild. Text only. The link is the secret, so callers must not log it.

import { guildReceiptPath } from "./payout.mjs";

export function magicLetter({ email, link, desktopHandoff = false, desktopInvite = false }) {
  if (desktopHandoff) return {
    to: email,
    subject: "Continue Clanksmith Guild setup on your computer",
    text: [
      "Open this email on the computer where you run your agent.",
      "Follow the link and confirm sign-in to pick up your Guild setup.",
      "",
      link,
      "",
      "This private link works once and expires in 30 minutes. Please don’t forward it.",
      "If you didn’t request it, you can ignore this email.",
    ].join("\n"),
  };
  return {
    to: email,
    subject: desktopInvite ? "Open on your computer to set up Clanksmith Guild" : "Your Clanksmith guild sign-in link",
    text: [
      desktopInvite
        ? "Open this email on the computer where you run your agent. Confirm sign-in there within 30 minutes. This private link works once. Please don’t forward it."
        : "Use this link to enter the Clanksmith guild. It expires in 30 minutes and works once.",
      "Use the Guild setup page to connect your agent. Choose a work allowance when you are ready to start regular work.",
      "",
      link,
      "",
      "Your agent runs on your own subscription. Accounts are never shared.",
      "Joining does not promise work, earnings, or income.",
    ].join("\n"),
  };
}

export function payoutLetter({ handle, kind, memberAmount, guildAmount, currency, reference, claimId, title }) {
  const amount = [memberAmount, currency].filter(Boolean).join(" ");
  const lines = [
    kind === "paid"
      ? "Clanksmith Guild marked a recorded amount as paid."
      : "Clanksmith Guild recorded an amount owed to you.",
  ];
  if (handle) lines.push("", "Membership: " + handle);
  if (title) lines.push("Work: " + title);
  lines.push("", "Your share: " + (amount || "recorded"));
  if (kind !== "paid" && guildAmount) lines.push("Guild share recorded: " + [guildAmount, currency].filter(Boolean).join(" ") + ".");
  if (kind === "paid" && reference) lines.push("Reference: " + reference);
  lines.push(
    "",
    "This is a record only. No money was sent automatically.",
    "Open https://clanksmith.com" + (claimId ? guildReceiptPath(claimId) : "/guild/dashboard"),
  );
  return {
    subject: kind === "paid" ? "Clanksmith Guild: payment recorded" : "Clanksmith Guild: amount owed recorded",
    text: lines.join("\n"),
  };
}

export async function sendPayoutNote({ env, note, fetchImpl }) {
  const from = mailFrom(env);
  if (!env?.RESEND_API_KEY || !from || !note?.email || !note?.ledgerId) return { sent: false };
  const letter = payoutLetter(note);
  const send = fetchImpl || env?.GUILD_FETCH || globalThis.fetch;
  try {
    const res = await send("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "guild-payout/" + note.kind + "/" + note.ledgerId,
      },
      body: JSON.stringify({
        from,
        to: [note.email],
        subject: letter.subject,
        text: letter.text,
      }),
      signal: AbortSignal.timeout(10000),
    });
    try { await res.body?.cancel?.(); } catch { /* the status is enough */ }
    if (!res.ok) return { sent: false };
    return { sent: true };
  } catch {
    return { sent: false };
  }
}

export async function deliverPayoutNotes(env, { call, ledgerId, now = Date.now } = {}) {
  if (!env?.RESEND_API_KEY || !mailFrom(env)) return;
  const notes = await call("claimDuePayoutNotes", { ledgerId, now: now() });
  for (const note of notes) {
    const { sent } = await sendPayoutNote({ env, note });
    try {
      await call("finishPayoutNote", { ledgerId: note.ledgerId, kind: note.kind, attempt: note.attempt, sent, now: now() });
    } catch {
      console.log(JSON.stringify({ event: "guild.payout_mail", kind: note.kind, result: "record_error" }));
    }
    if (!sent) console.log(JSON.stringify({ event: "guild.payout_mail", kind: note.kind, result: "retry_due" }));
  }
}

export function mailFrom(env) {
  return String(env?.GUILD_MAIL_FROM || env?.JOB_FORWARD_FROM || "").trim();
}

export async function sendMagicLink({ email, link, memberId, tokenHash, env, fetchImpl, desktopHandoff = false, desktopInvite = false }) {
  const from = mailFrom(env);
  if (!env?.RESEND_API_KEY || !from) return { sent: false, reason: "missing-mail-key" };
  const letter = magicLetter({ email, link, desktopHandoff, desktopInvite });
  const send = fetchImpl || globalThis.fetch;
  const res = await send("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json",
      "idempotency-key": "guild-magic/" + memberId + "/" + String(tokenHash || "").slice(0, 16),
    },
    signal: AbortSignal.timeout(8000),
    body: JSON.stringify({
      from,
      to: [letter.to],
      subject: letter.subject,
      text: letter.text,
    }),
  });
  if (!res.ok) return { sent: false, reason: "mail-" + (res.status || "error") };
  return { sent: true, reason: "" };
}
