import { scout } from "../../scripts/fairgame-scout.mjs";

// Run only for a manual, authenticated collector check. No supplied URLs,
// credentials, candidate content, or upstream response details leave this probe.
export async function probeBackupScout(request = fetch) {
  const deadline = AbortSignal.timeout(20000);
  let limited = false;
  let timedOut = false;
  try {
    const { scanned } = await scout({ fallback: true, request: async (url, options) => {
      const signal = AbortSignal.any([deadline, options.signal]);
      try {
        const response = await request(url, { ...options, signal });
        if (response.status === 403 || response.status === 429) limited = true;
        return response;
      } catch (error) {
        timedOut = signal.aborted;
        throw error;
      }
    } });
    return { ok: true, scanned };
  } catch (error) {
    const reason = limited ? "limited" : timedOut || deadline.aborted ? "timeout"
      : error.message === "Incomplete GitHub search." ? "incomplete" : "unavailable";
    return { ok: false, reason };
  }
}
