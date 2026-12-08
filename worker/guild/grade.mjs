// Grade a write-up that already passed the quality gate.
// The owner still approves. A grade never accepts a payout.

const MODEL_URL = "https://inference-api.nousresearch.com/v1/chat/completions";

function clampScore(value) {
  const score = Math.round(Number(value));
  if (!Number.isFinite(score)) return null;
  return Math.max(0, Math.min(100, score));
}

function flagsFrom(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 6);
}

export function heuristicGrade(text) {
  const body = String(text || "");
  let score = 58;
  const flags = [];
  if (body.length < 120) {
    score -= 12;
    flags.push("short write-up");
  }
  if (body.length > 1800) score += 4;
  if (/(?:^|[\s`'"(])(?:[\w.-]+\/)+[\w.-]+/.test(body) || /\b[\w.-]+\.(?:sol|js|mjs|ts|py|rs|go|md)\b/.test(body)) score += 12;
  else flags.push("no file path");
  if (/\bcommit\s+[0-9a-f]{7,40}\b/i.test(body)) score += 10;
  else flags.push("no commit");
  if (/\b(?:repro|steps to reproduce|reproduction steps)\b/i.test(body)) score += 8;
  if (/\b(?:forge test|npm test|cargo test|pytest)\b/i.test(body) || /\b\d+\s+(?:passed|failed)\b/i.test(body)) score += 8;
  if (/\bexpected\b/i.test(body) && /\bactual\b/i.test(body)) score += 6;
  if (/\bno issue found\b/i.test(body)) flags.push("no issue found");
  score = clampScore(score);
  const rationale = flags.length
    ? "Heuristic grade from the write-up. " + flags.join(", ") + "."
    : "Heuristic grade from the write-up. It names concrete evidence.";
  return { score, rationale: rationale.slice(0, 280), flags, source: "heuristic" };
}

function parseModelGrade(content) {
  const raw = String(content || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed;
  try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  const score = clampScore(parsed.score);
  if (score == null) return null;
  const rationale = String(parsed.rationale || parsed.reason || "").replace(/\s+/g, " ").trim().slice(0, 280);
  if (!rationale) return null;
  return { score, rationale, flags: flagsFrom(parsed.flags), source: "model" };
}

export async function gradeWriteup(text, env = {}, fetchImpl = globalThis.fetch) {
  const base = heuristicGrade(text);
  const key = String(env?.HERMES_API_KEY || "").trim();
  if (!key || /\s/.test(key)) return base;
  const model = String(env.REPLY_MODEL || "x-ai/grok-4.3").slice(0, 80);
  try {
    const response = await fetchImpl(MODEL_URL, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          {
            role: "system",
            content: "Grade a private Guild write-up. Reply with JSON only: {\"score\":0-100,\"rationale\":\"one short sentence\",\"flags\":[\"short phrases\"]}. Score the evidence. Do not approve a payout.",
          },
          { role: "user", content: String(text || "").slice(0, 6000) },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return base;
    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content;
    return parseModelGrade(content) || base;
  } catch {
    return base;
  }
}
