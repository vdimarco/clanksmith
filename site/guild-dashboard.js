// Search only the rendered history. No query or open-draft state leaves the tab.
const owner = document.querySelector(".worker-dashboard") !== null;
const shortcut = { "in-review": "review", "open-claims": "active", rejected: "closed", drafts: "drafts", disagreements: "disagreements" };
const page = 10;
let filter = "all";
let limit = page;
let matches = [];
let history, buttons, items, search, worker, empty, more, none;
function bindHistory() {
  history = document.querySelector("#work-history");
  buttons = [...history.querySelectorAll("[data-filter]")];
  items = [...history.querySelectorAll(".work-item")];
  search = document.getElementById("work-search");
  worker = document.getElementById("worker-filter");
  empty = document.getElementById("work-empty");
  more = document.getElementById("show-more");
  none = {
    active: "No active assignments.",
    drafts: "No private drafts saved yet.",
    review: "Nothing is in review.",
    disagreements: "No score disagreements.",
    closed: "No closed assignments yet.",
    all: empty.textContent,
  };
  history.querySelector(".history-tools").hidden = false;
  for (const button of buttons) button.addEventListener("click", () => {
    filter = button.dataset.filter;
    resetPage();
  });
  search.addEventListener("input", resetPage);
  worker?.addEventListener("change", resetPage);
  for (const button of document.querySelectorAll("[data-pick-worker]")) {
    button.hidden = false;
    button.addEventListener("click", () => {
      worker.value = button.dataset.pickWorker;
      search.value = "";
      filter = "all";
      resetPage();
      worker.focus({ preventScroll: true });
      history.scrollIntoView({ block: "start" });
    });
  }
  more.addEventListener("click", () => {
    const first = matches[limit];
    limit += page;
    display();
    first?.querySelector("summary").focus();
  });
}

function display() {
  const query = search.value.trim().toLowerCase();
  const selected = worker?.value;
  const counts = { all: 0, active: 0, drafts: 0, review: 0, closed: 0, disagreements: 0 };
  matches = [];
  for (const item of items) {
    const draft = item.hasAttribute("data-draft");
    const disagreement = item.hasAttribute("data-disagreement");
    const relevant = (!selected || item.dataset.worker === selected)
      && (!query || item.textContent.toLowerCase().includes(query) || item.id.toLowerCase().includes(query));
    if (relevant) {
      counts.all++;
      counts[item.dataset.group]++;
      if (draft) counts.drafts++;
      if (disagreement) counts.disagreements++;
    }
    const group = filter === "all" || item.dataset.group === filter
      || (filter === "drafts" && draft) || (filter === "disagreements" && disagreement);
    if (relevant && group) {
      matches.push(item);
      item.hidden = matches.length > limit;
    } else item.hidden = true;
  }
  const receipts = document.getElementById("sat-receipts");
  if (receipts && owner) {
    let visible = 0;
    for (const row of receipts.querySelectorAll(".benchmark")) {
      row.hidden = Boolean(selected && row.dataset.worker !== selected);
      if (!row.hidden) visible++;
    }
    receipts.hidden = !visible;
    receipts.querySelector("summary span").textContent = visible;
  }
  for (const button of buttons) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    button.querySelector("span").textContent = counts[button.dataset.filter];
  }
  empty.hidden = matches.length > 0;
  empty.textContent = query || selected ? "No matching work. Try a different search or filter." : none[filter];
  more.hidden = matches.length <= limit;
  more.textContent = "Show " + Math.min(page, Math.max(0, matches.length - limit)) + " more";
}

function resetPage() {
  limit = page;
  const key = Object.keys(shortcut).find(key => shortcut[key] === filter);
  const hash = key ? "#" + key : "";
  if (location.hash !== hash) window.history.replaceState(null, "", location.pathname + location.search + hash);
  display();
}

function followReceipt() {
  const id = location.hash.slice(1);
  const target = document.getElementById(id);
  const entry = target?.closest("details");
  if (Object.hasOwn(shortcut, id) || items.includes(entry) || entry?.matches(".benchmark")) {
    filter = shortcut[id] || "all";
    search.value = "";
    if (worker) worker.value = "";
    limit = Math.max(page, items.indexOf(entry) + 1);
    display();
    if (!entry) history.scrollIntoView({ block: "start" });
  }
  if (!entry) return;
  for (let ancestor = entry; ancestor; ancestor = ancestor.parentElement?.closest("details")) ancestor.open = true;
  if (entry.matches(".work-item, .benchmark")) entry.querySelector("summary").focus({ preventScroll: true });
  entry.scrollIntoView({ block: "start" });
}

function updateTimes() {
  let recent = 0;
  for (const time of document.querySelectorAll("time[data-poll]")) {
    const minutes = Math.floor((Date.now() - Number(time.dataset.poll)) / 60000);
    const fresh = minutes >= 0 && minutes < 15;
    if (fresh) recent++;
    time.textContent = minutes < 1 ? "just now" : minutes < 60 ? minutes + " min ago"
      : minutes < 1440 ? Math.floor(minutes / 60) + " hr ago" : time.title;
    const checkin = time.closest(".checkin");
    if (checkin) checkin.dataset.recent = String(fresh);
    const badge = time.closest(".worker-monitor")?.querySelector("[data-monitor]");
    if (badge && badge.dataset.monitor !== "active") {
      badge.dataset.monitor = fresh ? "recent" : "idle";
      badge.textContent = fresh ? "Monitoring" : "No active work";
    }
  }
  const total = document.getElementById("recent-polls");
  if (total) total.textContent = recent;
}

const route = owner ? "/guild/admin/workers" : "/guild/dashboard";
const options = { mode: "same-origin", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" };
let checking = false;
let changed = false;
async function checkActivity() {
  if (document.hidden) return;
  updateTimes();
  const snapshot = document.getElementById("pace")?.dataset.activity;
  if (checking || changed || !snapshot) return;
  checking = true;
  try {
    const response = await fetch(route + "/activity", { ...options, signal: AbortSignal.timeout(10000) });
    if (!response.ok) return;
    const latest = (await response.json()).snapshot;
    if (typeof latest === "string" && latest && latest !== snapshot && document.getElementById("pace").dataset.activity === snapshot) {
      changed = true;
      if (owner) document.getElementById("refresh-workers").textContent = "New activity · Refresh";
      else document.getElementById("refresh-activity").hidden = false;
    }
  } catch { /* Leave the current view in place and check again next minute. */ }
  finally { checking = false; }
}

// Refresh the owner's snapshot on demand, keeping
// current filters and open claims in memory even as new claims arrive.
async function refreshWorkers(event) {
  if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const link = event.currentTarget;
  if (link.ariaBusy === "true") return;
  link.ariaBusy = "true";
  link.textContent = "Refreshing…";
  try {
    const response = await fetch(route, { ...options, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error();
    const doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const main = doc.querySelector(".worker-dashboard #main");
    if (!main?.querySelector("#refresh-workers")) throw new Error();
    const selected = worker.value;
    const query = search.value;
    const open = [...history.querySelectorAll("details[open][id]")].map(row => row.id);
    document.getElementById("main").replaceWith(main);
    bindHistory();
    search.value = query;
    worker.value = selected;
    for (const id of open) {
      const row = document.getElementById(id);
      if (!row) continue;
      row.open = true;
      limit = Math.max(limit, items.indexOf(row) + 1);
    }
    display();
    updateTimes();
    changed = false;
    const next = document.getElementById("refresh-workers");
    next.addEventListener("click", refreshWorkers);
    next.focus({ preventScroll: true });
  } catch {
    link.ariaBusy = "false";
    link.textContent = "Reload worker dashboard";
    link.removeEventListener("click", refreshWorkers);
  }
}

bindHistory();
display();
updateTimes();
window.addEventListener("hashchange", followReceipt);
// The current shortcut also clears any narrower search or worker selection.
document.addEventListener("click", event => {
  const href = event.target.closest("a")?.getAttribute("href");
  if (href === location.hash && Object.hasOwn(shortcut, href.slice(1))) followReceipt();
});
followReceipt();
if (owner) document.getElementById("refresh-workers").addEventListener("click", refreshWorkers);
else document.getElementById("refresh-activity").addEventListener("click", event => {
  if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (Object.hasOwn(shortcut, location.hash.slice(1))) {
    event.preventDefault();
    location.reload();
  }
});
setInterval(checkActivity, 60000);
document.addEventListener("visibilitychange", checkActivity);
window.addEventListener("focus", checkActivity);
