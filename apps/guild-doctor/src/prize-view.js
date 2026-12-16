// All plan text stays in this window. A local review records only a digest
// of the task. A change to the goal, next step or evidence reopens it.
const prizeView = (() => {
  const el = id => document.getElementById(id);
  const api = window.guildDoctor;
  const dialog = el("prize-review");
  const projects = el("prize-projects");
  let current;
  let pending;
  let previous;
  let latest;
  let visited = false;
  let connected = false;
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function button(label, glyph, action, style = "link") {
    const node = make("button", style, label);
    if (glyph) node.append(icon(glyph));
    node.addEventListener("click", action);
    return node;
  }
  function dated(s) {
    return s ? new Date(s + "T00:00:00").toLocaleDateString(undefined, {month:"short", day:"numeric", year:"numeric"}) : "";
  }
  async function open(id, target) {
    const feedback = el(dialog.open ? "review-help" : "atlas-alert");
    try {
      // A board can stop between polls. Confirm the local destination is
      // still available before asking the browser to open it.
      if (target === "plan") {
        await refresh();
        if (!connected || el("prizes").hidden || (id !== "board" && !latest?.some(plan => plan.id === id))) return;
      }
      if (await api?.openPrize(id, target)) return;
    } catch { /* Don't forward system errors into the window. */ }
    feedback.textContent = "Could not open this local page. Check that Prize Atlas is running.";
  }
  const reviewKey = p => "prize-reviewed-" + p.id;
  async function task(p) {
    const data = new TextEncoder().encode(JSON.stringify(p));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const fingerprint = Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
    let reviewed = false;
    try { reviewed = localStorage.getItem(reviewKey(p)) === fingerprint; } catch { /* Read-only profile. */ }
    return { ...p, fingerprint, acknowledged: reviewed };
  }
  function card(p) {
    const item = make("article", "card project");
    item.dataset.project = p.id;
    const heading = make("div", "project-heading");
    const title = make("div");
    title.append(make("h3", "", p.title), make("small", "", p.id === "first-letters" ? "First Letters" : "Periodicity"));
    const art = make("div", "project-art");
    art.setAttribute("aria-hidden", "true");
    heading.append(art, title);
    const score = make("div", "line project-progress");
    const done = p.milestones.filter(m => m.done).length;
    const n = p.milestones.length;
    score.append(make("span", "", "Plan milestones"), make("b", "", n ? done + " of " + n : "None set"));
    item.append(heading, score);
    if (n) {
      const meter = make("progress");
      meter.max = n;
      meter.value = done;
      meter.setAttribute("aria-label", p.title + " milestones complete");
      item.append(meter);
    }
    const review = make("div", "line project-label");
    review.append(make("b", "", "Latest finding"), make("time", "", dated(p.reviewed)));
    item.append(review, make("p", "project-copy", p.summary || "No finding recorded yet."));
    const next = make("div", "project-next");
    const label = make("div", "line project-label");
    label.append(make("b", "", "Next task"));
    if (p.acknowledged) {
      const reviewed = make("span", "reviewed", "Reviewed");
      reviewed.prepend(icon("ok"));
      label.append(reviewed);
    }
    next.append(label, make("p", "project-copy", p.next || p.goal || "Choose a next step in Prize Atlas."));
    const controls = make("div", "line project-actions");
    const reviewTask = button(p.acknowledged ? "View task" : "Review task", "arrow", () => reviewProject(p), "primary");
    reviewTask.setAttribute("aria-label", reviewTask.textContent + " for " + p.title);
    const plan = button("Open plan", "external", () => open(p.id, "plan"));
    plan.setAttribute("aria-label", "Open plan for " + p.title);
    controls.append(reviewTask, plan);
    item.append(next, controls);
    return item;
  }
  function populate() {
    projects.replaceChildren(...latest.map(card));
  }
  function reviewProject(p) {
    current = p;
    el("prize-review-title").textContent = p.title;
    const detail = el("prize-detail");
    detail.replaceChildren();
    function section(name, value) {
      if (value) detail.append(make("b", "detail-label", name), make("p", "", value));
    }
    section("Research goal", p.goal);
    section("Next task", p.next);
    const remaining = p.milestones.filter(m => !m.done);
    if (remaining.length) {
      const list = make("ol", "project-steps");
      for (const m of remaining) list.append(make("li", "", m.text));
      detail.append(make("b", "detail-label", "Remaining milestones"), list);
    }
    const history = make("details", "project-history");
    history.append(make("summary", "", "Recent findings"));
    for (const result of p.progress) {
      history.append(make("b", "detail-label", [dated(result.date), result.title].filter(Boolean).join(" · ")),
        make("p", "", result.text));
    }
    if (p.progress.length) detail.append(history);
    else section("Latest finding", p.summary);
    el("prize-report").hidden = !p.report;
    el("prize-mark").textContent = p.acknowledged ? "Undo review" : "Mark reviewed";
    el("review-help").textContent = "This marks your review in Doctor only. The research stays open in Prize Atlas.";
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  el("prize-mark").addEventListener("click", () => {
    try {
      if (current.acknowledged) localStorage.removeItem(reviewKey(current));
      else localStorage.setItem(reviewKey(current), current.fingerprint);
    } catch {
      el("review-help").textContent = "Doctor could not save your review on this computer.";
      return;
    }
    current.acknowledged = !current.acknowledged;
    const i = latest.indexOf(current);
    dialog.close();
    populate();
    projects.children[i]?.querySelector("button")?.focus({ preventScroll: true });
  });
  dialog.addEventListener("close", () => { current = undefined; checkVisible(); });
  el("atlas-connect").addEventListener("click", () => refresh());
  el("atlas-board").addEventListener("click", () => open("board", "plan"));
  el("prize-report").addEventListener("click", () => open(current.id, "report"));

  function boardStatus(available, note, detail = "") {
    connected = available;
    const status = el("atlas-status");
    status.dataset.connected = String(available);
    status.textContent = note;
    el("atlas-alert").textContent = detail;
    el("atlas-connect").hidden = available;
    el("atlas-board").hidden = el("atlas-privacy").hidden = !available;
  }
  function unavailable(manual, invalid = false) {
    const note = invalid ? "Check that your local board has readable plans, then try again."
      : manual || connected ? "Start Prize Atlas on this computer and check again to review local plans."
      : "Optional. Guild projects work without a local board.";
    boardStatus(false, note);
    previous = latest = undefined;
    projects.replaceChildren();
  }
  async function load(manual) {
    const state = await api.prizeAtlas();
    if (dialog.open) return;
    if (state.status !== "connected") return unavailable(manual, state.status === "invalid");
    const checked = new Date().toLocaleTimeString(undefined, { hour:"numeric", minute:"2-digit" });
    boardStatus(true, "Synced at " + checked, state.projects.length ? ""
      : "Save a First Letters or Rule 30 plan in Prize Atlas to see it here.");
    if (previous === state.revision) return;
    const updated = await Promise.all(state.projects.map(task));
    if (dialog.open) return;
    latest = updated;
    previous = state.revision;
    populate();
  }
  function refresh(manual = true) {
    if (pending || dialog.open || !api) return pending;
    projects.setAttribute("aria-busy", "true");
    el("atlas-connect").disabled = true;
    pending = load(manual).catch(() => unavailable(manual)).finally(() => {
      pending = undefined;
      projects.setAttribute("aria-busy", "false");
      el("atlas-connect").disabled = false;
      updateClock();
    });
    return pending;
  }
  // Discover an existing board on the first visit only. After a miss or
  // disconnect, wait for a manual check instead of polling an unused service.
  function visit() {
    if (visited && !connected) return;
    visited = true;
    return refresh(false);
  }
  function checkVisible() {
    if (connected && !el("prizes").hidden && !document.hidden) return refresh(false);
  }
  return { visit, refresh, checkVisible, syncing: () => connected };
})();
