import { PIXEL_ID } from "../ads.mjs";

export const endpoint = "https://bzr.openai.com/v1/events?pid=" + PIXEL_ID;

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

export async function conversionEvent({ stage, id, at, email, oppref, memberId, matching, attempt }, client) {
  if (!["lead", "verified", "agent_added"].includes(stage)) throw new Error("Unknown conversion stage");
  const user = {};
  if (stage !== "lead") user.emails_sha256 = [await digest(email.trim().toLowerCase())];
  if (matching && memberId) {
    user.external_ids_sha256 = [await digest(memberId.trim())];
    if (stage !== "agent_added" && client?.eventId === id && attempt === 1) {
      user.ip_address = client.ip;
      user.user_agent = client.ua;
    }
  }
  return {
    id, timestamp_ms: at, action_source: "web", source_url: "https://clanksmith.com/guild",
    ...(oppref ? { oppref } : {}), user,
    ...(stage === "agent_added"
      ? { type: "custom", custom_event_name: "guild_agent_added", data: { type: "custom" } }
      : { type: stage === "lead" ? "lead_created" : "registration_completed", data: { type: "customer_action" } }),
  };
}

export async function sendConversion(event, key, send, validateOnly) {
  const response = await send(endpoint, {
    // workerd rejects redirect:"error" at request construction under our compatibility flags.
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(8000),
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ validate_only: validateOnly, events: [event] }),
  });
  // Stream disposal must never discard a valid HTTP receipt.
  try { await response.body?.cancel(); } catch {}
  return response.status;
}

export async function dispatchConversions(env, call, client, verifyBacklog = false) {
  if (env.GUILD_DEV_LINKS === "true" && !env.GUILD_FETCH) return;
  const key = env.OPENAI_ADS_CAPI_KEY?.trim();
  const batch = await call("leaseConversions", { now: Date.now(), enabled: Boolean(key), verifyBacklog });
  if (!key || !Array.isArray(batch)) return;
  await Promise.all(batch.map(async row => {
    const { memberId, stage, id, attempt } = row;
    let status = 0;
    try {
      const event = await conversionEvent(row, client);
      status = await sendConversion(event, key, env.GUILD_FETCH || globalThis.fetch, false);
    } catch { /* A timed-out attempt will retry with the same ID. */ }
    await call("finishConversion", { memberId, stage, id, attempt, status, now: Date.now() });
    console.log(JSON.stringify({ event: "guild.conversion", stage, status }));
  }));
}
