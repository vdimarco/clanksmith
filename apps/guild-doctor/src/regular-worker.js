// Separate from the one-draft setup. This loop starts only on Start worker,
// checks the current pairing and allowance, and stops with its desktop session.
import { setTimeout as sleep } from "node:timers/promises";
import { approvedOrigin, readWorkerIdentity, resolveAgent, scriptsUrl } from "./auto-worker.js";

async function statusFor({ origin, accountId, fetchImpl = fetch }, worker, signal) {
  if (!worker || !accountId || !approvedOrigin(origin)) return null;
  const response = await fetchImpl(origin + "/guild/work/doctor-status", {
    headers: { authorization: "Bearer " + worker.token }, redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(10000), signal]),
  });
  if (!response.ok) return null;
  const { accountId: verified, workLimit, agent } = await response.json();
  if (verified !== accountId || !["codex", "claude"].includes(agent) ||
      !(workLimit === "continuous" || (Number.isInteger(workLimit) && workLimit >= 0 && workLimit <= 24))) return null;
  return { agent, workLimit };
}

export async function regularWorkerStatus(options) {
  return statusFor(options, await readWorkerIdentity(options.home), new AbortController().signal);
}

export async function launchRegularWorker(options) {
  const { home, agent, origin, directories, fetchImpl = fetch, onState } = options;
  const worker = await readWorkerIdentity(home);
  const resolved = await resolveAgent(agent, { directories });
  if (!worker || !resolved || !approvedOrigin(origin)) throw new Error("Check your paired agent.");
  const controller = new AbortController();
  const { signal } = controller;
  const [{ draft }, { createTick }] = await Promise.all([
    import(scriptsUrl("guild-draft.mjs")), import(scriptsUrl("guild-runner.mjs")),
  ]);
  const report = message => { if (!signal.aborted) onState({ phase: "running", message }); };
  async function api(action, input) {
    // Allow an interrupted assignment to be released after Stop.
    const release = action === "failed";
    if (!release) signal.throwIfAborted();
    const response = await fetchImpl(origin + "/guild/work/" + action, {
      method: "POST", redirect: "error", headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + worker.token,
      },
      body: JSON.stringify(input), signal: release ? AbortSignal.timeout(5000) : AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    const data = await response.json();
    if (!response.ok && !(response.status === 400 && ["lease_closed", "lease_owned", "obsolete_attempt", "quality_gate"].includes(data?.code)))
      throw new Error("Could not check this worker.");
    return data;
  }
  const tick = createTick({
    agent, stateDir: worker.directory, workerId: worker.workerId, api,
    draft: brief => {
      signal.throwIfAborted();
      report("Writing a private draft…");
      return draft(agent, brief, { ...resolved, signal });
    },
    log: line => report(line),
  });
  async function run() {
    while (!signal.aborted) {
      const current = await statusFor(options, worker, signal);
      signal.throwIfAborted();
      if (!current || current.agent !== agent) throw new Error("Worker pairing changed.");
      if (!current.workLimit) {
        report("New jobs are paused. Choose a daily limit on the Guild desk to begin.");
        await sleep(30000, undefined, { signal });
        continue;
      }
      report("Worker running under your Guild allowance.");
      const delay = await tick();
      await sleep(delay, undefined, { signal });
    }
  }
  const done = run().catch(() => {
    if (!signal.aborted) onState({ phase: "error", message: "Worker stopped. Check your Guild connection and pairing, then start again." });
  });
  return { stop() { controller.abort(); return done; }, done };
}
