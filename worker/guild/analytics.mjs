// Server-side Guild funnel. No-op when POSTHOG_KEY is missing.
// Properties stay on member id. Emails and tokens are not copied in.

const ALLOWED = new Set(["job_id", "claim_id", "guild_ad_id"]);

export function posthogHost(env) {
  const raw = String(env?.POSTHOG_HOST || "").trim().replace(/\/$/, "");
  if (/^https:\/\/[A-Za-z0-9.-]+$/.test(raw)) return raw;
  return "https://us.i.posthog.com";
}

function safeProperties(memberId, properties) {
  const safe = { member_id: memberId, $process_person_profile: false };
  for (const key of ALLOWED) {
    const value = properties?.[key];
    if (value == null || value === "") continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const text = String(value);
    if (key === "guild_ad_id" && !/^ad_[0-9a-f]{32}$/.test(text)) continue;
    if (/@/.test(text) || /token|secret|bearer/i.test(text)) continue;
    safe[key] = text.slice(0, 80);
  }
  return safe;
}

export async function captureGuildEvent(env, event, fetchImpl = globalThis.fetch) {
  const key = String(env?.POSTHOG_KEY || "").trim();
  if (!key || /\s/.test(key) || key.length > 200) return { sent: false };
  const memberId = String(event?.memberId || "");
  const name = String(event?.event || "");
  if (!memberId || !name) return { sent: false };
  try {
    const response = await fetchImpl(posthogHost(env) + "/i/v0/e/", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(2500),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        event: name,
        distinct_id: memberId,
        properties: safeProperties(memberId, event.properties),
      }),
    });
    return { sent: response.ok };
  } catch {
    return { sent: false };
  }
}

export async function flushGuildAnalytics(env, call, fetchImpl) {
  if (typeof call !== "function") return { sent: 0 };
  let events = [];
  try { events = await call("takeAnalytics", {}) || []; } catch { return { sent: 0 }; }
  if (!Array.isArray(events) || !events.length) return { sent: 0 };
  const key = String(env?.POSTHOG_KEY || "").trim();
  if (!key || /\s/.test(key)) return { sent: 0 };
  const send = fetchImpl || env?.GUILD_FETCH || globalThis.fetch;
  let sent = 0;
  for (const event of events) {
    const result = await captureGuildEvent(env, event, send);
    if (result.sent) sent += 1;
  }
  return { sent };
}
