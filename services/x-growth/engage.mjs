// Engagement window, arm scores, and post-text checks from PLAYBOOK.md.

export const ENGAGE_TZ = "America/Toronto";
export const ENGAGE_ARMS = ["contrarian_question", "build_in_public", "bounty_roundup"];
export const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)];

export function torontoHour(now) {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: ENGAGE_TZ, hour: "numeric", hourCycle: "h23",
  }).format(new Date(now));
  return Number(hour);
}

export function inEngageWindow(now) {
  const hour = torontoHour(now);
  return hour >= 8 && hour < 22;
}

export function engageDue(state, now) {
  if (!inEngageWindow(now)) return { due: false, reason: "outside_window" };
  const last = Date.parse(state?.last_run_at || "");
  if (Number.isFinite(last) && now - last < 2 * 60 * 60 * 1000) return { due: false, reason: "cadence" };
  return { due: true, reason: "due" };
}

export function postProblems(text) {
  const value = String(text || "");
  if (!value.trim()) return "empty";
  if (value.length > 280) return "length";
  if (DASHES.some(dash => value.includes(dash))) return "dash";
  const tags = value.match(/#[A-Za-z0-9_]+/g) || [];
  if (tags.length > 1) return "hashtags";
  return "";
}

export function inventedAmount(text, facts) {
  const allowed = new Set(String(facts || "").match(/\$\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:USDC|ETH|NEAR|USD)\b/gi) || []);
  const found = String(text || "").match(/\$\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s*(?:USDC|ETH|NEAR|USD)\b/gi) || [];
  return found.some(item => ![...allowed].some(ok => ok.replace(/\s+/g, "") === item.replace(/\s+/g, "")));
}

export function pickArm(state) {
  const arms = state?.arms || {};
  let best = ENGAGE_ARMS[0];
  let bestScore = -1;
  for (const arm of ENGAGE_ARMS) {
    const row = arms[arm] || { n: 0, impressions: 0 };
    const score = row.n ? row.impressions / row.n : 0;
    const ranked = row.n === 0 ? 1000 - ENGAGE_ARMS.indexOf(arm) : score;
    if (ranked > bestScore) {
      bestScore = ranked;
      best = arm;
    }
  }
  return best;
}

export function updateArmScores(state, metricsById) {
  const next = { ...(state || {}), arms: { ...(state?.arms || {}) }, posts: { ...(state?.posts || {}) } };
  for (const [id, metrics] of Object.entries(metricsById || {})) {
    const prev = next.posts[id] || {};
    const arm = prev.arm;
    next.posts[id] = { ...prev, metrics, updated_at: new Date().toISOString() };
    if (!arm) continue;
    const row = next.arms[arm] || { n: 0, impressions: 0, replies: 0 };
    if (!prev.counted) {
      row.n += 1;
      row.impressions += Number(metrics.impression_count || 0);
      row.replies += Number(metrics.reply_count || 0);
      next.posts[id].counted = true;
    } else {
      row.impressions += Number(metrics.impression_count || 0) - Number(prev.metrics?.impression_count || 0);
      row.replies += Number(metrics.reply_count || 0) - Number(prev.metrics?.reply_count || 0);
    }
    next.arms[arm] = row;
  }
  return next;
}

export function fallbackEngageText(arm, facts) {
  const fact = String(facts || "Clanksmith lists paid agent work at clanksmith.com.").replace(/\s+/g, " ").trim();
  const drafts = {
    contrarian_question: fact + " Which part of that is actually scarce?",
    build_in_public: fact + " What should we measure next?",
    bounty_roundup: fact + " Which of those would you attempt first?",
  };
  let text = drafts[arm] || drafts.contrarian_question;
  if (text.length > 280) text = text.slice(0, 277) + "...";
  return text.replaceAll(DASHES[0], ",").replaceAll(DASHES[1], ",");
}

export const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["text"],
  properties: { text: { type: "string" } },
};

export const DRAFT_INSTRUCTIONS = [
  "Write one @clanksmith post under 280 characters.",
  "Use only the supplied facts. Never invent amounts, quotes, stats, or outcomes.",
  "No em dash or en dash. At most one hashtag. No financial advice, politics, tragedies, or dunking.",
  "Include one specific checkable fact and a real question or take.",
  "Return JSON with a text field only.",
].join("\n");
