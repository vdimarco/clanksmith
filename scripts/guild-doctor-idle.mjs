// The opted-in systemd service can end its own idle loop. There is no listener,
// process lookup, command, model call or change to the worker's allowance.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { runWorker, standaloneTick } from "./guild-transport.mjs";

const endpoint = "https://clanksmith.com/guild/work/";
const bootId = randomUUID();
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const waiting = new Set(["waiting", "paused", "daily_limit"]);

async function idleAction(response, now) {
  if (response.status !== 200 || response.redirected ||
      response.headers.get("content-type")?.split(";")[0].trim() !== "application/json" ||
      Number(response.headers.get("content-length")) > 512) {
    await response.body?.cancel();
    return false;
  }
  const bytes = Buffer.alloc(512);
  let size = 0;
  for await (const chunk of response.body) {
    if (size + chunk.length > bytes.length) return false;
    bytes.set(chunk, size);
    size += chunk.length;
  }
  const result = JSON.parse(bytes.toString("utf8", 0, size));
  const at = now();
  if (result?.ok !== true || result.boot_id !== bootId || !Number.isSafeInteger(result.expiresAt) ||
      result.expiresAt <= at || Object.keys(result).length !== 4) return false;
  if (result.restart === true && result.expiresAt <= at + 180000) return "restart";
  if (result.wake === true && result.expiresAt <= at + 60000) return "wake";
  return false;
}

export async function runDoctorWorker(options, shutdown, { runtime = process, wait = sleep, now = Date.now } = {}) {
  const { signal } = shutdown;
  const { token, workerId, request = fetch, log } = options;
  if (runtime.env.GUILD_DOCTOR_IDLE_RESTART !== "1" || !/^[a-f0-9]{32}$/.test(runtime.env.INVOCATION_ID) ||
      typeof token !== "string" || !/^gwr_[a-f0-9]{64}$/.test(token) ||
      typeof workerId !== "string" || !uuid.test(workerId)) {
    return runWorker(standaloneTick(options), { signal, wait, log });
  }
  const body = JSON.stringify({ worker_id: workerId, boot_id: bootId });
  async function heartbeat(timeout = 5000) {
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
      const response = await request(endpoint + "doctor-idle", {
        method: "POST", redirect: "error", signal: deadline, cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body,
      });
      const action = await idleAction(response, now);
      return !deadline.aborted && action;
    } catch {
      // A failed check must not change the next poll or expose a raw error.
      return false;
    }
  }

  // Observe just the state from the transport's existing JSON read. A provider
  // backoff after a failed draft can have the same duration as a Guild hold.
  let idleReply = false, idle = false, canWake = false, lastWake = -Infinity;
  const poll = standaloneTick({ ...options, request: async (url, init) => {
    const response = await request(url, init);
    if (url !== endpoint + "next" || !response.ok) return response;
    return {
      ok: response.ok, status: response.status, headers: response.headers,
      async json() {
        const value = await response.json();
        idleReply = value?.ok === true && waiting.has(value.state);
        canWake = idleReply && options.retryRejected === true && value.state === "waiting" &&
          !value.cooldownUntil && !["draft_cooldown", "paid_draft_pause", "capacity_full", "practice_pending"].includes(value.reason);
        return value;
      },
    };
  } });
  async function tick() {
    idle = idleReply = canWake = false;
    const delay = await poll();
    idle = idleReply && Number.isSafeInteger(delay) && delay >= 120000;
    return delay;
  }
  async function idleWait(delay) {
    if (!idle) return wait(delay, undefined, { signal });
    const until = now() + delay;
    while (!signal.aborted) {
      const start = now();
      if (start >= until) return;
      // Preserve the heartbeat cadence across an early poll. Otherwise two
      // quick requests could consume the second signal before we can act.
      if (start < lastWake + 30000) {
        await wait(Math.min(until, lastWake + 30000) - start, undefined, { signal });
        continue;
      }
      const next = Math.min(start + 30000, until);
      const action = await heartbeat(Math.min(5000, until - start));
      if (signal.aborted) return;
      if (action === "restart") {
        runtime.exitCode = 75;
        shutdown.abort();
        return;
      }
      // End only the ordinary two-minute idle wait. The next transport poll
      // still enforces all assignment rules. Never shorten provider backoff.
      if (action === "wake" && canWake && delay === 120000) {
        lastWake = start;
        return;
      }
      const left = next - now();
      if (!signal.aborted && left > 0) await wait(left, undefined, { signal });
    }
  }

  if (!signal.aborted) await heartbeat(); // Announce this boot only. Never restart before polling.
  return runWorker(tick, { signal, wait: idleWait, log });
}
