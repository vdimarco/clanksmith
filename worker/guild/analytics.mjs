// Server-side Guild funnel. Use the configured Guild project, never guess a region.
import { postHogConfig } from "../ads.mjs";
// Properties stay on member id. Emails and tokens are not copied in.

const ALLOWED = new Set(["job_id", "claim_id", "guild_ad_id", "guild_landing", "guild_visit_id"]);

export function posthogHost(env) {
  const raw = String(env?.POSTHOG_HOST || "").trim().replace(/\/$/, "");
  if (/^https:\/\/[A-Za-z0-9.-]+$/.test(raw)) return raw;
  return "https://us.i.posthog.com";
}

export function analyticsConfig(env) {
  const key = String(env?.POSTHOG_KEY || "").trim();
  if (key) return /\s/.test(key) ? null : { token: key, host: posthogHost(env) };
  if (env?.GUILD_FUNNEL_PROJECT !== "true" || env.GUILD_DEV_LINKS === "true" || env.POSTHOG_HOST) return null;
  return postHogConfig(env);
}

function safeProperties(memberId, properties) {
  const safe = { member_id: memberId, $process_person_profile: false };
  for (const key of ALLOWED) {
    const value = properties?.[key];
    if (value == null || value === "") continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    const text = String(value);
    if (key === "guild_visit_id" && !/^gv1_[0-9a-f]{32}$/.test(text)) continue;
    if (key === "guild_landing" && !["A", "B"].includes(value)) continue;
    if (key === "guild_ad_id" && !/^ad_[0-9a-f]{32}$/.test(text)) continue;
    if (/@/.test(text) || /token|secret|bearer/i.test(text)) continue;
    safe[key] = text.slice(0, 80);
  }
  return safe;
}

export async function captureGuildEvent(env, event, fetchImpl = globalThis.fetch) {
  const config = analyticsConfig(env);
  if (!config || config.token.length > 200) return { sent: false };
  const memberId = String(event?.memberId || "");
  const name = String(event?.event || "");
  if (!memberId || !name) return { sent: false };
  try {
    const properties = safeProperties(memberId, event.properties);
    const response = await fetchImpl(config.host + "/i/v0/e/", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(2500),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: config.token,
        uuid: event.id,
        timestamp: event.at ? new Date(event.at).toISOString() : undefined,
        event: name,
        distinct_id: properties.guild_visit_id || memberId,
        properties,
      }),
    });
    await response.body?.cancel().catch(() => {});
    return { sent: response.ok, status: response.status };
  } catch {
    return { sent: false };
  }
}

export async function flushGuildAnalytics(env, call, fetchImpl, recoverNetwork = false) {
  if (typeof call !== "function" || !analyticsConfig(env)) return { sent: 0 };
  const events = await call("leaseAnalytics", { now: Date.now(), recoverNetwork });
  if (!events?.length) return { sent: 0 };
  const results = await Promise.all(events.map(async row => {
    const result = await captureGuildEvent(env, row, fetchImpl || env.GUILD_FETCH || globalThis.fetch);
    return { memberId: row.memberId, id: row.id, attempt: row.attempt,
      status: result.status || (result.sent ? 200 : 0) };
  }));
  const sent = await call("finishAnalytics", { results, now: Date.now() });
  if (sent !== results.length) console.log(JSON.stringify({ event: "guild.analytics", sent, attempted: results.length }));
  return recoverNetwork ? { sent, attempted: results.length } : { sent };
}
