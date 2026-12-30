const $ = id => document.getElementById(id);
const bridge = window.guildDoctor;
const views = ["overview", "prizes", "health", "settings"];
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const localTime = ms => clock.format(new Date(ms));
const verified = report => ["sign-in", "mcp"].every(id => report?.checks.some(c => c.id === id && c.status === "ok"));
let setup = { agents: [], phase: "detecting" };
let report;
let checkedAt = 0;
let boardRefresh;
let accountRevision = 0;
let changingAccount = false;
let reviewingSetup = false;
let preferences;
let events = [];
let failedCheck = false;
const checkError = "The check could not finish. Doctor will retry in one minute.";

function show(view) {
  for (const id of views) $(id).hidden = id !== view;
  for (const button of document.querySelectorAll("nav button")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  window.scrollTo(0, 0);
  if (view === "prizes") prizeView.visit();
  if (view === "overview") jobView.tick();
  updateClock();
  if (view === "settings" && bridge) readPreferences();
}
for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => show(button.dataset.view));
for (const button of document.querySelectorAll(".close")) button.addEventListener("click", () => button.closest("dialog").close());

function age(ms) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + " hr ago";
  const days = Math.floor(minutes / 1440);
  return days + (days === 1 ? " day ago" : " days ago");
}
function indicator(name, tone) {
  const node = document.createElement("span");
  node.className = "indicator";
  node.dataset.tone = tone;
  node.append(icon(name));
  return node;
}
function record(label, name, tone = "neutral", at = Date.now()) {
  if (!Number.isFinite(at) || at <= 0 || at > Date.now() + 60000) return;
  if (events.some(row => row.label === label && row.at === at)) return;
  events.unshift({ label, name, tone, at });
  events.sort((a, b) => b.at - a.at);
  events.length = Math.min(events.length, 40);
  renderHistory();
}
function renderHistory() {
  $("empty-log").hidden = events.length > 0;
  $("show-history").hidden = events.length <= 4;
  for (const id of ["events", "all-events"]) {
    const rows = events.slice(0, id === "events" ? 4 : 40).map(event => {
      const li = document.createElement("li");
      const time = document.createElement("time");
      time.dateTime = new Date(event.at).toISOString();
      time.title = new Date(event.at).toLocaleString();
      time.textContent = Date.now() - event.at < 86400000 && new Date().getDate() === new Date(event.at).getDate()
        ? localTime(event.at) : age(event.at);
      li.append(indicator(event.name, event.tone), event.label, time);
      return li;
    });
    $(id).replaceChildren(...rows);
  }
}
$("show-history").addEventListener("click", () => $("history").showModal());

function updateClock() {
  $("checked").textContent = checkedAt ? "Checked " + age(checkedAt) : "";
  if (!$("prizes").hidden) {
    $("next-check").textContent = prizeView.syncing() ? "Board refreshes every 30 sec" : "Local board checks on request";
  } else {
    const schedule = !$("overview").hidden && !$("jobs").hidden ? "Jobs every 2 min · Checks every 15 min" : "Checks every 15 min";
    $("next-check").textContent = report?.connectionInterrupted || setup.pairingStatus === "unavailable" || failedCheck
      ? "Retrying in 1 min" : schedule;
  }
}
function paint() {
  const { agents, agent, phase, busy, regular, paired, pairingId, activity, submitted, lastPollAt, pairingStatus } = setup;
  const connected = verified(report);
  const work = report?.work;
  const limit = setup.workLimit ?? work?.workLimit;
  const interrupted = report?.connectionInterrupted || failedCheck;
  const rejected = report?.signInRejected === true;
  const ready = paired && connected && !busy && !interrupted && pairingStatus !== "unavailable";
  const separate = work?.workerPaired && !paired && !busy && pairingStatus === "none";
  const managed = separate && !reviewingSetup;
  $("local-setup").hidden = !connected || !separate || !agents.length;
  $("back").hidden = !separate || !reviewingSetup;
  const waiting = phase === "detecting" || pairingStatus === "checking" || !report;
  const canPair = !busy && !paired && !managed && !waiting && !interrupted && !rejected && pairingStatus !== "unavailable";
  const name = (agent || paired) === "codex" ? "Codex" : "Claude Code";
  const presence = $("presence");
  const signedIn = report?.checks.some(c => c.id === "sign-in" && c.status === "ok");
  const offline = connected && report.capacity?.online === false;
  presence.textContent = interrupted ? "Reconnecting" : !report ? "Checking" : !connected ? signedIn ? "Check connection" : "Signed out"
    : offline ? "Doctor offline" : "Guild connected";
  presence.dataset.tone = interrupted || offline ? "warn" : connected ? "ok" : "idle";
  updateClock();
  $("welcome").hidden = busy || !report || (connected && !changingAccount) || Boolean(interrupted);
  $("welcome-title").textContent = changingAccount || signedIn || rejected ? "Reconnect Guild Doctor" : "Already a Guild member?";
  $("signin").textContent = changingAccount || rejected || !agents.length ? "Sign in" : "Sign in without practice";
  $("reconnect").hidden = busy || !connected;
  $("reconnect").textContent = changingAccount ? "Cancel reconnect" : "Reconnect";
  $("desk").hidden = !connected;
  const workerLocation = $("worker-location");
  const location = work?.railwayWorker ? "Railway worker" : "Paired worker";
  workerLocation.textContent = regular || ready ? "Local worker" : busy ? "Local practice"
    : managed ? location : "";
  workerLocation.hidden = !workerLocation.textContent;
  $("drafts-link").hidden = !connected;
  $("drafts-account").textContent = connected && report.accountLabel ? "Signed in as " + report.accountLabel : "Guild dashboard";
  $("account-detail").textContent = interrupted ? "Waiting for the Guild to reconnect." :
    !connected ? "Connect your account from Overview." :
    report.accountLabel ? "Signed in as " + report.accountLabel + ". If your drafts are missing, choose Switch account on the dashboard." :
    "Connected to the Guild on this computer.";
  $("setup").dataset.error = phase === "error";
  $("pairing-id").hidden = !pairingId;
  $("pairing-id").textContent = pairingId ? "Pairing ID " + pairingId : "";
  $("work-settings").hidden = !connected || !(ready || regular || managed);
  $("work-settings").className = managed || (ready && !limit) ? "primary" : "outline";
  $("start-worker").hidden = !ready;
  $("start-worker").className = limit ? "primary" : "outline";
  $("cancel-setup").hidden = !busy;
  $("cancel-setup").disabled = phase === "stopping";
  $("cancel-setup").textContent = regular ? "Stop worker" : "Cancel setup";
  $("inspect").hidden = !interrupted && pairingStatus !== "unavailable" && !(canPair && !agents.length && connected);
  for (const id of ["codex", "claude"]) $(id).hidden = !canPair || !agents.includes(id);
  $("claude").className = agents.includes("codex") ? "outline" : "primary";

  let title = "Checking your setup…";
  let detail = setup.message || "";
  let hint = "";
  if (regular) {
    title = phase === "stopping" ? "Stopping worker…" : phase === "starting" ? "Starting " + name
      : activity === "retrying" ? "Reconnecting worker"
      : activity === "limited" ? name + " is out of usage"
      : activity === "waiting" && setup.retryAt > Date.now() ? name + " is waiting"
      : activity === "benchmark" ? "Local benchmark"
      : activity === "paused" ? "New jobs paused" : activity === "drafting" ? name + " is working" : name + " is running";
    if (phase === "starting") detail = "Checking the pairing and work limit on this computer.";
    if (phase === "running") hint = [
      lastPollAt ? "Last poll " + age(lastPollAt) : "",
      submitted != null ? submitted + " submitted this run" : "",
      setup.retryAt > Date.now() ? "Next poll at " + localTime(setup.retryAt) : "",
    ].filter(Boolean).join(" · ");
  } else if (busy) {
    title = phase === "pending" ? "Approve " + name : name + " practice";
  } else if (interrupted || pairingStatus === "unavailable") {
    title = "Reconnecting to the Guild";
    detail = "Doctor will retry automatically. You can keep this window closed.";
  } else if (waiting) {
    detail = "Looking for your agent and Guild connection.";
  } else if (rejected) {
    title = "Sign in again";
    detail = "The Guild no longer accepts the sign-in saved on this computer.";
    hint = "Use Sign in below to reconnect.";
  } else if (ready) {
    title = phase === "submitted" ? "Practice complete" : name + " is ready to start";
    hint = limit === "continuous" ? "Starting allows continuous work using your signed-in CLI."
      : limit ? "Starting can use your agent credits for up to " + limit + (limit === 1 ? " new job" : " new jobs") + " a day."
      : limit === 0 ? "New jobs are paused. Choose a daily limit in Work settings to allow work."
      : "Review your daily limit in Work settings before starting. Work can use your agent credits.";
  } else if (managed) {
    const paused = limit === 0 || work.hold === "paused";
    const waitingUntil = !paused && work.cooldownUntil > Date.now() ? work.cooldownUntil : 0;
    const stale = !paused && !waitingUntil && work.lastPairedWorkPoll && checkedAt - work.lastPairedWorkPoll >= 15 * 60000;
    title = waitingUntil ? "Worker waiting" : stale ? "Check your worker" : "Monitoring your Guild";
    if (phase !== "error") detail = work.lastPairedWorkPoll
      ? location + " last checked for jobs " + age(work.lastPairedWorkPoll) + "."
      : "Waiting for your paired worker’s first check-in.";
    hint = paused ? "Automatic assignments are paused." :
      waitingUntil ? (work.waitReason === "paid_draft_pause" ? "Paid drafts are paused after repeated draft failures." : "New drafts are on hold.") +
        " Next poll at " + localTime(waitingUntil) + "." :
      stale ? "No recent check-in. A draft or a cooldown can delay the next poll." :
      work.hold === "daily_limit" ? "Daily limit reached. It resets at midnight UTC." :
      work.hold === "capacity_full" ? "All job slots are in use." :
      work.pairedState === "assigned" ? "The last poll returned an assignment. See In progress below." :
      work.pairedState === "busy" ? "Another worker holds the current assignment." :
      work.waitReason === "catalog_unavailable" ? "The job list was unavailable at the last check." :
      work.lastPairedWorkPoll && ["no_eligible_work", "no_compatible_work", "worker_incompatible"].includes(work.waitReason)
        ? "Your worker found no automatic match. See the reason on each blocked job below." :
      work.waitReason === "draft_cooldown" ? "The last poll reported a draft cooldown." :
      work.waitReason === "paid_draft_pause" ? "The last poll reported a pause on paid drafts after repeated draft failures." :
      work.eligible != null ? work.eligible + (work.eligible === 1 ? " job is" : " jobs are") + " eligible for this account." : "";
  } else if (!agents.length) {
    title = connected ? "Monitoring your Guild" : "Connect to the Guild";
    hint = "To try a private draft, install and sign in to Codex or Claude Code, then reopen Doctor.";
  } else {
    title = reviewingSetup ? "Review local setup" : "Set up your worker";
    hint = reviewingSetup ? "Only approve a matching worker ID. The practice draft uses your agent credits." : "Approve one private, unpaid practice draft in your browser. It uses your agent credits. New jobs stay paused.";
  }
  if (phase === "error") title = "Worker needs attention";
  $("setup").dataset.regular = Boolean(regular);
  $("setup-title").textContent = title;
  $("setup-status").textContent = detail;
  $("setup-hint").textContent = hint;
  $("daily-limit").textContent = limit === "continuous" ? "Continuous" : limit === 0 ? "Paused" : limit ?? "–";
}

function onSetup(next) {
  const previous = setup;
  setup = next;
  if (next.busy) reviewingSetup = false;
  if (previous.phase === "detecting" && next.phase !== "detecting" && next.agents.length) {
    const names = next.agents.map(id => id === "codex" ? "Codex" : "Claude Code");
    record(names.join(" and ") + " detected", "monitor");
  }
  if (next.phase === "error" && previous.phase !== "error") record("Worker needs attention", "warn", "fail");
  if (next.phase === "submitted" && previous.phase !== next.phase) record("Practice submitted", "ok", "ok");
  if (next.regular && !previous.regular) record("Starting local worker", "play");
  if (previous.regular && !next.regular && next.phase !== "error") record("Local worker stopped", "monitor");
  if (next.activity && next.activity !== previous.activity) {
    const event = {
      retrying: ["Worker retrying", "refresh", "warn"], limited: ["Agent usage limit reached", "clock", "warn"], paused: ["New jobs paused", "clock", "warn"],
      submitted: ["Draft submitted", "ok", "ok"], released: ["Assignment released", "layers"],
      benchmark: ["Started 3-SAT benchmark", "pulse"],
      benchmarkSubmitted: ["3-SAT result submitted", "ok", "ok"],
      pendingVerification: ["Receipt awaiting verification", "clock"],
      receiptVerified: ["Receipt verified", "ok", "ok"],
      drafting: ["Started assignment", "edit"],
    }[next.activity];
    if (event) record(...event);
    if (["drafting", "benchmark", "submitted", "released", "benchmarkSubmitted", "pendingVerification", "receiptVerified"].includes(next.activity)) {
      clearTimeout(boardRefresh);
      boardRefresh = setTimeout(jobView.refresh, 750);
    }
  }
  if (next.lastPollAt && next.lastPollAt !== previous.lastPollAt) record("Worker checked for jobs", "radio", "ok", next.lastPollAt);
  if (previous.phase !== next.phase && !$("settings").hidden) readPreferences();
  paint();
}

function renderCapacity(value) {
  $("capacity-panel").hidden = !value;
  if (!value) { $("capacity-dialog").close(); return; }
  $("active-count").textContent = value.activeClaims ?? "–";
  $("slots").textContent = value.set ? value.openSlots : "–";
  $("hours").textContent = value.set ? value.hoursPerWeek : "–";
  $("capacity-summary").textContent = value.set ? "" : "Set capacity to offer open slots and weekly hours.";
  const cap = report.work?.research;
  // A volunteer plan also uses the cap when general research is off.
  $("research").hidden = !cap || (!report.work.allowResearch && !cap.used);
  if (!$("research").hidden) {
    $("research-value").textContent = cap.used + " / " + cap.cap;
    $("research-meter").max = Math.max(1, cap.cap);
    $("research-meter").value = cap.used;
    $("research-meter").classList.toggle("full", Boolean(cap.capped));
    $("research-reset").textContent = cap.capped ? "Limit reached · Resets at midnight UTC" : "Resets at midnight UTC";
  }
}

function renderHealth() {
  const checks = report.checks;
  const issues = checks.filter(c => c.status !== "ok");
  const good = checks.length - issues.length;
  const summary = good + " of " + checks.length + " checks passed";
  const signedOut = !verified(report) && !report.connectionInterrupted && !report.accountId;
  // During an outage nothing was checked, so a count of failures would mislead.
  const interrupted = Boolean(report.connectionInterrupted);
  $("summary").textContent = signedOut ? "Connect to run all checks" : interrupted ? "Waiting for the Guild to respond" : summary;
  $("health-icon").dataset.tone = signedOut || interrupted ? "warn" : report.worst;
  $("issue-count").hidden = !issues.length || signedOut || interrupted;
  $("issue-count").textContent = issues.length;
  $("segments").replaceChildren();
  $("health-detail").textContent = signedOut ? "Connect your account from Overview to run all checks." :
    interrupted ? "The Guild is not responding, so these checks could not finish. Doctor will retry in one minute." :
    summary + (issues.length ? ". Items needing attention are listed first." : ".");
  $("fix").hidden = !verified(report) || !checks.some(c => c.fixable);
  const list = $("checks");
  list.replaceChildren();
  for (const row of [...issues, ...checks.filter(c => c.status === "ok")]) {
    const segment = document.createElement("span");
    segment.dataset.status = row.status;
    if (!signedOut && !interrupted) $("segments").append(segment);
    const item = document.createElement("li");
    item.dataset.status = row.status;
    const body = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = row.title;
    const status = { ok: "Passed", warn: "Review", fail: "Failed" }[row.status];
    const symbol = indicator(row.status, row.status);
    symbol.setAttribute("role", "img");
    symbol.setAttribute("aria-label", status);
    symbol.title = status;
    const detail = document.createElement("p");
    detail.textContent = row.detail;
    body.append(title, detail);
    if (!signedOut && row.status !== "ok" && row.fix && row.fix !== "No change needed.") {
      const hint = document.createElement("p");
      hint.className = "fix";
      hint.textContent = row.fix;
      body.append(hint);
    }
    item.append(symbol, body);
    if (verified(report) && row.fixable) {
      const button = document.createElement("button");
      button.className = "outline";
      button.textContent = "Choose agents";
      button.addEventListener("click", openAgents);
      item.append(button);
    }
    list.append(item);
  }
}

function render(next, changed = false) {
  const old = changed ? null : report;
  report = next;
  failedCheck = false;
  if ($("message").textContent === checkError) $("message").textContent = "";
  if (changed) {
    clearTimeout(boardRefresh);
    accountRevision++;
    reviewingSetup = false;
    changingAccount = false;
    $("capacity-dialog").close();
    $("history").close();
    $("capacity-form").reset();
    $("token-entry").open = false;
    $("agents-dialog").close();
    $("token").value = $("message").textContent = "";
    events = [];
  }
  const connected = verified(report);
  checkedAt = Date.now();
  const work = report.work;
  if (connected) {
    if (!work?.workerPaired) reviewingSetup = false;
    if (work?.lastPairedWorkPoll && work?.lastPairedWorkPoll !== old?.work?.lastPairedWorkPoll)
      record(work.railwayWorker ? "Railway worker checked in" : "Paired worker checked in", "radio", "ok", work.lastPairedWorkPoll);
    if (work?.lastWorkPoll && work.lastWorkPoll !== work.lastPairedWorkPoll && work.lastWorkPoll !== old?.work?.lastWorkPoll)
      record("Agent checked for jobs", "layers", "neutral", work.lastWorkPoll);
    if (!verified(old)) record(old?.connectionInterrupted ? "Guild reconnected" : "Guild connected", "radio", "ok");
    if (report.capacity?.lastSeen && report.capacity.lastSeen !== old?.capacity?.lastSeen)
      record("Doctor checked in", "pulse", "ok", report.capacity.lastSeen);
    record(report.worst === "ok" ? "All checks passed" : "Health check completed", report.worst === "ok" ? "ok" : "pulse", report.worst);
  } else if (report.connectionInterrupted) {
    record("Guild connection interrupted", "refresh", "warn");
  } else if (!old || verified(old)) {
    record("Waiting for sign-in", "account");
  }
  renderCapacity(connected ? report.capacity : null);
  jobView.update(connected ? report : null, changed);
  renderHealth();
  paint();
  loadAgents();
  if (!$("settings").hidden) readPreferences();
}

async function refresh() {
  $("again").disabled = true;
  try {
    await bridge.check();
  } catch {
    failedCheck = true;
    $("message").textContent = checkError;
    paint();
  } finally {
    $("again").disabled = false;
  }
}

function renderPreferences(value) {
  preferences = value;
  $("version").textContent = "Guild Doctor " + value.version;
  $("login").checked = value.login.enabled;
  $("login").disabled = !value.login.supported;
  $("login-message").textContent = value.login.message;
  $("alerts").checked = value.alerts;
  $("resume").checked = value.resume;
  $("resume").disabled = !value.resume && !value.canResume;
  $("resume-help").textContent = (value.resume ? "Stopping the worker turns off automatic resume. " :
    value.canResume ? "Resume this worker after Doctor verifies the same account and agent. " :
    "Start a worker on this computer to enable automatic resume. ") +
    "Your saved work limit applies and work can use agent credits.";
}
async function readPreferences() {
  try { renderPreferences(await bridge.preferences()); }
  catch { $("settings-feedback").textContent = "Could not read settings."; }
}
for (const id of ["login", "alerts", "resume"]) {
  $(id).addEventListener("change", async event => {
    const input = event.target;
    input.disabled = true;
    $("settings-feedback").textContent = "";
    try { renderPreferences(await bridge.preferences(id, input.checked)); }
    catch {
      if (preferences) renderPreferences(preferences);
      $("settings-feedback").textContent = "Could not save this setting. Check permissions and try again.";
    } finally {
      if (id === "alerts") input.disabled = false;
    }
  });
}

function action(id, operation) {
  $(id).addEventListener("click", async () => {
    $(id).disabled = true;
    $("message").textContent = "";
    try { await operation(); }
    catch { $("message").textContent = "Could not complete the action. Check your connection and try again."; }
    finally { $(id).disabled = false; }
  });
}
for (const id of ["codex", "claude"]) action(id, () => bridge.beginSetup(id));
action("work-settings", () => bridge.workSettings());
action("desk", () => bridge.dashboard("overview"));
action("drafts", () => bridge.dashboard("drafts"));
action("release", () => bridge.latestRelease());
for (const id of ["prize-opt-in", "choose-projects"]) action(id, () => bridge.dashboard("prizes"));
action("start-worker", () => bridge.startWorker());
action("cancel-setup", () => bridge.cancelSetup());
action("signin", () => bridge.signIn());
$("again").addEventListener("click", () => $("prizes").hidden ? refresh() : prizeView.refresh());
$("hide").addEventListener("click", () => bridge.hide());
$("quit").addEventListener("click", () => bridge.quit());
$("practice").addEventListener("click", () => {
  reviewingSetup = true;
  paint();
  show("overview");
});
$("back").addEventListener("click", () => {
  reviewingSetup = false;
  paint();
});
$("reconnect").addEventListener("click", () => {
  changingAccount = !changingAccount;
  $("token").value = $("message").textContent = "";
  paint();
  show("overview");
  if (changingAccount) $("signin").focus();
});
$("token-form").addEventListener("submit", async event => {
  event.preventDefault();
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    if (await bridge.connect($("token").value)) {
      changingAccount = false;
      $("token-entry").open = false;
      paint();
    }
  } catch {
    $("message").textContent = "Could not check your token. Try again.";
  } finally {
    $("token").value = "";
    button.disabled = false;
  }
});

$("edit-capacity").addEventListener("click", () => {
  const value = report.capacity;
  $("max-concurrent").value = value.set ? value.maxConcurrent : "";
  $("hours-per-week").value = value.set ? value.hoursPerWeek : "";
  $("capacity-feedback").textContent = "";
  $("capacity-dialog").showModal();
});
$("capacity-form").addEventListener("submit", async event => {
  event.preventDefault();
  const revision = accountRevision;
  const controls = Array.from(event.target.elements);
  for (const control of controls) control.disabled = true;
  $("capacity-feedback").textContent = "Saving capacity…";
  try {
    const result = await bridge.saveCapacity({
      maxConcurrent: $("max-concurrent").valueAsNumber, hoursPerWeek: $("hours-per-week").valueAsNumber,
    });
    if (revision !== accountRevision) return;
    if (result.ok) {
      $("capacity-dialog").close();
      record("Capacity updated", "layers", "ok");
    } else $("capacity-feedback").textContent = result.error || "Check the numbers and try again.";
  } catch {
    if (revision === accountRevision) $("capacity-feedback").textContent = "Could not confirm the save. Check your connection.";
  } finally {
    for (const control of controls) control.disabled = false;
  }
});

// The scan lists agents. Nothing is selected or changed until the member confirms.
const agentState = {
  correct: "Connected", missing: "Not connected", wrong: "Guild connection needs an update",
  "in-app": "Connects through your browser",
};
let agentScan = { agents: [], isNew: false };
function agentDetail(agent) {
  const account = agent.plan ? agent.plan + " plan" : agent.signedIn ? "Signed in" : agent.signedIn === false ? "Not signed in" : "";
  return [account, agent.reason || agentState[agent.state], agent.drafts ? "Can also draft through Doctor" : ""].filter(Boolean).join(" · ");
}
// Errors must not look like the help text around them.
function agentFeedback(text, tone = "") {
  $("agents-feedback").textContent = text;
  $("agents-feedback").dataset.tone = tone;
  // Scroll to the bottom button too, because a small window can hide both.
  if (tone) $("agents-connect").scrollIntoView({ block: "nearest" });
}
// After an outage the member can try again without leaving the list.
const canConnect = () => verified(report) || Boolean(report?.connectionInterrupted);
function chooseAgents(ids) {
  for (const box of $("agent-list").querySelectorAll("input:not(:disabled)")) box.checked = ids.includes(box.value);
  selectedAgents();
}
function renderAgents() {
  const { agents, isNew } = agentScan;
  const open = agents.filter(agent => agent.state !== "correct");
  $("agents-panel").hidden = !verified(report) || !isNew || !open.length;
  $("agents-title").textContent = open.length + (open.length === 1 ? " agent" : " agents") + " on this computer can join the Guild";
  $("agents-names").textContent = open.map(agent => agent.label).join(", ") + ". None can use your Guild account until you choose.";
  $("agent-list").replaceChildren(...agents.map(agent => {
    const li = document.createElement("li");
    const selectable = ["missing", "wrong"].includes(agent.state);
    li.className = "line";
    // Only a checkbox row is a label, so selecting a name never presses a button.
    const row = document.createElement(selectable ? "label" : "div");
    row.className = "line";
    const text = document.createElement("span");
    const detail = document.createElement("small");
    detail.textContent = agentDetail(agent);
    text.append(agent.label, detail);
    row.append(text);
    if (agent.state === "in-app") {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "outline";
      open.textContent = "Connect";
      open.setAttribute("aria-label", "Connect " + agent.label);
      open.addEventListener("click", () => openGrokBot(agent));
      row.append(open);
    } else if (selectable) {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = agent.id;
      box.disabled = !canConnect();
      row.append(box);
    }
    li.append(row);
    if (agent.connected) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "outline disconnect";
      button.textContent = "Disconnect";
      button.setAttribute("aria-label", "Disconnect " + agent.label);
      button.addEventListener("click", () => disconnectAgent(agent));
      li.append(button);
    }
    return li;
  }));
  agentFeedback(!agents.length ? "No supported agents were found. Install one, then check again."
    : !canConnect() ? "Sign in to the Guild before connecting an agent." : "");
  selectedAgents();
}
// Doctor cannot see connectors inside Grok Bot, so it never reports this as connected.
async function openGrokBot(agent) {
  try {
    await bridge.connectGrokBot();
    agentFeedback("Finish in " + agent.label + ":\n1. Send the message that is ready in the chat.\n2. Open the sign-in step it shows.\n3. Choose Allow in your browser.", "info");
  } catch {
    agentFeedback("Could not open " + agent.label + ". Your Guild desk has the steps.", "fail");
    bridge.agentSteps().catch(() => {});
  }
}
function selectedAgents() {
  const ids = [...$("agent-list").querySelectorAll("input:checked:not(:disabled)")].map(box => box.value);
  $("agents-connect").disabled = !ids.length;
  return ids;
}
async function disconnectAgent(agent) {
  const chosen = selectedAgents();
  const controls = Array.from($("agents-form").elements);
  for (const control of controls) control.disabled = true;
  agentFeedback("Removing the Guild from " + agent.label + "…");
  let feedback, tone = "fail";
  try {
    const result = await bridge.disconnectAgent(agent.id);
    if (result.ok) tone = "ok";
    feedback = result.error ? "Not disconnected. " + result.error : "Disconnected. Restart " + agent.label + " to finish." +
      (agent.drafts ? " This does not stop drafting through Doctor." : "");
    agentScan = result.ok ? await bridge.reviewAgents() : await bridge.agents();
    if (result.ok) record(agent.label + " disconnected", "ok", "neutral");
  } catch {
    feedback = "Could not finish. Check the agent list before trying again.";
  }
  for (const control of controls) control.disabled = false;
  renderAgents();
  chooseAgents(chosen);
  agentFeedback(feedback, tone);
  // The pressed button is gone, so keep keyboard focus inside the list.
  ($("agent-list").querySelector("input:not(:disabled),button") || $("agents-dialog").querySelector(".close")).focus();
}
async function loadAgents() {
  // Keep the member's choices while the list is open.
  if (!bridge || $("agents-dialog").open) return;
  try { agentScan = await bridge.agents(); renderAgents(); }
  catch { /* The next check scans again. */ }
}
async function openAgents() {
  agentFeedback("");
  await loadAgents();
  $("agents-dialog").showModal();
}
for (const id of ["agents-choose", "agents-manage", "fix"]) action(id, openAgents);
action("agents-later", async () => { agentScan = await bridge.reviewAgents(); renderAgents(); });
$("agent-list").addEventListener("change", selectedAgents);
$("agents-form").addEventListener("submit", async event => {
  event.preventDefault();
  const ids = selectedAgents();
  if (!ids.length) return;
  const revision = accountRevision;
  const controls = Array.from(event.target.elements);
  for (const control of controls) control.disabled = true;
  agentFeedback("Checking your sign-in before changing files…");
  let feedback, tone = "fail";
  try {
    const result = await bridge.connectAgents(ids);
    const problems = (result.fixes || []).filter(row => row.action === "failed" || row.error);
    if (!result.error && !problems.length) tone = "ok";
    feedback = result.error ? "Not connected. No files were changed.\n" + result.error : (problems.length
      ? "Some agents were not connected.\n" + problems.map(row => "Left unchanged: " + row.path + ". " + (row.error || "Could not update this file.")).join("\n")
      : "Connected. Restart each agent to load the Guild.");
    agentScan = result.error ? await bridge.agents() : await bridge.reviewAgents();
    if (!result.error && !problems.length) record(ids.length === 1 ? "Agent connected" : ids.length + " agents connected", "ok", "ok");
  } catch {
    feedback = "Could not finish. Check the agent list before trying again.";
  }
  for (const control of controls) control.disabled = false;
  if (revision !== accountRevision) { feedback = "Your Guild account changed. Review the list again."; tone = "fail"; }
  renderAgents();
  // Keep the selection after an error, so one click tries again.
  if (tone === "fail" && revision === accountRevision) chooseAgents(ids);
  agentFeedback(feedback, tone);
});

const fixture = new URLSearchParams(location.search).get("fixture");
if (fixture && !bridge) {
  const data = JSON.parse(fixture);
  onSetup(data.setup || { agents: [], phase: "idle" });
  render(data);
} else if (bridge) {
  bridge.onSetup(onSetup);
  bridge.onReport(render);
  bridge.onPreferences(renderPreferences);
  bridge.onMessage(text => { $("message").textContent = text; });
  bridge.onListener(text => {
    $("listener").textContent = text;
    $("token-entry").open = Boolean(text);
  });
  function updateVisible() {
    if (!document.hidden) { paint(); renderHistory(); prizeView.checkVisible(); jobView.tick(); }
  }
  setInterval(updateVisible, 30000);
  document.addEventListener("visibilitychange", updateVisible);
} else {
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  $("setup-title").textContent = "Could not start Guild Doctor";
  $("setup-status").textContent = "Restart the app or install the latest release.";
}
