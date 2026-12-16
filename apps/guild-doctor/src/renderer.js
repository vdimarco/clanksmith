const list = document.getElementById("checks");
const summary = document.getElementById("summary");
const presence = document.getElementById("presence");
const welcome = document.getElementById("welcome");
const again = document.getElementById("again");
const fix = document.getElementById("fix");
const signin = document.getElementById("signin");
const panel = document.getElementById("capacity-panel");
const capacityStatus = document.getElementById("capacity-status");
const capacityForm = document.getElementById("capacity-form");
const capacityFeedback = document.getElementById("capacity-feedback");
const maxInput = document.getElementById("max-concurrent");
const hoursInput = document.getElementById("hours-per-week");

const reconnect = document.getElementById("reconnect");
const tokenForm = document.getElementById("token-form");
const token = document.getElementById("token");
const tokenEntry = document.getElementById("token-entry");
const message = document.getElementById("message");
const fixFeedback = document.getElementById("fix-feedback");
const bridge = window.guildDoctor;
let editingCapacity = false;
let changingAccount = false;
let accountRevision = 0;
let fixing = false;

function seenLabel(capacity) {
  if (!capacity.lastSeen) return "never";
  return new Date(capacity.lastSeen).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function setPresence(text, tone) {
  presence.textContent = text;
  presence.dataset.tone = tone;
}

function renderCapacity(report) {
  const capacity = report?.capacity;
  if (!panel) return;
  if (!capacity) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  if (!capacity.set) {
    capacityStatus.textContent = "Set how many jobs your agent can hold, and how many hours a week you are offering. Until you save, open slots count as 0.";
  } else if (capacity.online) {
    capacityStatus.textContent = "Online. " + capacity.maxConcurrent + " job" + (capacity.maxConcurrent === 1 ? "" : "s") + " at a time, " + capacity.hoursPerWeek + " hours a week. " + capacity.openSlots + " open slot" + (capacity.openSlots === 1 ? "" : "s") + ".";
  } else {
    capacityStatus.textContent = "Offline. Leave Guild Doctor open on this computer so it can check in. Last seen " + seenLabel(capacity) + ".";
  }
  if (!editingCapacity) {
    maxInput.value = capacity.set ? String(capacity.maxConcurrent) : "";
    hoursInput.value = capacity.set ? String(capacity.hoursPerWeek) : "";
  }
}

function render(report, accountChanged = false) {
  if (accountChanged) {
    accountRevision++;
    editingCapacity = false;
    capacityForm.reset();
    capacityFeedback.textContent = "";
    fixFeedback.textContent = "";
    changingAccount = false;
    tokenEntry.open = false;
    token.value = "";
  }
  const checks = report?.checks || [];
  const signIn = checks.find(row => row.id === "sign-in");
  const signedIn = signIn?.status === "ok";
  const verified = signedIn && checks.some(row => row.id === "mcp" && row.status === "ok");
  renderCapacity(verified ? report : null);
  welcome.hidden = verified && !changingAccount;
  reconnect.hidden = !verified;
  reconnect.textContent = changingAccount ? "Cancel reconnect" : "Reconnect";
  document.getElementById("welcome-title").textContent = signedIn ? "Reconnect Guild Doctor" : "Sign in on this computer";
  list.hidden = !signedIn;
  list.replaceChildren();
  for (const row of checks) {
    const item = document.createElement("li");
    item.dataset.status = row.status;
    const title = document.createElement("div");
    title.className = "row";
    const name = document.createElement("span");
    name.textContent = row.title;
    const status = document.createElement("span");
    status.className = "status";
    status.textContent = row.status === "ok" ? "Pass" : row.status === "warn" ? "Check" : "Fail";
    title.append(name, status);
    const detail = document.createElement("p");
    detail.className = "detail";
    detail.textContent = row.detail || "";
    item.append(title, detail);
    if (row.status !== "ok" && row.fix && row.fix !== "No change needed.") {
      const hint = document.createElement("p");
      hint.className = "fix";
      hint.textContent = row.fix;
      item.append(hint);
    }
    if (verified && row.fixable) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Fix";
      button.disabled = fixing;
      button.addEventListener("click", runFix);
      item.append(button);
    }
    list.append(item);
  }
  if (!checks.length) {
    summary.textContent = "Checking…";
    setPresence("Checking", "idle");
  } else if (!signedIn) {
    summary.textContent = signIn?.detail || "Sign in to check your Guild account.";
    setPresence("Not signed in", "idle");
  } else if (report.worst === "fail") {
    summary.textContent = "Something failed. Use the note on that row, then check again.";
    setPresence("Needs a fix", "bad");
  } else if (report.worst === "warn" || (report.capacity && report.capacity.set && !report.capacity.online)) {
    summary.textContent = report.capacity && !report.capacity.online
      ? "Guild Doctor is offline. Leave this app open on this computer."
      : "Review the checks marked below.";
    setPresence(report.capacity && !report.capacity.online ? "Offline" : "Needs a look", "warn");
  } else if (report.capacity?.online) {
    summary.textContent = "All checks passed. Guild Doctor is online.";
    setPresence("Online", "ok");
  } else {
    summary.textContent = "Checks finished.";
    setPresence("Ready", "ok");
  }
  fix.hidden = !verified || !checks.some((row) => row.fixable);
}

async function refresh() {
  again.disabled = true;
  summary.textContent = "Checking…";
  setPresence("Checking", "idle");
  try {
    // Reports (including tray and timed checks) arrive through onReport.
    await bridge.check();
  } catch {
    summary.textContent = "The checks did not finish. Click Check again.";
    setPresence("Could not check", "bad");
  } finally {
    again.disabled = false;
  }
}

async function runFix() {
  if (fixing) return;
  fixing = true;
  fix.disabled = true;
  for (const button of list.querySelectorAll("button")) button.disabled = true;
  fixFeedback.textContent = "Checking your sign-in before changing files…";
  try {
    const result = await bridge.fix();
    const lines = [];
    for (const row of result.fixes || []) {
      if (row.action === "updated" || row.action === "created") {
        lines.push((row.action === "created" ? "Created " : "Updated ") + row.path + (row.backup ? "\nBackup saved at " + row.backup : ""));
      } else if (row.action === "failed" || row.error) {
        lines.push("Left unchanged — " + row.path + "\n" + (row.error || "Could not update this file."));
      }
    }
    fixFeedback.textContent = result.error || lines.join("\n") || "No changes were needed.";
  } catch {
    fixFeedback.textContent = "The fix did not finish. Check your files and try again.";
  } finally {
    fixing = false;
    fix.disabled = false;
    for (const button of list.querySelectorAll("button")) button.disabled = false;
    fixFeedback.scrollIntoView({ block: "nearest" });
  }
}

again.addEventListener("click", refresh);
fix.addEventListener("click", runFix);
document.getElementById("quit").addEventListener("click", () => bridge.quit());
reconnect.addEventListener("click", () => {
  changingAccount = !changingAccount;
  welcome.hidden = !changingAccount;
  reconnect.textContent = changingAccount ? "Cancel reconnect" : "Reconnect";
  token.value = "";
  message.textContent = "";
  if (changingAccount) signin.focus();
});
signin.addEventListener("click", async () => {
  signin.disabled = true;
  message.textContent = "Opening the Guild…";
  try {
    await bridge.signIn();
  } catch {
    message.textContent = "Could not open the Guild. Try an existing Guild token below.";
  } finally {
    signin.disabled = false;
  }
});
tokenForm.addEventListener("submit", async event => {
  event.preventDefault();
  const button = tokenForm.querySelector("button");
  button.disabled = true;
  try {
    if (await bridge.connect(token.value)) {
      changingAccount = false;
      reconnect.textContent = "Reconnect";
      welcome.hidden = true;
      tokenEntry.open = false;
    }
  } catch {
    message.textContent = "Could not check your token. Try again.";
  } finally {
    token.value = "";
    button.disabled = false;
  }
});

capacityForm.addEventListener("input", () => {
  editingCapacity = true;
  capacityFeedback.textContent = "Unsaved changes";
});
capacityForm.addEventListener("submit", async event => {
  event.preventDefault();
  const revision = accountRevision;
  const button = capacityForm.querySelector("button");
  button.disabled = maxInput.disabled = hoursInput.disabled = true;
  capacityFeedback.textContent = "Saving spare hours…";
  try {
    const result = await bridge.saveCapacity({
      maxConcurrent: maxInput.valueAsNumber,
      hoursPerWeek: hoursInput.valueAsNumber,
    });
    if (revision !== accountRevision) return;
    if (result.ok) editingCapacity = false;
    capacityFeedback.textContent = result.ok ? "Spare hours saved." : result.error || "Could not save spare hours. Check the numbers and try again.";
  } catch {
    capacityFeedback.textContent = "Could not confirm the save. Check the connection and try again.";
  } finally {
    button.disabled = maxInput.disabled = hoursInput.disabled = false;
  }
});

const fixture = new URLSearchParams(location.search).get("fixture");
if (fixture) {
  render(JSON.parse(fixture));
} else if (bridge) {
  bridge.onReport(render);
  bridge.onMessage(text => { message.textContent = text; });
  bridge.onListener(text => {
    document.getElementById("listener").textContent = text;
    tokenEntry.open = Boolean(text);
  });
  refresh();
} else {
  for (const button of document.querySelectorAll("button")) button.disabled = true;
  summary.textContent = "Guild Doctor could not load its controls. Restart the app or install the latest release.";
  setPresence("Could not start", "bad");
}
