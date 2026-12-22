// Shared @clanksmith posting budget. post-log.jsonl is the only source of truth
// for job-scan posts and engagement posts together.

export const MAX_POSTS_24H = 5;
export const MIN_GAP_MS = 2 * 60 * 60 * 1000;
export const WINDOW_MS = 24 * 60 * 60 * 1000;

export function postTime(row) {
  const raw = row?.ts || row?.at || row?.posted_at;
  const ms = typeof raw === "number" ? raw : Date.parse(raw);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

export function postsInWindow(rows, now) {
  return (Array.isArray(rows) ? rows : [])
    .map(row => ({ row, at: postTime(row) }))
    .filter(item => Number.isFinite(item.at) && now - item.at < WINDOW_MS && item.at <= now)
    .sort((a, b) => a.at - b.at);
}

export function budgetStatus(rows, now, { postedThisRun = false } = {}) {
  const recent = postsInWindow(rows, now);
  const last = recent.length ? recent[recent.length - 1].at : null;
  const reasons = [];
  if (postedThisRun) reasons.push("run_limit");
  if (recent.length >= MAX_POSTS_24H) reasons.push("daily_limit");
  if (last != null && now - last < MIN_GAP_MS) reasons.push("gap");
  return {
    ok: reasons.length === 0,
    used: recent.length,
    remaining: Math.max(0, MAX_POSTS_24H - recent.length),
    lastAt: last,
    reasons,
  };
}

export function canPost(rows, now, opts) {
  return budgetStatus(rows, now, opts).ok;
}
