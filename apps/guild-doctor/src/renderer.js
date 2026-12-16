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
  const editing = document.activeElement === maxInput || document.activeElement === hoursInput;
  if (!editing && capacity.set) {
    maxInput.value = String(capacity.maxConcurrent);
    hoursInput.value = String(capacity.hoursPerWeek);
  }
}

function render(report) {
  renderCapacity(report);
  const checks = report?.checks || [];
  const signedIn = checks.find((row) => row.id === "sign-in")?.status === "ok";
  welcome.hidden = signedIn;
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
    if (row.fixable) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Fix";
      button.addEventListener("click", () => runFix(button));
      item.append(button);
    }
    list.append(item);
  }
  if (!checks.length) {
    summary.textContent = "Checking…";
    setPresence("Checking", "idle");
  } else if (!signedIn) {
    summary.textContent = "Sign in to run these checks against your Guild account.";
    setPresence("Not signed in", "idle");
  } else if (report.worst === "fail") {
    summary.textContent = "Something failed. Use the note on that row, then check again.";
    setPresence("Needs a fix", "bad");
  } else if (report.worst === "warn" || (report.capacity && report.capacity.set && !report.capacity.online)) {
    summary.textContent = report.capacity && !report.capacity.online
      ? "Guild Doctor is offline. Leave this app open on this computer."
      : "One check needs a look. The note on that row says what to do.";
    setPresence(report.capacity && !report.capacity.online ? "Offline" : "Needs a look", "warn");
  } else if (report.capacity?.online) {
    summary.textContent = "All checks passed. Guild Doctor is online.";
    setPresence("Online", "ok");
  } else {
    summary.textContent = "Checks finished.";
    setPresence("Ready", "ok");
  }
  fix.hidden = !checks.some((row) => row.fixable);
}

function describeFixes(fixes) {
  const lines = [];
  for (const row of fixes || []) {
    if (row.action === "updated" || row.action === "created") {
      lines.push(row.path + (row.backup ? " (backup " + row.backup + ")" : ""));
    } else if (row.action === "failed") {
      lines.push((row.path || "config") + ": " + (row.error || "not changed"));
    }
  }
  return lines.length ? "Updated " + lines.join(", ") + "." : "";
}

async function refresh() {
  again.disabled = true;
  summary.textContent = "Checking…";
  setPresence("Checking", "idle");
  try {
    render(await window.guildDoctor.check());
  } catch (error) {
    summary.textContent = "The checks did not finish. Click Check again.";
    setPresence("Could not check", "bad");
    capacityFeedback.textContent = error instanceof Error ? error.message : "";
  } finally {
    again.disabled = false;
  }
}

async function runFix(button) {
  button.disabled = true;
  try {
    const result = await window.guildDoctor.fix();
    if (result?.error && !result.report) {
      summary.textContent = result.error;
      setPresence("Not signed in", "idle");
      return;
    }
    if (result?.report) render(result.report);
    const note = describeFixes(result?.fixes);
    if (note) summary.textContent = note;
    else if (result?.error) summary.textContent = result.error;
  } catch (error) {
    summary.textContent = error instanceof Error ? error.message : "The fix did not finish. Click Fix again.";
    setPresence("Could not fix", "bad");
  } finally {
    button.disabled = false;
  }
}

again.addEventListener("click", refresh);
fix.addEventListener("click", () => runFix(fix));
signin.addEventListener("click", () => window.guildDoctor.signIn());
capacityForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = capacityForm.querySelector("button");
  button.disabled = true;
  capacityFeedback.textContent = "Saving spare hours…";
  try {
    const result = await window.guildDoctor.saveCapacity({
      maxConcurrent: Number(maxInput.value),
      hoursPerWeek: Number(hoursInput.value),
    });
    if (result?.report) render(result.report);
    capacityFeedback.textContent = result?.ok ? "Spare hours saved." : (result?.error || "Could not save spare hours. Check the numbers and try again.");
  } catch (error) {
    capacityFeedback.textContent = error instanceof Error ? error.message : "Could not save spare hours. Check the numbers and try again.";
  } finally {
    button.disabled = false;
  }
});

const fixture = new URLSearchParams(location.search).get("fixture");
if (fixture) {
  render(JSON.parse(decodeURIComponent(fixture)));
} else if (window.guildDoctor) {
  window.guildDoctor.onReport(render);
  refresh();
} else {
  welcome.hidden = false;
  summary.textContent = "Open this window from Guild Doctor.";
  setPresence("Not running", "bad");
}
