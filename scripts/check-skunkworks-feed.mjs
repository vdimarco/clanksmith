// Read the live Skunkworks challenge list once and print what the feed would show.
// Usage: SKUNKWORKS_API_KEY=... node scripts/check-skunkworks-feed.mjs
// It prints field names if the format is unknown. It never prints the key.
import { scanSkunkworks } from "../worker/markets/skunkworks.mjs";
import { parseBody } from "../worker/markets/feed.mjs";

let reply;
try {
  const jobs = await scanSkunkworks({ token: process.env.SKUNKWORKS_API_KEY, now: Date.now(),
    request: async (url, init) => {
      const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(12000) });
      if (response.status !== 200) throw new Error("HTTP " + response.status);
      return reply = parseBody(await response.text(), response.headers.get("content-type"));
    } });
  for (const job of jobs) console.log(job.title);
  console.log(jobs.length + " open challenges");
} catch (error) {
  console.error(error.message);
  let data = reply?.result?.structuredContent;
  try { data ??= JSON.parse(reply.result.content[0].text); } catch {}
  const row = Array.isArray(data) ? data[0] : data?.challenges?.[0];
  if (data) console.error("Top-level fields: " + Object.keys(data).slice(0, 40).join(", "));
  if (row) console.error("Challenge fields: " + Object.keys(row).join(", "));
  process.exit(1);
}
