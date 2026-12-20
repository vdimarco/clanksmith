// Separate from practice. Manual starts and explicitly authorized resumes
// both recheck the current pairing and allowance before each queue request.
import { setTimeout as sleep } from "node:timers/promises";
import { approvedOrigin, readWorkerIdentity, resolveAgent, scriptsUrl } from "./auto-worker.js";

const MIN_BACKOFF = 5000;
const MAX_BACKOFF = 300000;
class Interrupted extends Error {
  constructor(after = 0) {
    super("Guild temporarily unavailable.");
    this.after = after;
  }
}
class PairingChanged extends Error {}
class UsageLimited extends Error {}
const LIMIT_RETRY = 300000;
const LIMIT_WAIT = 3600000;

function retryAfter(value) {
  if (!value) return 0;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Math.min(MAX_BACKOFF, Math.max(0, ms || 0));
}

// Classify only transport failures here. A malformed assignment, rejected
// credential, local agent error or disk failure must not enter this retry loop.
async function request(fetchImpl, url, init) {
  try {
    const response = await fetchImpl(url, init);
    const { ok, status } = response;
    if (!ok && status !== 400) {
      await response.body?.cancel().catch(() => {});
      if (status === 408 || status === 429 || status >= 500)
        throw new Interrupted(retryAfter(response.headers.get("retry-after")));
      return { ok, status };
    }
    return { ok, status, data: await response.json() };
  } catch (error) {
    if (error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError")
      throw new Interrupted();
    throw error;
  }
}

async function statusFor({ origin, accountId, fetchImpl = fetch }, worker, signal) {
  if (!worker || !accountId || !approvedOrigin(origin)) return null;
  const { ok, data } = await request(fetchImpl, origin + "/guild/work/doctor-status", {
    headers: { authorization: "Bearer " + worker.token }, redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(10000), signal]),
  });
  if (!ok || !data) return null;
  const { accountId: verified, workLimit, agent } = data;
  if (verified !== accountId || !["codex", "claude"].includes(agent) ||
      !(workLimit === "continuous" || (Number.isInteger(workLimit) && workLimit >= 0 && workLimit <= 24))) return null;
  return { agent, workLimit };
}

export async function regularWorkerStatus(options) {
  return statusFor(options, await readWorkerIdentity(options.home), new AbortController().signal);
}

const waitingMessages = new Map([
  ["busy", "Another worker has the current assignment."],
  ["daily_limit", "Daily limit reached. New starts reset at midnight UTC."],
  ["capacity_full", "All slots are in use. Waiting for one to open."],
  ["practice_pending", "Finish the practice draft before starting more work."],
  ["catalog_unavailable", "The job list is temporarily unavailable. Checking again soon."],
  ["worker_incompatible", "The current assignment requires a different worker."],
  ["research_daily_cap", "Research limit reached. New starts reset at midnight UTC."],
  ["draft_cooldown", "The Guild has put new drafts on hold. Checking again after the cooldown."],
]);
const paused = "New jobs are paused. Choose a daily limit on the Guild desk to begin.";

export async function launchRegularWorker(options) {
  const { home, agent, origin, directories, fetchImpl = fetch, onState, sleepImpl = sleep } = options;
  const worker = await readWorkerIdentity(home);
  const resolved = await resolveAgent(agent, { directories });
  if (!worker || !resolved || !approvedOrigin(origin)) throw new Error("Check your paired agent.");
  const controller = new AbortController();
  const { signal } = controller;
  const [{ draft }, { createTick }] = await Promise.all([
    import(scriptsUrl("guild-draft.mjs")), import(scriptsUrl("guild-runner.mjs")),
  ]);
  let workLimit = options.workLimit;
  let lastPollAt = 0;
  let submitted = 0;
  let lastSubmission;
  let cooldownUntil = 0;
  let limited = false;
  const limitMessage = (agent === "codex" ? "Codex" : "Claude Code") + " has reached its usage limit. Doctor will try again automatically.";
  function checkAccount() {
    signal.throwIfAborted();
    // The CLI can replace the saved login between desktop health checks.
    if (options.isCurrent && !options.isCurrent()) throw new PairingChanged();
  }
  function report(activity, message, retryAt = 0) {
    if (!signal.aborted) onState({ phase: "running", message, activity, workLimit, lastPollAt, submitted, retryAt });
  }
  // Only publish our own text and counters. Neither the brief, server messages,
  // claim identifiers nor model output belong in desktop events or tray logs.
  function observe(action, input, data) {
    if (action === "next") {
      if (!["assigned", "waiting", "busy", "paused", "daily_limit"].includes(data.state))
        throw new Error("Unknown worker state.");
      lastPollAt = Date.now();
      cooldownUntil = data.reason === "draft_cooldown" && Number.isSafeInteger(data.cooldownUntil) ? data.cooldownUntil : 0;
      if (data.state === "assigned") {
        if (!(data.job?.research && data.job.experiment) && !(
          typeof data.job?.workBrief === "string" && data.job.workBrief.trim()
        )) throw new Error("Invalid work brief.");
        if (data.job.research && data.job.experiment) report("benchmark", "Running a 3-SAT benchmark…");
        else report("drafting", "Preparing a private draft…");
      } else if (data.state === "paused") {
        workLimit = 0;
        report("paused", paused);
      } else {
        const reason = data.state === "waiting" ? data.reason : data.state;
        report("waiting", waitingMessages.get(reason) || "Waiting for a compatible assignment.", cooldownUntil);
      }
    } else if (data.code === "quality_gate") {
      if (input.author === "sat-trial") report("benchmark", "Checking the 3-SAT result…");
      else report("drafting", "Checking draft quality…");
    } else if (!data.ok || data.obsolete) {
      report("waiting", "The assignment is no longer available. Checking for new work.");
    } else if (action === "failed" || data.released) {
      report("released", "Assignment ended without a submission.");
    } else {
      // Older leases used the claim ID as their attempt ID. Never count a
      // generic success or an acknowledgement of another delivery.
      const receipt = data.receipt;
      if (action !== "finish" || !receipt || receipt.claimId !== input.claim_id ||
          (receipt.attemptId ?? receipt.claimId) !== input.attempt_id ||
          (receipt.status !== undefined && !["submitted", "accepted", "pending_verification", "verified"].includes(receipt.status)))
        throw new Error("Mismatched delivery receipt.");
      const benchmark = input.author === "sat-trial";
      const pending = receipt.status === "pending_verification" || data.pendingVerification === true || data.status === "pending_verification";
      const verified = receipt.status === "verified";
      if (data.replayed || input.attempt_id === lastSubmission) {
        const kind = benchmark ? "3-SAT result" : pending || verified ? "receipt" : "draft";
        return report("waiting", "The Guild already received this " + kind + ".");
      }
      lastSubmission = input.attempt_id;
      submitted++;
      if (pending) report("pendingVerification", "Receipt awaiting verification.");
      else if (benchmark) report("benchmarkSubmitted", "3-SAT result submitted.");
      else if (verified) report("receiptVerified", "Receipt verified.");
      else report("submitted", "Private draft submitted for review.");
    }
  }
  async function api(action, input) {
    // Allow an interrupted assignment to be released after Stop.
    const release = action === "failed";
    if (!release) checkAccount();
    const { ok, status, data } = await request(fetchImpl, origin + "/guild/work/" + action, {
      method: "POST", redirect: "error", headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + worker.token,
      },
      body: JSON.stringify(input), signal: release ? AbortSignal.timeout(5000) : AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!release) checkAccount();
    if (status === 401 || status === 403) throw new PairingChanged();
    const known = action !== "next" && status === 400 &&
      ["lease_closed", "lease_owned", "obsolete_attempt", "quality_gate"].includes(data?.code);
    if (!known && (!ok || data?.ok !== true)) throw new Error("Could not check this worker.");
    observe(action, input, data);
    return data;
  }
  const tick = createTick({
    agent, stateDir: worker.directory, workerId: worker.workerId, api,
    draft: async brief => {
      signal.throwIfAborted();
      limited = false;
      report("drafting", "Writing a private draft…");
      try { return await draft(agent, brief, { ...resolved, signal }); }
      catch (error) {
        if (!error.limited) throw error;
        limited = true;
        throw new UsageLimited("Agent usage limit reached.");
      }
    },
    log: () => {},
  });
  async function run() {
    let backoff = MIN_BACKOFF;
    while (!signal.aborted) {
      let delay;
      try {
        checkAccount();
        const current = await statusFor(options, worker, signal);
        checkAccount();
        if (!current || current.agent !== agent) throw new PairingChanged();
        workLimit = current.workLimit;
        if (!workLimit) {
          report("paused", paused);
          delay = 30000;
        } else {
          report("polling", "Checking for work…");
          delay = await tick();
          if (cooldownUntil > Date.now()) delay = Math.min(86400000, Math.max(delay, cooldownUntil - Date.now()));
          // The second attempt failed too and the assignment was released.
          if (limited) {
            limited = false;
            delay = Math.max(delay, LIMIT_WAIT);
            report("limited", limitMessage, Date.now() + delay);
          }
        }
        backoff = MIN_BACKOFF;
      } catch (error) {
        if (!signal.aborted && error instanceof UsageLimited) {
          // Keep the assignment for one more attempt before releasing it.
          limited = false;
          delay = LIMIT_RETRY;
          report("limited", limitMessage, Date.now() + delay);
        } else {
          if (signal.aborted || !(error instanceof Interrupted)) throw error;
          delay = Math.max(backoff, error.after);
          backoff = Math.min(MAX_BACKOFF, delay * 2);
          report("retrying", "The Guild is temporarily unreachable. Retrying automatically.", Date.now() + delay);
        }
      }
      await sleepImpl(delay, undefined, { signal });
    }
  }
  const done = run().catch(error => {
    if (signal.aborted) return;
    const pairingInvalid = error instanceof PairingChanged;
    onState({ phase: "error", pairingInvalid, message: pairingInvalid
      ? "Worker stopped. Check the pairing for this Guild account."
      : "Worker stopped. Check your agent and Guild connection before restarting." });
  });
  return { stop() { controller.abort(); return done; }, done };
}
