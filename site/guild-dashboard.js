// Search only the rendered history. No query or open-draft state leaves the tab.
const owner = document.querySelector(".worker-dashboard") !== null;
const shortcut = { "in-review": "review", "open-claims": "active", rejected: "closed", drafts: "drafts", disagreements: "disagreements" };
const page = 10;
let filter = "all";
let limit = page;
let matches = [];
let history, buttons, items, search, worker, finding, empty, more, none;
function bindHistory() {
  history = document.querySelector("#work-history");
  buttons = [...history.querySelectorAll("[data-filter]")];
  items = [...history.querySelectorAll(".work-item")];
  search = document.getElementById("work-search");
  worker = document.getElementById("worker-filter");
  finding = document.getElementById("finding-filter");
  empty = document.getElementById("work-empty");
  more = document.getElementById("show-more");
  none = {
    active: "No active assignments.",
    drafts: "No private drafts saved yet.",
    review: "Nothing is in review.",
    disagreements: "No score gaps of 15 points or more.",
    closed: "No closed assignments yet.",
    all: empty.textContent,
  };
  history.querySelector(".history-tools").hidden = false;
  for (const button of buttons) button.addEventListener("click", () => {
    filter = button.dataset.filter;
    resetPage();
  });
  search.addEventListener("input", resetPage);
  finding.addEventListener("change", resetPage);
  worker?.addEventListener("change", resetPage);
  for (const button of document.querySelectorAll("[data-pick-worker]")) {
    button.hidden = false;
    button.addEventListener("click", () => {
      worker.value = button.dataset.pickWorker;
      finding.value = "";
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
  const terms = query.match(/"[^"]+"|\S+/g)?.map(term => term.replace(/^"|"$/g, "")) || [];
  const selected = worker?.value;
  const selectedFinding = finding.value;
  const feedbackCounts = new Map();
  function matchesSearch(item) {
    if (selected && item.dataset.worker !== selected) return false;
    if (!terms.length) return true;
    const text = (item.id + " " + item.textContent).toLowerCase();
    return terms.every(term => text.includes(term));
  }
  const counts = { all: 0, active: 0, drafts: 0, review: 0, closed: 0, disagreements: 0 };
  matches = [];
  for (const item of items) {
    const draft = item.hasAttribute("data-draft");
    const disagreement = item.hasAttribute("data-disagreement");
    const group = filter === "all" || item.dataset.group === filter
      || (filter === "drafts" && draft) || (filter === "disagreements" && disagreement);
    const found = matchesSearch(item);
    const tags = item.dataset.findings?.split(" ") || [];
    if (group && found) {
      for (const tag of tags) feedbackCounts.set(tag, (feedbackCounts.get(tag) || 0) + 1);
    }
    const relevant = found && (!selectedFinding || tags.includes(selectedFinding));
    if (relevant) {
      counts.all++;
      counts[item.dataset.group]++;
      if (draft) counts.drafts++;
      if (disagreement) counts.disagreements++;
    }
    if (relevant && group) {
      matches.push(item);
      item.hidden = matches.length > limit;
    } else item.hidden = true;
  }
  let hasFeedback = false;
  for (const option of finding.querySelectorAll("[data-label]")) {
    const count = feedbackCounts.get(option.value) || 0;
    option.textContent = option.dataset.label + " (" + count + ")";
    if (count) hasFeedback = true;
  }
  finding.parentElement.hidden = !hasFeedback && !selectedFinding;
  const receipts = document.getElementById("sat-receipts");
  let receiptCount = 0;
  if (receipts) {
    for (const row of receipts.querySelectorAll(".benchmark")) {
      row.hidden = filter !== "all" || Boolean(selectedFinding) || !matchesSearch(row);
      if (!row.hidden) receiptCount++;
    }
    receipts.hidden = !receiptCount;
    if (query && receiptCount && !matches.length) receipts.open = true;
    receipts.querySelector("summary span").textContent = receiptCount;
  }
  for (const button of buttons) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    button.querySelector("span").textContent = counts[button.dataset.filter];
  }
  empty.hidden = matches.length > 0 || receiptCount > 0;
  empty.textContent = terms.length || selected || selectedFinding ? "No matching work. Try a different search or filter." : none[filter];
  more.hidden = matches.length <= limit;
  more.textContent = "Show " + Math.min(page, Math.max(0, matches.length - limit)) + " more";
}

function resetPage() {
  limit = page;
  const key = Object.keys(shortcut).find(key => shortcut[key] === filter);
  const hash = key ? "#" + key : worker?.selectedOptions[0]?.hasAttribute("data-railway") ? "#railway" : "";
  if (worker) document.getElementById("railway-unavailable").hidden = true;
  if (location.hash !== hash) window.history.replaceState(null, "", location.pathname + location.search + hash);
  display();
}

function selectRailway() {
  const account = worker.querySelector("option[data-railway]");
  worker.value = account?.value || "";
  document.getElementById("railway-unavailable").hidden = Boolean(account);
}

function followReceipt() {
  const id = location.hash.slice(1);
  const target = document.getElementById(id);
  const entry = target?.closest("details");
  if ((owner && id === "railway") || Object.hasOwn(shortcut, id) || items.includes(entry) || entry?.matches(".benchmark")) {
    filter = shortcut[id] || "all";
    search.value = "";
    finding.value = "";
    if (worker && id === "railway") selectRailway();
    else if (worker) {
      worker.value = "";
      document.getElementById("railway-unavailable").hidden = true;
    }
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
  for (const hold of document.querySelectorAll("[data-draft-wait]")) {
    if (Number(hold.dataset.draftWait) > Date.now()) continue;
    hold.textContent = "The scheduled pause ended. Check for a new poll.";
    hold.removeAttribute("data-draft-wait");
  }
  for (const time of document.querySelectorAll("time[data-poll]")) {
    const minutes = Math.floor((Date.now() - Number(time.dataset.poll)) / 60000);
    const fresh = minutes >= 0 && minutes < 15;
    if (fresh) recent++;
    time.textContent = minutes < 1 ? "just now" : minutes < 60 ? minutes + " min ago"
      : minutes < 1440 ? Math.floor(minutes / 60) + " hr ago" : time.title;
    const checkin = time.closest(".checkin");
    if (checkin) checkin.dataset.recent = String(fresh);
    const monitor = time.closest(".worker-monitor");
    const badge = monitor?.querySelector("[data-monitor]");
    if (badge && badge.dataset.monitor !== "active" && !monitor.querySelector("[data-draft-wait]")) {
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

// Preserve the local search and open rows only within the same account.
const refreshId = owner ? "refresh-workers" : "refresh-activity";
async function refreshDashboard(event) {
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
    const main = doc.querySelector(".dashboard #main");
    if (!main?.querySelector("#" + refreshId)) throw new Error();
    const view = document.getElementById("pace").dataset.view;
    if (!owner && (!view || main.querySelector("#pace")?.dataset.view !== view
        || doc.querySelector(".initials")?.title !== document.querySelector(".initials")?.title)) {
      location.assign(route);
      return;
    }
    const selected = worker?.value;
    const selectedFinding = finding.value;
    const query = search.value;
    const open = [...history.querySelectorAll("details[open][id]")].map(row => row.id);
    document.getElementById("main").replaceWith(main);
    bindHistory();
    search.value = query;
    if (worker && location.hash === "#railway") selectRailway();
    else if (worker) worker.value = selected;
    finding.value = selectedFinding;
    for (const id of open) {
      const row = document.getElementById(id);
      if (!row) continue;
      row.open = true;
      limit = Math.max(limit, items.indexOf(row) + 1);
    }
    display();
    updateTimes();
    changed = false;
    const next = document.getElementById(refreshId);
    next.addEventListener("click", refreshDashboard);
    (owner ? next : search).focus({ preventScroll: true });
  } catch {
    link.ariaBusy = "false";
    link.textContent = "Reload dashboard";
    link.removeEventListener("click", refreshDashboard);
  }
}

bindHistory();
display();
updateTimes();
window.addEventListener("hashchange", followReceipt);
// The current shortcut also clears any narrower search or worker selection.
document.addEventListener("click", event => {
  const href = event.target.closest("a")?.getAttribute("href");
  if (href && href === location.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey) followReceipt();
});
followReceipt();
document.getElementById(refreshId).addEventListener("click", refreshDashboard);
setInterval(checkActivity, 60000);
document.addEventListener("visibilitychange", checkActivity);
window.addEventListener("focus", checkActivity);
