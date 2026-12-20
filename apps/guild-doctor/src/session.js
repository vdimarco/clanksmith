// Keep credential changes and reports together. Neither a stale check nor a
// failed sign-in may replace the currently verified account.
export function verified(report) {
  return ["sign-in", "mcp"].every(id => report?.checks.some(row => row.id === id && row.status === "ok"));
}

function same(a, b) {
  return a?.token === b?.token && a?.origin === b?.origin;
}

const pause = ms => new Promise(done => setTimeout(done, ms));

export function createSession({ home, doctor, publish, message, wait = pause }) {
  let current;
  let pending;
  let attempt = 0;
  const candidates = new WeakMap();
  const credential = () => doctor.loadCredential(home) || { token: "", origin: doctor.DEFAULT_ORIGIN };

  function signedIn() {
    return verified(current?.report) && same(current.saved, credential());
  }

  function status() {
    return { checkedAt: current?.checkedAt || 0, accountId: signedIn() ? current.report.accountId : undefined };
  }

  // A brief outage must not tear down a running worker. The cached ID is
  // only for matching its verified pairing. Sign-in, setup and writes still
  // require a live check, and the worker revalidates before each assignment.
  function workerAccountId() {
    return same(current?.saved, credential()) ? current?.workerAccountId : undefined;
  }

  function commit(saved, report) {
    const old = current;
    const previousId = old?.workerAccountId;
    const interrupted = report.connectionInterrupted && same(old?.saved, saved) &&
      (!report.accountId || report.accountId === previousId);
    const accountId = verified(report) ? report.accountId : interrupted ? previousId : undefined;
    current = { saved, report, checkedAt: Date.now(), workerAccountId: accountId };
    pending = null;
    const changed = old && (!same(old.saved, saved) || (previousId && previousId !== accountId));
    publish(report, changed ? undefined : old?.report, Boolean(changed));
    return report;
  }

  function check() {
    const saved = credential();
    if (pending && same(saved, pending.saved)) return pending.promise;
    const request = { saved };
    pending = request;
    request.promise = doctor.runChecks({ home, ...saved, desktop: true }).then(report => {
      if (pending !== request) return pending?.promise || current?.report;
      if (!same(saved, credential())) return check();
      return commit(saved, report);
    }).finally(() => {
      if (pending === request) pending = null;
    });
    return request.promise;
  }

  async function verify(saved, expectedAccountId) {
    const id = ++attempt;
    message("Verifying your Guild account…");
    let report;
    try {
      report = await doctor.runChecks({ home, ...saved, desktop: true });
    } catch {
      if (id === attempt) message("Could not check your account. Check the connection and try again.");
      return false;
    }
    if (id !== attempt) return false;
    if (!verified(report)) {
      const failure = report.checks.find(row => ["sign-in", "mcp"].includes(row.id) && row.status !== "ok");
      message((failure?.detail || "The Guild could not verify this sign-in.") + " Saved sign-in unchanged.");
      return false;
    }
    if (expectedAccountId && report.accountId !== expectedAccountId) {
      message("This sign-in belongs to a different Guild account. Check the account in your browser.");
      return false;
    }
    candidates.set(saved, report);
    return true;
  }

  function onSaved(saved) {
    const report = candidates.get(saved);
    if (!report) return;
    candidates.delete(saved);
    commit(saved, report);
    message("Connected. You can continue setup in your browser.");
  }

  async function connect(token, origin = doctor.DEFAULT_ORIGIN) {
    if (typeof token !== "string" || !doctor.tokenOk(token.trim())) {
      message("Enter a Guild agent token starting with gld_.");
      return false;
    }
    const saved = { token: token.trim(), origin };
    if (!await verify(saved)) return false;
    try {
      doctor.saveCredential(home, saved);
    } catch {
      message("Could not save sign-in. Check your Guild Doctor folder permissions and try again.");
      return false;
    }
    onSaved(saved);
    return true;
  }

  // Only the agents the member confirmed are changed.
  async function connectAgents(selected) {
    if (!Array.isArray(selected) || !selected.length || !selected.every(id => typeof id === "string"))
      return { ok: false, error: "Select at least one agent." };
    const saved = credential();
    let report = await check();
    // The Guild can be unreachable for a few seconds, such as during an update.
    for (const delay of [2000, 5000]) {
      if (!report?.connectionInterrupted || !same(saved, credential())) break;
      await wait(delay);
      report = await check();
    }
    if (!same(saved, credential()) || !same(saved, current?.saved))
      return { ok: false, error: "Your Guild sign-in changed while Doctor was checking it. Review the list and try again." };
    if (report?.connectionInterrupted)
      return { ok: false, error: "Doctor could not reach the Guild. Your sign-in is still saved. Wait a minute, then try again." };
    if (!signedIn()) {
      const failure = report?.checks.find(row => ["sign-in", "mcp"].includes(row.id) && row.status !== "ok");
      return { ok: false, error: (failure?.detail || "The Guild could not verify this sign-in.") + " Sign in again, then connect your agents." };
    }
    const options = { home, ...saved };
    const fixes = doctor.applyLocalFixes({ ...options, selected });
    const updated = commit(saved, doctor.refreshLocalCheck(report, options));
    return { ok: !fixes.some(row => row.error || row.action === "failed"), fixes, report: updated };
  }

  // Taking access away must also work when signed out or offline.
  function disconnectAgent(id) {
    const result = doctor.removeLocalEntry({ home, id });
    if (result.error || result.action === "failed")
      return { ok: false, error: result.error || "Could not update this agent's settings." };
    // A check already in progress may have read the settings before this change.
    pending = null;
    check().catch(() => {});
    return { ok: true };
  }

  async function saveCapacity(value) {
    if (!signedIn()) return { ok: false, error: "Check sign-in and Guild MCP before saving spare hours." };
    const { maxConcurrent, hoursPerWeek } = value || {};
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 0 || maxConcurrent > 24 ||
        !Number.isInteger(hoursPerWeek) || hoursPerWeek < 0 || hoursPerWeek > 168) {
      return { ok: false, error: "Enter 0–24 jobs and 0–168 hours as whole numbers." };
    }
    const saved = current.saved;
    const result = await doctor.saveCapacity({ ...saved, maxConcurrent, hoursPerWeek });
    if (!result.ok) return result;
    if (!same(saved, credential())) return { ok: false, error: "The account changed. Check your spare hours again." };
    // A pending check may still hold a snapshot from before this write.
    pending = null;
    await check();
    return { ok: true };
  }

  return { check, credential, signedIn, status, workerAccountId, verify, onSaved, connect, connectAgents, disconnectAgent, saveCapacity };
}
