import { randomUUID } from "node:crypto";

const TTL = 10 * 60 * 1000;
const expired = "This request expired. Start setup again in Guild Doctor.";
const failure = "Could not start the practice run. Check your agent and try again.";

// Only this process holds the pending connection. The renderer sees an
// abbreviated pairing ID and a progress message, never the worker credential.
export function createSetup({ home, worker, regularWorkerStatus, launchRegularWorker, account, connectPage, openGuild, publish, refresh, shouldResume, now = Date.now }) {
  let agents = [];
  let active;
  let paired;
  let lookup;
  let previous;
  let resumePending = Boolean(shouldResume);
  let pairingStatus = "none";
  let progress = {};
  let state = { phase: "detecting" };

  function snapshot() {
    return {
      ...state, ...progress, agents, pairingStatus, busy: Boolean(active), regular: Boolean(active?.regular),
      agent: active?.agent, paired: paired?.agent, workLimit: paired?.workLimit,
    };
  }

  function update(phase, message = "", pairingId = "") {
    state = { phase, message, pairingId };
    publish(snapshot());
  }

  async function detect() {
    try {
      agents = (await worker.detectAgents()).filter(a => a === "codex" || a === "claude");
    } catch {
      agents = [];
    }
    update("idle");
    await checkAccount();
  }

  function finish(request, phase, message) {
    if (request !== active) return;
    clearTimeout(request.timer);
    active = undefined;
    if (request.regular) {
      delete progress.activity;
      delete progress.retryAt;
    }
    update(phase, message);
  }

  function pendingSetup(origin) {
    const request = active;
    if (!request?.pending || (origin && origin !== request.origin)) return;
    if (now() >= request.until) return finish(request, "error", expired);
    return request.pending;
  }

  async function begin(agent) {
    if (active || !agents.includes(agent)) return;
    resumePending = false;
    lookup = undefined;
    pairingStatus = paired ? "ready" : "none";
    const request = active = { agent, origin: account().origin };
    update("preparing", "Preparing your private practice run…");
    let connection;
    try {
      ({ connection } = await worker.prepareWorker(home));
    } catch {
      return finish(request, "error", "Could not save your private worker. Check your Guild Doctor folder permissions.");
    }
    if (active !== request) return;
    const id = randomUUID();
    request.pending = { id, agent, connection };
    request.until = now() + TTL;
    request.timer = setTimeout(() => finish(request, "error", expired), TTL);
    request.timer.unref();
    update("pending", "Sign in and approve this practice run in your browser. Check that the pairing ID matches. Keep this app open.", connection.slice(-8));
    try {
      await openGuild(connectPage(request.origin) + "?setup=" + id);
    } catch {
      if (request.pending) finish(request, "error", "Could not open your browser. Check your default browser and retry.");
    }
  }

  function cancel(message = active?.regular ? "Worker stopped." : "Setup canceled.") {
    resumePending = false;
    const request = active;
    if (!request) return;
    if (request.canceling) return request.run?.done || request.launch?.then(run => run.done, () => {});
    if (!request.run && !request.regular) return finish(request, "idle", message);
    // Keep the lock until the previous child has actually finished.
    request.canceling = message;
    update("stopping", "Stopping the worker…");
    if (request.regular) {
      if (request.run) return stopWorker(request);
      return request.launch.then(run => run.done, () => {});
    }
    request.run.stop();
    return request.run.done;
  }

  async function stopWorker(request) {
    try {
      await request.run.stop();
      finish(request, "idle", request.canceling);
    } catch {
      request.canceling = undefined;
      update("error", "Could not confirm the worker stopped. Try stopping it again.");
    }
  }

  function matches(a, b) {
    return a?.accountId === b.accountId && a?.origin === b.origin;
  }

  async function checkAccount(reconnected = false) {
    const current = account();
    if (reconnected || !matches(previous, current)) {
      if (reconnected || previous?.accountId) resumePending = false;
      previous = current;
      lookup = paired = undefined;
      pairingStatus = "none";
      progress = {};
      if (active?.accountId && (reconnected || !matches(active, current))) {
        await cancel("Worker stopped because your Guild sign-in changed.");
        if (previous !== current) return;
      } else if (!active && agents.length) update("idle");
    }
    if (active || !current.accountId || !agents.length || !regularWorkerStatus) return;
    if (current.interrupted) {
      lookup = undefined;
      pairingStatus = "unavailable";
      publish(snapshot());
      return;
    }
    const request = lookup = {};
    if (!paired) {
      pairingStatus = "checking";
      publish(snapshot());
    }
    let saved;
    try {
      saved = await regularWorkerStatus({ home, ...current });
    } catch {
      if (lookup === request) {
        pairingStatus = "unavailable";
        publish(snapshot());
      }
      return;
    }
    const latest = account();
    if (lookup !== request || active || !matches(current, latest) || latest.interrupted) return;
    paired = agents.includes(saved?.agent) ? { ...current, agent: saved.agent, workLimit: saved.workLimit } : undefined;
    pairingStatus = paired ? "ready" : "none";
    // Only the first verified pairing at launch can resume. A later poll,
    // practice completion or explicit Stop must never turn a worker back on.
    if (resumePending) {
      resumePending = false;
      if (paired && shouldResume({ accountId: paired.accountId, origin: paired.origin, agent: paired.agent }) === true)
        return startWorker();
    }
    publish(snapshot());
  }

  async function startWorker() {
    const current = account();
    if (active || !paired || !matches(paired, current) || current.interrupted) return;
    resumePending = false;
    lookup = undefined;
    const request = active = { ...paired, regular: true };
    progress = { startedAt: now(), submitted: 0, lastPollAt: 0, retryAt: 0 };
    update("starting", "Starting your worker…");
    function onState({ phase, message, activity, submitted, lastPollAt, retryAt, workLimit, pairingInvalid }) {
      if (active !== request || request.canceling) return;
      if (phase === "running") {
        if (workLimit !== undefined) paired.workLimit = workLimit;
        progress = { startedAt: progress.startedAt, activity, submitted, lastPollAt, retryAt };
        update(phase, message);
      } else {
        if (pairingInvalid) {
          paired = undefined;
          pairingStatus = "none";
        }
        finish(request, phase, message);
      }
    }
    try {
      request.launch = launchRegularWorker({
        home, ...paired, onState,
        isCurrent: () => active === request && !request.canceling && matches(request, account()),
      });
      request.run = await request.launch;
      if (request.canceling) await stopWorker(request);
    } catch {
      if (request.canceling) finish(request, "idle", request.canceling);
      else finish(request, "error", "Could not start your worker. Check your Guild connection and try again.");
    }
  }

  async function startSetup({ id, accountId, origin }) {
    const pending = pendingSetup();
    if (!pending || id !== pending.id) return { ok: false, error: expired };
    const request = active;
    const current = account();
    if (!accountId || current.interrupted || current.accountId !== accountId || origin !== request.origin || origin !== current.origin) {
      return { ok: false, error: "Connect this Guild account in Guild Doctor before starting practice." };
    }
    // Consume approval before invoking the worker, even if launch fails.
    clearTimeout(request.timer);
    request.pending = undefined;
    request.accountId = accountId;
    paired = undefined;
    pairingStatus = "none";
    progress = {};
    update("starting", "Starting one private practice run…");
    function onState({ phase, message }) {
      if (active === request && !request.canceling) update(phase, message);
    }
    try {
      request.run = worker.launchWorker({ home, agent: pending.agent, origin, setupId: id, accountId, onState });
    } catch {
      finish(request, "error", failure);
      return { ok: false, error: failure };
    }
    request.run.done.catch(() => onState({ phase: "error", message: failure })).then(() => {
      if (!request.canceling && state.phase === "submitted" && matches(request, account())) {
        paired = { accountId, origin, agent: pending.agent };
        pairingStatus = "ready";
      }
      if (request.canceling) finish(request, "idle", request.canceling);
      else if (["submitted", "error"].includes(state.phase)) finish(request, state.phase, state.message);
      else finish(request, "error", failure);
      refresh();
    });
    return state.phase === "error" ? { ok: false, error: state.message } : { ok: true };
  }

  return { detect, snapshot, begin, startWorker, pendingSetup, startSetup, cancel, checkAccount };
}
