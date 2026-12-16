// Runs on main before installing the optional secret. No production conversion is created.
import { conversionEvent, sendConversion } from "../worker/guild/conversions.mjs";

const key = process.env.OPENAI_ADS_CAPI_KEY?.trim();
if (!key) throw new Error("Missing Ads API key");
for (const stage of ["lead", "verified", "agent_added"]) {
  const id = crypto.randomUUID();
  const event = await conversionEvent({
    stage, id, at: Date.now(), email: "audit@example.com", memberId: "audit-member", matching: true, attempt: 1,
  }, { eventId: id, ip: "203.0.113.1", ua: "Mozilla/5.0" });
  const status = await sendConversion(event, key, fetch, true);
  if (status < 200 || status >= 300) throw new Error("Ads validation failed for " + stage + " with HTTP " + status);
  console.log("Ads validate_only succeeded for " + stage);
}
