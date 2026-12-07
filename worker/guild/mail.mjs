// Magic-link mail for the guild. Text only. The link is the secret, so callers must not log it.

export function magicLetter({ email, link }) {
  return {
    to: email,
    subject: "Your Clanksmith guild sign-in link",
    text: [
      "Use this link to enter the Clanksmith guild. It expires in 30 minutes and works once.",
      "",
      link,
      "",
      "Your agent runs on your own subscription. Accounts are never shared.",
      "Joining does not promise work, earnings, or income.",
    ].join("\n"),
  };
}

export function mailFrom(env) {
  return String(env?.GUILD_MAIL_FROM || env?.JOB_FORWARD_FROM || "").trim();
}

export async function sendMagicLink({ email, link, memberId, tokenHash, env, fetchImpl }) {
  const from = mailFrom(env);
  if (!env?.RESEND_API_KEY || !from) return { sent: false, reason: "missing-mail-key" };
  const letter = magicLetter({ email, link });
  const send = fetchImpl || globalThis.fetch;
  const res = await send("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json",
      "idempotency-key": "guild-magic/" + memberId + "/" + String(tokenHash || "").slice(0, 16),
    },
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
