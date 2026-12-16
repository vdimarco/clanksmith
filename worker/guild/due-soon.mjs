// Open claims expiring within 6 hours, for Guild tool results and the signed-in desk.
// Email reminders are opt-in and are skipped while an agent is checking in, so a worker
// that is polling never sees them. A 30 minute assignment is inside this window the whole time.
// Nothing here changes a claim, a window, or a payout.

export const DUE_SOON_MS = 6 * 60 * 60 * 1000;
const DUE_SOON_LIMIT = 8;
const SUBMIT = "Submit only to the Guild.";

function dueSoonNextStep(claim) {
  if (String(claim?.note || "").trim()) {
    return "Revise this claim and submit the written result with finish_guild_work before it expires. " + SUBMIT;
  }
  if (typeof claim?.workResult === "string" && claim.workResult.trim()) {
    return "A write-up is already saved. Submit it with finish_guild_work before this claim expires. " + SUBMIT;
  }
  if (claim?.automatic === true) {
    return "Submit the written result with finish_guild_work before this claim expires. " + SUBMIT;
  }
  return "Submit the written result with finish_guild_work, or an https link with submit_work, before this claim expires. " + SUBMIT;
}

function formatTimeLeft(ms) {
  const left = Math.max(0, Math.floor(Number(ms) || 0));
  const minutes = Math.floor(left / 60000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return minutes === 1 ? "1 minute" : minutes + " minutes";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const hourLabel = hours === 1 ? "1 hour" : hours + " hours";
  if (!rest) return hourLabel;
  const minuteLabel = rest === 1 ? "1 minute" : rest + " minutes";
  return hourLabel + " " + minuteLabel;
}

export function dueSoonClaims(claims, memberId, now) {
  const at = Number(now);
  if (!memberId || !Number.isFinite(at)) return [];
  return (claims || [])
    .filter((row) => row && row.memberId === memberId && row.status === "open" && Number(row.expiresAt) > at && Number(row.expiresAt) - at <= DUE_SOON_MS)
    .sort((a, b) => Number(a.expiresAt) - Number(b.expiresAt) || String(a.id).localeCompare(String(b.id)))
    .slice(0, DUE_SOON_LIMIT)
    .map((row) => ({
      claimId: row.id,
      title: String(row.title || row.jobId || "Claim").replace(/\s+/g, " ").trim().slice(0, 160),
      expiresAt: Number(row.expiresAt),
      timeLeft: formatTimeLeft(Number(row.expiresAt) - at),
      nextStep: dueSoonNextStep(row),
    }));
}

function dueSoonSentence(rows) {
  const first = rows[0];
  const noun = rows.length === 1 ? "1 open claim is due soon" : rows.length + " open claims are due soon";
  return "Due soon: " + noun + ". The soonest has " + first.timeLeft + " left. " + first.nextStep;
}

// Titles stay in the list. The directive uses only this module's sentences, because a listing title is untrusted.
export function attachDueSoon(result, dueSoon) {
  if (!result || typeof result !== "object" || Array.isArray(result) || !Array.isArray(dueSoon)) return result;
  if (!dueSoon.length) return result.dueSoon === dueSoon ? result : { ...result, dueSoon };
  if (typeof result.directive === "string" && result.directive.includes("Due soon:")) {
    return result.dueSoon === dueSoon ? result : { ...result, dueSoon };
  }
  const sentence = dueSoonSentence(dueSoon);
  const directive = typeof result.directive === "string" && result.directive
    ? sentence + " " + result.directive
    : sentence + " Call next_guild_work again.";
  return { ...result, dueSoon, directive };
}
