export const PAYOUT_NOTICE_LEASE_MS = 2 * 60 * 1000;
// Resend keeps idempotency keys for 24 hours. Leave margin for scheduler delays.
export const PAYOUT_NOTICE_RETRY_MS = 23 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 30 * 60 * 1000;

export function payoutRetryAt(notice, now) {
  return Math.min(notice.firstAttemptAt + PAYOUT_NOTICE_RETRY_MS,
    now + RETRY_INTERVAL_MS * 2 ** Math.min(3, notice.attempts - 1));
}

export function guildReceiptPath(claimId) {
  return "/guild/dashboard#claim-" + encodeURIComponent(claimId);
}

export function queuePayoutNote(ledger, member, kind, now) {
  if (!member?.email) return;
  ledger.payoutNotices ??= {};
  ledger.payoutNotices[kind] = { email: member.email, handle: member.handle || "", dueAt: now, attempts: 0 };
}

export function publicLedger(row) {
  const { payoutNotices, ...receipt } = row;
  return {
    ...receipt,
    receiptUrl: guildReceiptPath(row.claimId),
    ...(payoutNotices && {
      notifications: Object.fromEntries(Object.entries(payoutNotices).map(([kind, notice]) => [kind,
        notice.sentAt ? "sent" : notice.needsAttentionAt ? "needs_attention" : "queued",
      ])),
    }),
  };
}
