// Do not log arbitrary HTTP responses, identifiers, proof or customer data.
import { setTimeout as wait } from "node:timers/promises";
const proof = process.env.GUILD_CHECK_PROOF;
if (!/^[0-9a-f]{64}$/.test(proof || "")) throw Error("Missing deploy proof");
const states = new Set(["accepted","pending","empty","missing","unauthorized","throttled","network","rejected","sending"]);
let result;
for (let i = 0; i < 6; i++) {
  if (i) await wait(5000);
  try {
    const res = await fetch("https://clanksmith.com/guild/deploy-check", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "x-guild-deploy-check": proof },
    });
    if (!res.ok) continue; // Previous version may still be serving.
    const { before, after, analytics } = await res.json();
    if (states.has(before) && states.has(after) && states.has(analytics)) {
      result = { before, after, analytics };
      if (after !== "sending") break;
    }
  } catch { /* no raw network details in build logs */ }
}
if (!result) throw Error("Could not verify Guild conversion queue after deploy");
console.log("Guild verification delivery check · " + result.before + " → " + result.after);
console.log("Guild analytics recovery batch · " + result.analytics);
if (!["accepted","empty"].includes(result.after)) console.log("::warning::Check Guild conversion receipts in the owner report.");
