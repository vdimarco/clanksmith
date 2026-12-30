// The job board is account-scoped and lives only in this window. Checking a
// listing never calls the worker or claims the job.
const jobView = (() => {
  const el = id => document.getElementById(id);
  const api = window.guildDoctor;
  const root = el("jobs");
  const query = el("job-query");
  const dialog = el("job-dialog");
  const pages = { active: 0, open: 0 };
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const label = item => item.rework ? "Revision requested" : item.awaitingPickup ? "Waiting for worker pickup" : item.automatic == null ? "In progress"
    : item.automatic ? "Worker assignment" : "Manual claim";
  const skills = item => item.skills.map(tag => tag[0].toUpperCase() + tag.slice(1)).join(" · ");
  const arrivals = el("new-jobs");
  const pageSize = el("job-size");
  const filters = [...el("job-filters").querySelectorAll("button")];
  const worker = el("job-start");
  const manual = el("job-manual");
  const done = el("job-done");
  let filter = "all";
  let starting, confirmation, accountId;
  const state = item => item.workerReady === true ? "ready" : item.workerReady === false ? "blocked" : "unknown";
  const status = item => ({ ready: "Worker-ready", blocked: "Blocked", unknown: "Readiness unknown" })[state(item)];
  let board, selected, pending, lastUpdate, capacity, legacy, initialOpen;
  const onlyNew = () => arrivals.getAttribute("aria-pressed") === "true";
  const visible = () => !root.hidden && !el("overview").hidden && !document.hidden;

  function node(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }

  function countdown(time) {
    const left = Number(time.dataset.expires) - Date.now();
    const minutes = Math.ceil(left / 60000);
    const hours = Math.floor(minutes / 60);
    const parts = [hours && hours + "h", minutes % 60 && minutes % 60 + "m"];
    time.dataset.soon = left <= 6 * 3600000;
    time.replaceChildren(icon("clock"), left <= 0 ? "Expired" : left < 60000 ? "<1m left" : parts.filter(Boolean).join(" ") + " left");
  }

  function jobRow(item, kind) {
    const active = kind === "active";
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.className = "job-row";
    button.dataset.id = item.id;
    const text = document.createElement("span");
    text.className = "job-copy";
    text.append(node("strong", item.title));
    const sub = node("small", active ? label(item) : "");
    if (!active) {
      button.dataset.readiness = state(item);
      sub.append(node("b", status(item)));
      const context = item.blockedReason || skills(item);
      if (context) sub.append(" · " + context);
    }
    text.append(sub);
    const value = document.createElement("span");
    value.className = "job-value";
    if (active && item.expiresAt) {
      const time = document.createElement("time");
      time.dataset.expires = item.expiresAt;
      time.dateTime = new Date(item.expiresAt).toISOString();
      time.title = "Due " + date.format(item.expiresAt);
      countdown(time);
      value.append(time);
    } else if (!active) value.textContent = item.payLine;
    const glyph = active ? item.rework ? "paper" : item.automatic ? "monitor" : "account"
      : item.skills.includes("security") ? "shield" : item.skills.includes("code") ? "code" : "paper";
    const tone = item.rework ? "warn" : glyph === "paper" || glyph === "shield" ? "neutral" : "ok";
    const action = !active && (item.workerReady || item.manualAllowed)
      ? node("span", item.workerReady ? "Start job" : "Claim job") : icon("chevron");
    if (action.tagName === "SPAN") action.className = "job-cta";
    button.append(indicator(glyph, tone), text, value, action);
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => details(kind, item));
    row.append(button);
    return row;
  }

  function details(kind, item) {
    if (!dialog.open) {
      el("job-error").textContent = el("jobs-error").textContent = "";
      confirmation = undefined;
    }
    selected = { kind, id: item.id };
    el("job-name").textContent = item.title;
    el("job-summary").textContent = item.summary || "";
    el("job-result").textContent = confirmation || "";
    el("job-blocked").textContent = "";
    manual.hidden = kind !== "open" || item.manualAllowed !== true;
    worker.hidden = kind !== "open" || item.workerReady !== true;
    done.hidden = !confirmation;
    manual.className = worker.hidden ? "primary" : "outline";
    const facts = el("job-facts");
    facts.replaceChildren();
    function fact(name, value) {
      if (value) facts.append(node("dt", name), node("dd", value));
    }
    const active = kind === "active";
    if (active) {
      fact("Status", label(item));
      if (item.claimedAt) fact("Claimed", date.format(item.claimedAt));
      fact("Due", item.expiresAt ? date.format(item.expiresAt) : "No deadline listed");
      el("job-next").textContent = item.rework ? "Check the reviewer’s notes in Work history before revising this job."
        : item.awaitingPickup ? "Your paired worker will pick up this job on its next check."
        : item.mode === "manual" ? "You’re responsible for completing this job before the deadline." : "";
    } else {
      fact("Status", status(item));
      fact("Skills", skills(item));
      fact("Listed reward", item.payLine || "Not specified");
      el("job-blocked").textContent = item.blockedReason || "";
      el("job-next").textContent = !worker.hidden
        ? "Your worker can start a private draft on its next check. This counts toward your work limits. If you claim it yourself, the deadline starts now."
        : !manual.hidden ? "You can still claim this job yourself. The deadline starts when you claim it. Your paired worker won’t pick it up."
        : state(item) === "unknown" ? "The Guild didn’t report worker availability. Refresh before starting this job." : "";
    }
    el("job-visit").querySelector("span").textContent = active ? "View assignment" : "View original listing";
    if (!dialog.open) dialog.showModal();
  }

  function busy(value) {
    worker.disabled = manual.disabled = el("job-visit").disabled = dialog.querySelector(".close").disabled = value;
    dialog.setAttribute("aria-busy", String(value));
  }

  async function start(mode) {
    if (starting || selected?.kind !== "open" || !dialog.open) return;
    const item = board?.open?.find(job => job.id === selected.id);
    if (!item || (mode === "worker" ? !item.workerReady : !item.manualAllowed)) return;
    const request = starting = {};
    pending = undefined;
    busy(true);
    el("job-result").textContent = mode === "worker" ? "Reserving for your worker…" : "Claiming job…";
    el("job-error").textContent = "";
    let result;
    try { result = await api?.startJob(item.id, mode); }
    catch { /* A lost reply is ambiguous. Never automatically issue a second start. */ }
    if (request !== starting) return;
    starting = undefined;
    busy(false);
    el("job-result").textContent = "";
    if (result?.ok) {
      // Show the receipt immediately, then reconcile with the authoritative list.
      const assigned = { id: result.claimId, title: item.title, summary: item.summary,
        expiresAt: result.expiresAt, mode: result.mode, automatic: result.mode === "worker",
        awaitingPickup: result.mode === "worker" && !result.replayed };
      board = { active: [...(board?.active || []).filter(row => row.id !== assigned.id), assigned]
        .sort((a, b) => (a.expiresAt || Infinity) - (b.expiresAt || Infinity)),
        open: board?.open?.filter(row => row.id !== item.id) ?? null };
      pages.active = Math.floor(board.active.indexOf(assigned) / 2);
      confirmation = result.replayed ? "Already in progress." : assigned.automatic ? "Job reserved for your worker." : "Job claimed. It’s now in progress.";
      details("active", assigned);
      renderBoard();
      done.focus();
    } else {
      el("job-error").textContent = result?.error || "Could not confirm the start. Check In progress before trying again.";
      manual.disabled = worker.disabled = true;
    }
    await refresh();
  }

  worker.addEventListener("click", () => start("worker"));
  manual.addEventListener("click", () => start("manual"));
  done.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (starting) event.preventDefault(); });

  async function visit(kind, id) {
    const feedback = el(dialog.open ? "job-error" : "jobs-error");
    feedback.textContent = "";
    try {
      if (await api?.openJob(kind, id)) return;
    } catch { /* Surface a local message, not an IPC error. */ }
    feedback.textContent = "Could not open the Guild. Check your sign-in and try again.";
  }
  el("work-history").addEventListener("click", () => visit("history"));
  el("browse-desk").addEventListener("click", () => visit("desk"));
  el("job-visit").addEventListener("click", () => visit(selected.kind, selected.id));
  function clearSelection() {
    if (dialog.open) return;
    selected = confirmation = undefined;
    busy(false);
    el("job-blocked").textContent = el("job-summary").textContent = el("job-result").textContent = "";
    el("job-name").textContent = el("job-next").textContent = el("job-error").textContent = "";
    el("job-facts").replaceChildren();
  }
  dialog.addEventListener("close", clearSelection);

  function list(kind, items, size) {
    const container = el(kind + "-jobs");
    const pager = el(kind + "-pager");
    const total = items.length;
    const last = Math.max(0, Math.ceil(total / size) - 1);
    const page = pages[kind] = Math.min(last, Math.max(0, pages[kind]));
    const start = page * size;
    const focus = container.contains(document.activeElement) && document.activeElement.dataset.id;
    container.replaceChildren(...items.slice(start, start + size).map(item => jobRow(item, kind)));
    if (focus) {
      const buttons = Array.from(container.querySelectorAll("button"));
      (buttons.find(button => button.dataset.id === focus) || buttons[0])?.focus({ preventScroll: true });
    }
    const sizeChoice = kind === "open" && (total > 10 || size > 3);
    pager.hidden = !total || (!last && !sizeChoice);
    if (kind === "open") el("jobs-per-page").hidden = !sizeChoice;
    pager.querySelector("span").textContent = (start + 1) + "–" + Math.min(start + size, total) + " of " + total;
    const [prev, next] = pager.querySelectorAll("button");
    prev.disabled = !page;
    next.disabled = page === last;
  }

  function drawActive() {
    const active = board?.active || [];
    const count = legacy || !board ? Math.max(capacity?.activeClaims || 0, active.length) : active.length;
    el("active-total").textContent = board || capacity ? count : "–";
    el("active-note").textContent = !board && pending ? "Checking your assignments…" :
      count > active.length ? "See Work history for " + (count - active.length) + (count - active.length === 1 ? " more assignment." : " more assignments.") :
      !board ? "Could not load assignments. Try Check now." :
      !count ? "No jobs in progress. Your next assignment will appear here." : "";
    list("active", active, 2);
    if (capacity && board) {
      el("active-count").textContent = count;
      if (capacity.set && Number.isInteger(capacity.maxConcurrent)) el("slots").textContent = Math.max(0, capacity.maxConcurrent - count);
    }
  }

  function drawOpen() {
    const open = board?.open;
    // A session starts with the first successful catalog. Keep only the IDs
    // in memory, so returning from the tray highlights newly available jobs.
    if (!initialOpen && open) initialOpen = new Set(open.map(item => item.id));
    const added = (open || []).filter(item => !initialOpen.has(item.id));
    arrivals.hidden = !added.length;
    arrivals.textContent = added.length + " new";
    if (!added.length) arrivals.setAttribute("aria-pressed", "false");
    const pool = onlyNew() ? added : open || [];
    const term = query.value.trim().toLowerCase();
    const matched = pool.filter(item => !term || [item.title, ...item.skills, item.blockedReason].join(" ").toLowerCase().includes(term));
    const results = matched.filter(item => filter === "all" || state(item) === filter);
    for (const button of filters) {
      const name = button.dataset.filter;
      button.setAttribute("aria-pressed", String(filter === name));
      if (name !== "all") button.querySelector("span").textContent = matched.filter(item => state(item) === name).length;
    }
    el("job-filters").hidden = !open?.length;
    const unknown = open?.some(item => state(item) === "unknown");
    el("job-compatibility").hidden = !unknown;
    el("job-compatibility").textContent = unknown ? "The Guild hasn’t confirmed readiness for every listing. Those jobs are shown under All." : "";
    el("open-total").textContent = open ? matched.length : "–";
    el("job-search").hidden = !open?.length;
    el("open-message").hidden = Boolean(results.length);
    el("open-note").textContent = !open ? pending ? "Loading open jobs…" : "The job list is unavailable. Try Check now."
      : !open.length ? "No open jobs right now. Doctor will check again automatically."
      : results.length ? "" : term || onlyNew() ? "No jobs match your filters."
      : filter === "ready" ? "No jobs are ready for your worker. Select Blocked to see why."
      : "No jobs are blocked for your worker.";
    el("clear-search").hidden = !open?.length || Boolean(results.length);
    el("browse-desk").hidden = Boolean(open || pending);
    list("open", results, Number(pageSize.value));
  }

  function renderBoard() {
    drawActive();
    drawOpen();
    if (dialog.open && !starting) {
      const item = board?.[selected.kind]?.find(row => row.id === selected.id);
      if (item) {
        manual.disabled = worker.disabled = false;
        details(selected.kind, item);
      } else if (!board || (selected.kind === "open" && !board.open)) {
        manual.disabled = worker.disabled = true;
        if (!confirmation && !el("job-error").textContent) el("job-error").textContent = "Could not refresh this job. Use Check now to retry.";
      } else {
        el("jobs-error").textContent = el("job-error").textContent || "That job is no longer in the current list.";
        dialog.close();
      }
    }
  }

  for (const kind of ["active", "open"]) {
    const buttons = el(kind + "-pager").querySelectorAll("button");
    buttons.forEach((button, index) => button.addEventListener("click", () => {
      pages[kind] += index ? 1 : -1;
      if (kind === "open") drawOpen();
      else drawActive();
      if (button.disabled) buttons[1 - index].focus({ preventScroll: true });
    }));
  }
  function firstPage() {
    pages.open = 0;
    drawOpen();
  }
  for (const button of filters) button.addEventListener("click", () => {
    filter = button.dataset.filter;
    firstPage();
  });
  arrivals.addEventListener("click", () => {
    arrivals.setAttribute("aria-pressed", String(!onlyNew()));
    firstPage();
  });
  pageSize.addEventListener("change", firstPage);
  query.addEventListener("input", firstPage);
  el("clear-search").addEventListener("click", () => {
    query.value = "";
    filter = "all";
    arrivals.setAttribute("aria-pressed", "false");
    firstPage();
    query.focus();
  });

  async function refresh() {
    if (starting || pending || !api) return;
    if (!visible()) { lastUpdate = 0; return; }
    const request = pending = {};
    if (!board) renderBoard();
    const next = await api.jobs().catch(() => undefined);
    if (pending !== request) return; // A newer report or sign-out superseded this request.
    pending = undefined;
    lastUpdate = Date.now();
    // A confirmed receipt still belongs in progress if the follow-up
    // read failed. Hide stale listings until the next successful read.
    const keepReceipt = !next && confirmation && board;
    board = keepReceipt ? { active: board.active, open: null } : next;
    el("jobs-error").textContent = keepReceipt ? "Job started. Use Check now to refresh the list." : "";
    renderBoard();
  }

  function update(report, changed) {
    pending = undefined;
    root.hidden = !report;
    changed = changed || accountId !== report?.accountId;
    accountId = report?.accountId;
    if (!report || changed) {
      starting = undefined;
      filter = "all";
      dialog.close();
      clearSelection();
      initialOpen = undefined;
      arrivals.setAttribute("aria-pressed", "false");
      query.value = el("jobs-error").textContent = "";
      pages.active = pages.open = 0;
    }
    legacy = !report?.jobBoard;
    if (!report || changed || !legacy) board = report?.jobBoard;
    capacity = report?.capacity;
    lastUpdate = legacy ? 0 : Date.now();
    if (report && legacy && visible() && api) refresh();
    else renderBoard();
  }

  function tick() {
    if (!visible() || starting) return;
    const now = Date.now();
    if (board?.active.some(item => item.expiresAt && item.expiresAt <= now)) {
      board = { ...board, active: board.active.filter(item => !item.expiresAt || item.expiresAt > now) };
      renderBoard();
      refresh();
    } else {
      for (const time of root.querySelectorAll("time")) countdown(time);
      if (now - lastUpdate >= 120000) refresh();
    }
  }
  return { update, tick, refresh };
})();
