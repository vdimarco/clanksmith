const list = document.getElementById("checks");
const summary = document.getElementById("summary");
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

function renderCapacity(report) {
  const capacity = report?.capacity;
  if (!panel) return;
  if (!capacity) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const offer = capacity.set
    ? "Max concurrent jobs " + capacity.maxConcurrent + ". Hours each week " + capacity.hoursPerWeek + ". Open slots " + capacity.openSlots + ". Active claims " + capacity.activeClaims + "."
    : "Capacity is not saved yet. Open slots and weekly hours count as 0 until you save them.";
  const beat = capacity.online ? "online" : "offline";
  capacityStatus.textContent = offer + " Agent " + (capacity.agentState || "unknown") + ". Heartbeat " + beat + ", last seen " + seenLabel(capacity) + (capacity.version ? ", version " + capacity.version : "") + ".";
  const editing = document.activeElement === maxInput || document.activeElement === hoursInput;
  if (!editing && capacity.set) {
    maxInput.value = String(capacity.maxConcurrent);
    hoursInput.value = String(capacity.hoursPerWeek);
  }
}

function render(report) {
  renderCapacity(report);
  const checks = report?.checks || [];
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
    status.textContent = row.status;
    title.append(name, status);
    const detail = document.createElement("p");
    detail.className = "detail";
    detail.textContent = row.detail;
    const hint = document.createElement("p");
    hint.className = "fix";
    hint.textContent = row.fix;
    item.append(title, detail, hint);
    list.append(item);
  }
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const row of checks) counts[row.status] += 1;
  summary.textContent = checks.length ? counts.ok + " ok, " + counts.warn + " warning, " + counts.fail + " failed." : "Checking…";
  fix.disabled = !checks.some((row) => row.fixable);
  const signedIn = checks.find((row) => row.id === "sign-in")?.status === "ok";
  signin.hidden = signedIn;
}

async function refresh() {
  again.disabled = true;
  try {
    render(await window.guildDoctor.check());
  } finally {
    again.disabled = false;
  }
}

again.addEventListener("click", refresh);
fix.addEventListener("click", async () => {
  fix.disabled = true;
  try {
    render(await window.guildDoctor.fix());
  } finally {
    fix.disabled = false;
  }
});
signin.addEventListener("click", () => window.guildDoctor.signIn());
capacityForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = capacityForm.querySelector("button");
  button.disabled = true;
  capacityFeedback.textContent = "Saving capacity…";
  try {
    const result = await window.guildDoctor.saveCapacity({
      maxConcurrent: Number(maxInput.value),
      hoursPerWeek: Number(hoursInput.value),
    });
    if (result?.report) render(result.report);
    capacityFeedback.textContent = result?.ok ? "Capacity saved." : (result?.error || "Could not save capacity.");
  } catch (error) {
    capacityFeedback.textContent = error instanceof Error ? error.message : "Could not save capacity.";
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
  summary.textContent = "Open this window from Guild Doctor.";
}
