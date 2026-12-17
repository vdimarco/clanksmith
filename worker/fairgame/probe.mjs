import { scout } from "../../scripts/fairgame-scout.mjs";

// Public reads only, shared by the backup and the owner's isolated check.
export async function collectBackupScout(request, now, timeout = 20000) {
  const deadline = AbortSignal.timeout(timeout);
  let limited = false;
  let timedOut = false;
  let retryAt = 0;
  try {
    const snapshot = await scout({ now, fallback: true, request: async (url, options) => {
      const signal = AbortSignal.any([deadline, options.signal]);
      try {
        const response = await request(url, { ...options, signal });
        if (response.status === 403 || response.status === 429) {
          limited = true;
          const delay = Number(response.headers.get("retry-after"));
          const reset = Number(response.headers.get("x-ratelimit-reset"));
          if (Number.isSafeInteger(delay) && delay > 0) retryAt = now + delay * 1000;
          if (Number.isSafeInteger(reset)) retryAt = Math.max(retryAt, reset * 1000);
        } else if (response.status >= 300 && response.status < 500 && ![404, 408, 410].includes(response.status)) {
          // Redirects and non-transient client errors should not cause rapid retries.
          retryAt = now + 3600000;
        }
        return response;
      } catch (error) {
        timedOut = signal.aborted;
        throw error;
      }
    } });
    return { ok: true, snapshot };
  } catch (error) {
    const reason = limited ? "limited" : timedOut || deadline.aborted ? "timeout"
      : error.message === "Incomplete GitHub search." ? "incomplete" : "unavailable";
    return { ok: false, reason, retryAt: Math.min(retryAt, now + 3600000) };
  }
}

// Never expose the issues or upstream response to the collector.
export async function probeBackupScout(request = fetch) {
  const read = await collectBackupScout(request, Date.now());
  return read.ok ? { ok: true, scanned: read.snapshot.scanned } : { ok: false, reason: read.reason };
}
