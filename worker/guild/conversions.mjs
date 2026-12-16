import { PIXEL_ID } from "../ads.mjs";

export const endpoint = "https://bzr.openai.com/v1/events?pid=" + PIXEL_ID;

export async function conversionEvent({ stage, id, at, email, oppref }) {
  if (!["verified", "agent_added"].includes(stage)) throw new Error("Unknown conversion stage");
  const bytes = new TextEncoder().encode(email.trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  return {
    id, timestamp_ms: at, action_source: "web", source_url: "https://clanksmith.com/guild",
    ...(oppref ? { oppref } : {}), user: { emails_sha256: [hash] },
    ...(stage === "verified"
      ? { type: "registration_completed", data: { type: "customer_action" } }
      : { type: "custom", custom_event_name: "guild_agent_added", data: { type: "custom" } }),
  };
}

export async function sendConversion(event, key, send, validateOnly) {
  const response = await send(endpoint, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ validate_only: validateOnly, events: [event] }),
  });
  await response.body?.cancel();
  return response.status;
}

export async function dispatchConversions(env, call) {
  if (env.GUILD_DEV_LINKS === "true" && !env.GUILD_FETCH) return;
  const key = env.OPENAI_ADS_CAPI_KEY?.trim();
  const batch = await call("leaseConversions", { now: Date.now(), enabled: Boolean(key) });
  if (!key || !Array.isArray(batch)) return;
  await Promise.all(batch.map(async row => {
    const { memberId, stage, id, attempt } = row;
    let status = 0;
    try {
      const event = await conversionEvent(row);
      status = await sendConversion(event, key, env.GUILD_FETCH || globalThis.fetch, false);
    } catch { /* A timed-out attempt will retry with the same ID. */ }
    await call("finishConversion", { memberId, stage, id, attempt, status, now: Date.now() });
    console.log(JSON.stringify({ event: "guild.conversion", stage, status }));
  }));
}
