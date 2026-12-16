// Runs on main before installing the optional secret. No production conversion is created.
import { conversionEvent, sendConversion } from "../worker/guild/conversions.mjs";

const key = process.env.OPENAI_ADS_CAPI_KEY?.trim();
if (!key) throw new Error("Missing Ads API key");
for (const stage of ["verified", "agent_added"]) {
  const event = await conversionEvent({ stage, id: crypto.randomUUID(), at: Date.now(), email: "audit@example.com" });
  const status = await sendConversion(event, key, fetch, true);
  if (status < 200 || status >= 300) throw new Error("Ads validation failed for " + stage + " with HTTP " + status);
  console.log("Ads validate_only succeeded for " + stage);
}
