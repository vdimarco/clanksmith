const list = document.getElementById("checks");
const summary = document.getElementById("summary");
const again = document.getElementById("again");
const fix = document.getElementById("fix");
const signin = document.getElementById("signin");

function render(report) {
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

const fixture = new URLSearchParams(location.search).get("fixture");
if (fixture) {
  render(JSON.parse(decodeURIComponent(fixture)));
} else if (window.guildDoctor) {
  window.guildDoctor.onReport(render);
  refresh();
} else {
  summary.textContent = "Open this window from Guild Doctor.";
}
