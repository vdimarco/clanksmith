// One Railway cron invocation. The Guild desk owns durability and exclusive reservations.
import { verifyMath } from "../guild-worker/review-math.mjs";
import { reviewEvidence } from "../guild-worker/review-evidence.mjs";
import { assigned } from "../guild-worker/review-triage.mjs";

const url = "https://clanksmith.com/guild/hourly-review";
const limit = 8;
const hold = note => ({ action: "hold", note });

async function decide(row, provider) {
  if (row.mathType) {
    const math = verifyMath({ sourceJobId: row.sourceJobId, workResult: row.text, proof: row.proof });
    if (!math.ok || row.mathType !== math.kind) return hold("The receipt needs independent verification.");
    row = { ...row, math };
  }
  if (row.expired) {
    if (assigned(row.text) || row.mathType) return hold("The expired draft needs an owner decision.");
    return { action: "reject", note: "The worker received the rework request and the deadline passed without a replacement draft." };
  }
  if (row.mathType === "sat" && !row.math.hasTrailingText)
    return { action: "accept", note: row.math.note };
  return reviewEvidence(row, provider);
}

export async function runReview({ mode = "verify", token, key, project, model, request = fetch, signal = AbortSignal.timeout(22 * 60000) }) {
  if (!["verify", "active"].includes(mode) || !/^ghr_[0-9a-f]{64}$/.test(token || "") ||
      !/^proj_[a-zA-Z0-9_-]{4,128}$/.test(project || "") || !key || !["gpt-6.2-sol", "gpt-6-luna"].includes(model))
    throw new Error("configuration");
  async function call(body) {
    const result = await request(url, {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
    if (!result.ok || result.redirected) throw new Error("guild");
    const data = await result.json();
    if (data?.ok !== true) throw new Error("guild");
    return data;
  }
  const start = await call({ op: "inspect" });
  for (const k of ["protected", "eligible", "held"]) if (!Number.isSafeInteger(start[k]) || start[k] < 0) throw new Error("counts");
  const counts = { mode, protected: start.protected, held: start.held, eligible: start.eligible, accept: 0, triage: 0,
    rework: 0, reject: 0, hold: 0, blocked: 0, verified: 0 };
  // Check project access before taking a reservation. This is a read, never a generation.
  if (mode === "verify" || start.eligible) {
    const catalog = await request("https://api.openai.com/v1/models", {
      headers: { Authorization: "Bearer " + key, "OpenAI-Project": project },
      redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!catalog.ok || catalog.redirected || !(await catalog.json())?.data?.some(m => m.id === model)) throw new Error("project");
  }
  if (mode === "verify") return counts;
  for (let i = 0; i < Math.min(start.eligible, limit); i++) {
    signal.throwIfAborted();
    const { row } = await call({ op: "reserve" });
    if (!row) break;
    const { id, lease } = row;
    const decision = await decide(row, { key, project, model, request, signal });
    const { action } = decision;
    const note = decision.note.trim().replace(/\s+/g, " ");
    // A response can be lost after a commit. Always use the read-only receipt.
    // Never resubmit a draft, repeat a model call or infer success from HTTP alone.
    try { await call({ op: "commit", id, lease, action, note }); } catch { /* verified below */ }
    const receipt = await call({ op: "receipt", id, lease });
    const expected = { accept: "accepted", triage: "accepted", rework: "open", reject: "rejected", hold: "submitted" };
    if (!Object.hasOwn(expected, action) || receipt.action !== action || receipt.status !== expected[action] ||
        receipt.note !== note || receipt.ledgerClear !== true) throw new Error("receipt");
    counts[action]++;
    counts.verified++;
    if (decision.blocked) { counts.blocked++; break; }
  }
  return counts;
}
