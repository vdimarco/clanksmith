// No credentials or member data are persisted by this companion.
const $ = id => document.getElementById(id);
const nav = document.querySelector("nav");
const sheet = $("sheet");
const paths = {
  download: "M12 3v12m-5-5 5 5 5-5M3 16v4h18v-4",
  refresh: "M20 5v6h-6M4 19v-6h6M20 11a8 8 0 0 0-14.9-3M4 13a8 8 0 0 0 14.9 3",
  home: "M3 10 12 3l9 7v11h-6v-8H9v8H3z",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  infinity: "M12 12C8 6 6 6 4 7a5.5 5.5 0 0 0 0 10c2 1 4 1 8-5s6-6 8-5a5.5 5.5 0 0 1 0 10c-2 1-4 1-8-5z",
  folder: "M2 6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2zM10 10a1 1 0 1 0 .01 0M10 12v5m0-2q4 0 4-2M14 11a1 1 0 1 0 .01 0",
  arrow: "M3 12h18m-7-7 7 7-7 7", next: "m9 5 7 7-7 7", close: "m6 6 12 12M18 6 6 18",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6",
  pause: "M6 3h4v18H6zM14 3h4v18h-4z", play: "M6 3v18l14-9z",
  chart: "M3 13h4v8H3zM10 8h4v13h-4zM17 3h4v18h-4z",
  file: "M5 3h14v18H5zM8.5 8h7m-7 4h7m-7 4h4",
  code: "m7 7-5 5 5 5M17 7l5 5-5 5M14 4l-4 16",
  sun: "M17 12A5 5 0 1 1 7 12a5 5 0 1 1 10 0M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M20 4l-2 2M6 18l-2 2",
  external: "M13 4h7v7m0-7L9 15m0-9H4v14h14v-5",
};
function icon(key) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", paths[key]);
  if (["pause", "play", "chart"].includes(key)) {
    path.setAttribute("fill", "currentColor");
    path.setAttribute("stroke", "none");
  }
  svg.append(path);
  return svg;
}
for (const item of document.querySelectorAll("[data-icon]")) item.replaceWith(icon(item.dataset.icon));
function el(tag, text = "", className = "") {
  const item = document.createElement(tag);
  item.textContent = text;
  if (className) item.className = className;
  return item;
}
function link(label, href, primary = false) {
  const a = el("a", label, primary ? "primary" : "text-link");
  a.href = href;
  a.append(icon("external"));
  return a;
}
function button(label, handler, primary = false) {
  const b = el("button", label, primary ? "primary" : "");
  b.onclick = handler;
  return b;
}
function note(id, message = "") {
  $(id).textContent = message;
  $(id).hidden = !message;
}
function info(rows) {
  const list = el("dl");
  for (const [label, value] of rows) {
    if (!value) continue;
    const row = el("div");
    row.append(el("dt", label), el("dd", value));
    list.append(row);
  }
  return list;
}
let detailJob, retryPost;
function showSheet(title, content, actions = [], job) {
  detailJob = job;
  $("retry-update").textContent = "";
  note("retry-feedback");
  $("dialog-title").textContent = title;
  $("content").replaceChildren(...content);
  $("choices").replaceChildren(...actions);
  sheet.showModal();
  sheet.scrollTop = 0;
}
$("dismiss").onclick = () => sheet.close();
sheet.addEventListener("close", () => {
  if (sheet.open) return;
  if (detailJob && document.activeElement === document.body) {
    Array.from($("jobs").querySelectorAll("button")).find(b => b.dataset.job === detailJob.id)?.focus({preventScroll:true});
  }
  detailJob = undefined;
  $("retry-update").textContent = "";
  note("retry-feedback");
  $("content").replaceChildren();
  $("choices").replaceChildren();
  $("dialog-title").textContent = "Guild Doctor";
});

let data, read, writing = false, receivedAt = 0, checkedAt = 0, count = 15;
const selectedDay = () => /^#activity\/\d{13}$/.test(location.hash) ? Number(location.hash.slice(10)) : null;
const onActivity = () => location.hash === "#activity" || location.hash === "#activity/retries" || selectedDay() !== null;
const now = () => data.now + Math.max(0, Date.now() - receivedAt);
const day = 86400000;
const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle:"medium", timeStyle:"short"});
const date = stamp => stamp ? dateTime.format(stamp) : "";
function age(ms) {
  return ms < 60000 ? "just now" : ms < 3600000 ? Math.floor(ms / 60000) + "m ago" :
    ms < day ? Math.floor(ms / 3600000) + "h ago" : Math.floor(ms / day) + "d ago";
}
const limitText = n => n === "continuous" ? "Continuous" : n ? n + (n === 1 ? " start per day" : " starts per day") : "Pickup off";

function workerStatus() {
  const {paired, limit, lastPoll, reason, cooldownUntil, state, jobs} = data;
  if (!paired) return ["Not paired", "", "Connect a worker on your computer to start automatic pickup."];
  if (data.controls?.status === "restarting") return ["Restarting", "blue"];
  if (!limit) return ["Paused", "", data.resumeLimit ? "" : "Choose a work allowance to start pickup."];
  if (cooldownUntil > now()) return ["On hold", "orange",
    (reason === "paid_draft_pause" ? "Paid drafts paused. " : "New drafts on hold. ") + "Next check due " + date(cooldownUntil) + "."];
  if (state === "daily_limit") return ["Daily limit", "orange", "New starts reset at midnight UTC."];
  if (!lastPoll) return ["Paired", "", "Waiting for the first check-in."];
  if (now() - lastPoll >= 900000) return ["Check worker", "orange", "No recent check-in. Check that the worker is running on your computer."];
  if (jobs.some(job => job.status === "open" && job.automatic) || state === "revision") return ["Working", "green"];
  if (reason === "worker_incompatible" || state === "worker_id_required")
    return ["Check worker", "orange", "Update Guild Doctor on your computer, then restart the paired worker."];
  if (reason === "catalog_unavailable") return ["Waiting", "orange", "The job list was unavailable at the last check."];
  if (reason === "capacity_full") return ["Waiting", "orange", "All job slots are in use."];
  if (reason === "practice_pending") return ["Waiting", "orange", "Finish your practice assignment first."];
  if (state === "busy") return ["Busy", "blue", "Another worker holds the assignment."];
  if (data.retries?.requested) return ["Pickup requested", "blue", "Your retry is waiting for the next available worker check-in."];
  if (data.retries?.focusedOnly && data.retries.needsEvidence)
    return ["Waiting", "green", "Pickup is automatic. Jobs marked “Needs evidence” require an application test this worker can’t run."];
  if (reason === "no_eligible_work" || reason === "no_compatible_work")
    return ["Waiting", "green", "No eligible jobs at the last check. Pickup is automatic."];
  return ["Waiting", "green", "Checking for eligible jobs automatically."];
}
function renderWorker() {
  const {paired, railway, limit, resumeLimit, lastPoll, sourceMode} = data;
  const [state, tone, detail] = workerStatus();
  if ($("state").textContent !== state) $("state").textContent = state;
  $("state").dataset.tone = tone;
  const poll = $("poll");
  poll.textContent = !paired ? "No paired worker" : railway ? "Railway worker" : "Paired worker";
  if (lastPoll) poll.append(" · ", el("span", "Checked in " + age(now() - lastPoll)));
  $("allowance").textContent = limitText(limit || resumeLimit);
  $("sources").textContent = sourceMode === "automatic" ? "Automatic checkout"
    : sourceMode === "selected" ? "Selected checkouts" : "Checkout unconfirmed";
  $("sources").parentElement.hidden = !paired;
  note("reason", detail);
  const canChange = paired && !!(limit || resumeLimit);
  $("pace").hidden = !canChange;
  $("setup").hidden = canChange;
  $("pace").replaceChildren(icon(limit ? "pause" : "play"), limit ? "Pause pickup" : "Resume pickup");
  $("pace").disabled = writing || !!read;
  renderControls();
  $("stamp").textContent = "Updated " + age(Date.now() - receivedAt);
}
function renderControls() {
  const c = data.controls;
  const hold = data.cooldownUntil > now();
  const enabled = Boolean(c?.enabled);
  $("restart").hidden = !enabled;
  $("restart").disabled = writing || !!read || !c?.canRestart;
  $("hold-controls").hidden = !hold || !c;
  $("clear-hold").hidden = !hold || !c?.canClear;
  $("clear-hold").disabled = writing || !!read;
  $("admin-signin").hidden = !hold || !c || c.admin;
  let copy = "";
  if (enabled) {
    if (c.status === "queued") copy = "Restart requested. Waiting for an idle check-in.";
    else if (c.status === "restarting") copy = "Restart underway. Reconnecting can take about two minutes.";
    else if (c.status === "unconfirmed") copy = "Restart unconfirmed. Check the service on your computer.";
    else if (c.status === "expired") copy = "Restart request expired or the worker changed.";
    else if (c.status === "restarted" && now() - c.confirmedAt < 300000) copy = "Worker restarted " + age(now() - c.confirmedAt) + ".";
    else if (!c.available) copy = "Restart is available when the worker is idle.";
    else if (!c.online) copy = "Waiting for an idle check-in before restart.";
    if (c.retryAt > now() && !["queued", "restarting"].includes(c.status))
      copy += " Restart available " + date(c.retryAt) + ".";
  }
  note("control-status", copy);
}
function confirmControl(action) {
  const { controls, accountId } = data;
  const clear = action === "clear";
  if (!(clear ? controls?.canClear : controls?.canRestart)) return;
  const expected = { action, accountId, version: controls.version };
  const label = clear ? "Clear cooldown" : "Restart worker";
  const message = clear
    ? "Remove this worker’s Guild hold ending " + date(data.cooldownUntil) +
      ". Other limits stay in place. If the worker is asleep, restart it separately to check for work sooner."
    : "The paired worker will restart only while idle. This usually takes about two minutes. Your allowance and any cooldown stay in place.";
  showSheet(label + "?", [el("p", message), el("p", data.limit ?
    "Automatic pickup can use your agent credits under the current allowance." : "Pickup will stay paused.")],
    [button("Cancel", () => sheet.close()), button(label, () => changeSetting(expected), true)]);
}
$("restart").onclick = () => confirmControl("restart");
$("clear-hold").onclick = () => confirmControl("clear");

const dayLabel = new Intl.DateTimeFormat("en", { weekday:"short", month:"short", day:"numeric", timeZone:"UTC" });
// The API counts every start in the week, even when job history is truncated.
// Keep worker failures separate from drafts rejected in review.
function chartCounts(total, failed, rejected) {
  return { failed, rejected, other: total - failed - rejected };
}
function chart() {
  const { week, days } = data;
  const max = Math.max(1, ...week);
  const full = new Intl.DateTimeFormat("en", { weekday:"long", month:"short", day:"numeric", timeZone:"UTC" });
  const total = week.reduce((sum, n) => sum + n, 0);
  $("total").textContent = total;
  const prior = document.activeElement?.dataset.day;
  const hasCounts = days?.length === week.length && days.every(d => d.counts);
  let failures = 0, rejections = 0;
  $("bars").replaceChildren(...week.map((n, i) => {
    const start = days?.[i]?.start ?? Math.floor(data.now / day) * day - day * (6 - i);
    const label = full.format(start);
    const item = el("li"), bar = el("div", "", "bar");
    const target = button("", () => { location.hash = "activity/" + start; });
    target.dataset.day = String(start);
    target.title = label + " UTC · " + n + (n === 1 ? " start" : " starts");
    if (hasCounts) {
      const { failed, rejected } = days[i].counts;
      failures += failed;
      rejections += rejected;
      target.title += " · " + failed + " failed · " + rejected + " rejected";
      for (const [status, count] of Object.entries(chartCounts(n, failed, rejected))) {
        if (!count) continue;
        const segment = el("span", "", status);
        segment.style.flexGrow = count;
        bar.append(segment);
      }
    }
    target.setAttribute("aria-label", "Show jobs for " + target.title);
    bar.style.height = (n / max * 64) + "%";
    target.append(el("b", String(n)), bar, el("span", label.slice(0, 3)));
    item.append(target);
    return item;
  }));
  if (prior) Array.from($("bars").querySelectorAll("button")).find(b => b.dataset.day === prior)?.focus({preventScroll:true});
  const automatic = days?.reduce((sum, row) => sum + row.automatic, 0);
  note("breakdown", days ? automatic + " automatic · " + (total - automatic) + " manual" : "");
  if (hasCounts) {
    const legend = el("span", "", "legend");
    for (const [status, count] of Object.entries(chartCounts(total, failures, rejections))) {
      legend.append(el("span", count + " " + status, status));
    }
    $("breakdown").prepend(legend);
  }
  $("chart-title").nextElementSibling.textContent = "7 days · Select a day";
}

function showSummary() {
  const area = $("day-summary");
  area.replaceChildren();
  const selected = data.days?.find(row => row.start === data.selectedDay);
  area.hidden = !onActivity() || !selected;
  if (area.hidden) return;
  const header = el("div", "", "summary-heading");
  const reset = el("a", "All dates", "text-link");
  reset.href = "#activity";
  header.append(el("h3", dayLabel.format(selected.start) + " UTC"), reset);
  const parts = selected.automatic + " automatic · " + selected.manual + " manual";
  const total = selected.automatic + selected.manual;
  area.append(header, el("p", total + (total === 1 ? " start · " : " starts · ") + parts));
  const chips = el("div", "", "outcomes");
  for (const [key, n] of Object.entries(selected.counts)) {
    if (!n) continue;
    const label = statuses[key]?.[0] || "Other";
    const chip = button(n + " " + label, () => {
      $("filter").value = $("filter").value === key ? "all" : key;
      count = 15;
      renderJobs();
    });
    chip.dataset.status = key;
    chip.dataset.tone = statuses[key]?.[1] || "";
    chips.append(chip);
  }
  area.append(chips);
}
const statuses = {
  open: ["In progress", "blue", "open"],
  submitted: ["Submitted", "light", "submitted"], pending_verification: ["In review", "blue", "submitted"],
  accepted: ["Accepted", "green", "accepted"], verified: ["Verified", "green", "accepted"],
  rejected: ["Rejected", "purple"], failed: ["Failed", "red"], released: ["Released", "orange"], expired: ["Expired", ""],
};
const jobState = job => Object.hasOwn(statuses, job.status) ? statuses[job.status] : ["Unknown", ""];
const jobMode = job => job.automatic ? "Automatic" : "Manual";
const jobTitle = job => job.title.replace(/^Proposal draft:\s*/i, "") || "Guild assignment";
const retryStates = {
  queued: "Queued", requested: "Requested", waiting: "Waiting", running: "Running", submitted: "Submitted",
  accepted: "Accepted", stopped: "Stopped", paused: "Paused", unavailable: "Unavailable", needs_evidence: "Needs evidence",
};
const testStates = {
  passed: "Passed", failed: "Failed", timeout: "Timed out", unavailable: "Unavailable",
  unverified: "Unverified", skipped: "Skipped", partial: "Partially tested",
};
const hasRetry = job => Object.hasOwn(retryStates, job.retry?.state);
const hasReport = tests => Object.hasOwn(testStates, tests?.status);
const latestTests = job => hasReport(job.retry?.tests) ? job.retry.tests : job.tests;
const hasTests = job => hasReport(latestTests(job));
// A focused check can pass without exercising the reported behavior. Keep
// failures visible even if the same run also covered only part of the issue.
const testState = t => t?.status === "passed" && (t.coverage === "partial" || t.preflight) ? "partial" : t?.status;
const canRetryNow = job => job?.status === "rejected" && ["queued", "waiting"].includes(job.retry?.state) && job.retry.canRetryNow === true &&
  typeof job.retry.version === "string" && /^[0-9a-f]{64}$/.test(job.retry.version);
const validCount = n => Number.isSafeInteger(n) && n >= 0;
function retrySummary() {
  const r = data.retries;
  const area = $("retry-summary");
  area.hidden = !r || data.selectedDay != null || ![r.queued, r.running, r.stopped].every(validCount);
  if (area.hidden) return;
  const mode = !r.enabled ? "off" : !data.limit ? "paused" : "on";
  $("retry-mode").textContent = "Automatic retries " + mode;
  const requested = validCount(r.requested) && r.requested <= r.queued ? r.requested : 0;
  const counts = [[requested, "requested"], [r.queued - requested, "queued"], [r.running, "running"],
    [r.needsEvidence, r.needsEvidence === 1 ? "needs evidence" : "need evidence"], [r.stopped, "stopped"]];
  const list = $("retry-counts");
  list.replaceChildren();
  for (const [n, label] of counts) {
    if (!validCount(n) || !n) continue;
    if (list.childElementCount) list.append(" · ");
    list.append(el("span", n + " " + label));
  }
  if (!list.childElementCount) list.textContent = "No retries pending";
  const filtered = onActivity() && $("filter").value === "retries";
  area.href = filtered ? "#activity" : "#activity/retries";
  area.title = filtered ? "Show all jobs" : "Show retry history";
}
function testLabel(job) {
  const t = latestTests(job);
  if (testState(t) === "partial") return testStates.partial;
  const prefix = t === job.retry?.tests ? "Retry tests" : t.preflight ? "Preflight" : "Tests";
  if (t.status === "passed" && t.total > 0 && validCount(t.total) && validCount(t.passed))
    return prefix + " · " + t.passed + "/" + t.total + " passed";
  return prefix + " · " + testStates[t.status].toLowerCase();
}
function retryDetail(job) {
  const { retry } = job;
  const available = canRetryNow(job);
  const box = el("section", "", "retry-detail");
  box.tabIndex = -1;
  box.dataset.state = retry.state;
  const attempt = validCount(retry.attempt) && retry.attempt ? " " + retry.attempt : "";
  box.append(el("h3", "Retry" + attempt + " · " + retryStates[retry.state]));
  if (available) {
    const copy = el("p", "Your worker will pick this up when free. This uses the job’s one retry and counts toward your allowance.");
    copy.id = "retry-copy";
    const action = button("", () => requestRetry(job), true);
    action.id = "retry-now";
    action.setAttribute("aria-describedby", copy.id);
    action.append(icon("refresh"), el("span", "Retry now"));
    box.append(copy, action);
    if (retry.nextAt) box.append(el("p", "Or wait for automatic pickup after " + date(retry.nextAt) + ".", "retry-time"));
  } else {
    if (retry.reason) box.append(el("p", retry.reason));
    box.append(info([
      ["Eligible from", date(retry.nextAt)], ["Sent", date(retry.requestedAt)],
      ["Updated", retry.updatedAt !== retry.requestedAt && date(retry.updatedAt)],
    ]));
  }
  return box;
}
function testDetail(t, label = t.preflight ? "Preflight tests" : "Isolated tests") {
  const box = el("section", "", "test-detail");
  const state = testState(t);
  box.dataset.result = state;
  const runners = { node: "Node.js", jest: "Jest", python: "Python" };
  const result = [["total", t.total], ["passed", t.passed], ["failed", t.failed], [t.errors === 1 ? "error" : "errors", t.errors]]
    .filter(([, value]) => validCount(value)).map(([key, value]) => value + " " + key).join(" · ");
  box.append(el("h3", state === "partial" && label === "Isolated tests" ? testStates.partial : label + " · " + testStates[state]));
  if (t.summary) box.append(el("p", t.summary));
  else if (state === "partial" || state === "passed") box.append(el("p", "These checks alone cannot confirm the reported issue."));
  if (result) box.append(el("p", result, "test-counts"));
  if (t.preflight) box.append(el("p", "The worker ran these checks separately from the original draft."));
  box.append(info([
    ["Runner", Object.hasOwn(runners, t.runner) && runners[t.runner]],
    ["Commit", /^[\da-f]{40}$/i.test(t.commit) && t.commit.slice(0, 12)],
    ["Reported", date(t.at)],
  ]));
  return box;
}
function explanation(label, message) {
  const reason = el("div", "", "explanation");
  reason.append(el("strong", label), el("p", message));
  return reason;
}
function jobContent(job) {
  const details = [];
  if (hasRetry(job)) details.push(retryDetail(job));
  const retryTests = hasReport(job.retry?.tests);
  if (job.retry?.rejection) details.push(explanation("Why the retry was rejected", job.retry.rejection));
  if (retryTests) details.push(testDetail(job.retry.tests, "Retry tests"));
  if (job.explanation) {
    const heading = retryTests || job.retry?.rejection ? "Why the original draft was rejected" : "Why it was rejected";
    details.push(explanation(job.status === "rejected" ? heading : "What happened", job.explanation));
  }
  if (hasReport(job.tests)) details.push(testDetail(job.tests, retryTests && !job.tests.preflight ? "Original tests" : undefined));
  return [...details, info([
    [hasRetry(job) ? "Draft status" : "Status", jobState(job)[0]],
    ["Pickup", jobMode(job)], ["Started", date(job.claimedAt)],
    ["Submitted", date(job.submittedAt)], ["Reviewed", date(job.reviewedAt)],
    ["Review score", Number.isFinite(job.score) ? job.score + " / 100" : ""], ["Due", job.status === "open" && date(job.expiresAt)],
  ])];
}
function jobDetails(job) {
  showSheet(jobTitle(job), jobContent(job), [
    button("Done", () => sheet.close()), link("View in Guild", "/guild/dashboard#claim-" + encodeURIComponent(job.id), true),
  ], job);
  retryBusy();
}
function refreshDetail() {
  if (!sheet.open || !detailJob) return;
  const job = data.jobs.find(j => j.id === detailJob.id);
  if (!job) return sheet.close();
  if (JSON.stringify(job) === JSON.stringify(detailJob)) return;
  const top = sheet.scrollTop;
  const focused = document.activeElement;
  const inside = $("content").contains(focused);
  const changed = job.retry?.state !== detailJob.retry?.state || testState(latestTests(job)) !== testState(latestTests(detailJob));
  detailJob = job;
  $("dialog-title").textContent = jobTitle(job);
  $("content").replaceChildren(...jobContent(job));
  if (changed) {
    note("retry-feedback");
    $("retry-update").textContent = [hasRetry(job) && "Retry " + retryStates[job.retry.state],
      hasTests(job) && testLabel(job)].filter(Boolean).join(". ");
  }
  if (inside) ((focused.id && $(focused.id)) || sheet.querySelector(".retry-detail") || $("dismiss")).focus({preventScroll:true});
  sheet.scrollTop = top;
}
function jobRow(job) {
  const [label, tone] = jobState(job);
  const name = jobTitle(job);
  const type = /chart|graph|data|report/i.test(name) ? "chart" : /copy|doc|guide|text/i.test(name) ? "file"
    : /color|contrast|theme|dark mode/i.test(name) ? "sun" : "code";
  const row = el("li"), b = button("", () => jobDetails(job));
  b.className = "job";
  b.dataset.job = job.id;
  b.setAttribute("aria-haspopup", "dialog");
  const symbol = el("span", "", "job-icon " + type), copy = el("span");
  symbol.append(icon(type));
  const stamp = Math.max(job.reviewedAt || 0, job.submittedAt || 0, job.claimedAt || 0);
  copy.append(el("strong", name), el("small", jobMode(job) + (stamp ? " · " + age(now() - stamp) : "")));
  if (hasRetry(job) || hasTests(job)) {
    const activity = el("span", "", "job-activity");
    if (hasRetry(job)) {
      const cue = job.retry.state === "needs_evidence" ? retryStates.needs_evidence :
        canRetryNow(job) ? "Retry available now" : "Retry " + retryStates[job.retry.state].toLowerCase();
      activity.append(el("span", cue, "job-retry"));
    }
    if (hasTests(job)) {
      const result = el("span", testLabel(job), "job-tests");
      result.dataset.result = testState(latestTests(job));
      activity.append(result);
    }
    copy.append(activity);
  }
  if (job.explanation && onActivity()) copy.append(el("span", job.explanation, "row-detail"));
  const tag = el("span", label, "status");
  tag.dataset.tone = tone;
  b.append(symbol, copy, tag, icon("next"));
  row.append(b);
  return row;
}
function renderJobs() {
  if (!data) return;
  const activity = onActivity();
  const filter = $("filter").value, term = $("query").value.trim().toLowerCase();
  retrySummary();
  const mode = activity ? $("sort").value : "activity";
  const jobs = data.jobs.filter(job => {
    const status = jobState(job)[2] || (Object.hasOwn(statuses, job.status) ? job.status : "other");
    const match = filter === "all" || filter === status || (filter === "retries" && hasRetry(job) && !job.retry.superseded) ||
      (filter === "needs-evidence" && job.retry?.state === "needs_evidence") ||
      (filter === "test-partial" && !job.retry?.superseded && testState(latestTests(job)) === "partial") ||
      (filter === "tests" && hasTests(job)) || (filter === "test-failed" && latestTests(job)?.status === "failed");
    return !activity || (match && [jobTitle(job), job.explanation, hasRetry(job) ? retryStates[job.retry.state] : "", job.retry?.reason,
      job.retry?.rejection, hasTests(job) ? testLabel(job) : "",
      job.tests?.status, job.tests?.summary, job.retry?.tests?.status, job.retry?.tests?.summary].join(" ").toLowerCase().includes(term));
  });
  const latest = job => Math.max(job.retry?.requestedAt || 0, job.reviewedAt || 0, job.submittedAt || 0, job.claimedAt || 0);
  const compare = {
    activity: (a, b) => latest(b) - latest(a),
    newest: (a, b) => b.claimedAt - a.claimedAt,
    oldest: (a, b) => a.claimedAt - b.claimedAt,
    title: (a, b) => jobTitle(a).localeCompare(jobTitle(b)),
    high: (a, b) => (b.score ?? -1) - (a.score ?? -1),
    low: (a, b) => (a.score ?? 101) - (b.score ?? 101),
  };
  jobs.sort(compare[mode]);
  for (const chip of $("day-summary").querySelectorAll("[data-status]"))
    chip.setAttribute("aria-pressed", String(chip.dataset.status === filter));
  const scope = data.jobCount > data.jobs.length ? " · Latest " + data.jobs.length + " of " + data.jobCount : "";
  note("matches", activity && jobs.length ? jobs.length + (jobs.length === 1 ? " job" : " jobs") + scope : "");
  const list = $("jobs"), focusId = document.activeElement?.dataset.job;
  list.replaceChildren(...jobs.slice(0, activity ? count : 4).map(jobRow));
  if (focusId) Array.from(list.querySelectorAll("button")).find(b => b.dataset.job === focusId)?.focus({preventScroll:true});
  $("more").hidden = !activity || count >= jobs.length;
  const firstCheck = !data.jobs.length && !data.jobCount && !data.selectedDay && data.paired && !data.lastPoll;
  $("clear").hidden = firstCheck || !activity || jobs.length > 0 || (!term && filter === "all");
  if (firstCheck) {
    // Never infer a different identity or look up another member. Keep the
    // visible account and the existing, verified sign-in flow together.
    const box = $("empty");
    const current = data.handle ? "Signed in as " + data.handle : "Your Guild account";
    if (box.querySelector("strong")?.textContent !== current) {
      box.replaceChildren(el("strong", current),
        el("span", "No worker has checked in here yet. If your worker is already running, check that you used the same email on both devices."),
        link("Switch account", "/guild/switch"));
    }
    box.hidden = false;
    return;
  }
  note("empty", jobs.length ? "" : activity && !term && filter === "retries" ? "No retries in this history." :
    activity && !term && filter === "tests" ? "No test results in this history." :
    data.jobs.length ? "No jobs match these filters." : data.selectedDay ? "No jobs started on this day." : "Your assignments will appear here when you pick up work.");
}
function renderView() {
  if (!data) return;
  const activity = onActivity();
  $("member").dataset.view = activity ? "activity" : "overview";
  $("title").textContent = activity ? "Activity" : "Worker overview";
  document.title = $("title").textContent + " · Guild Doctor";
  $("history-title").textContent = activity ? "Job history" : "Recent jobs";
  $("overview").hidden = $("all").hidden = activity;
  $("filters").hidden = $("history-link").hidden = !activity;
  if (location.hash === "#activity/retries") $("filter").value = "retries";
  for (const item of nav.querySelectorAll("a")) {
    if (item.hash === (activity ? "#activity" : "#overview")) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  showSummary();
  renderJobs();
}
function resetFilters() {
  $("query").value = "";
  $("filter").value = "all";
  $("sort").value = "activity";
  count = 15;
}
$("query").oninput = $("sort").onchange = () => { count = 15; renderJobs(); };
$("filter").onchange = () => {
  if (selectedDay() === null) history.replaceState(null, "", $("filter").value === "retries" ? "#activity/retries" : "#activity");
  count = 15;
  renderJobs();
};
$("clear").onclick = () => { resetFilters(); $("filter").onchange(); $("query").focus(); };
$("more").onclick = () => {
  const start = count;
  count += 15;
  renderJobs();
  $("jobs").children[start]?.querySelector("button").focus();
};
window.addEventListener("hashchange", () => {
  if (!data) return;
  sheet.close();
  resetFilters();
  if (selectedDay() !== (data.selectedDay ?? null) || read) {
    cancelRead();
    void refresh();
  } else renderView();
  $("title").focus({preventScroll:true});
  window.scrollTo(0, 0);
});

function clearPrivate() {
  data = null;
  if (retryPost) {
    retryPost.controller.abort();
    retryPost = undefined;
    writing = false;
  }
  detailJob = undefined;
  sheet.close();
  $("retry-update").textContent = "";
  note("retry-feedback");
  resetFilters();
  $("member").hidden = nav.hidden = $("account").hidden = true;
  $("account").textContent = "";
  for (const id of ["jobs", "bars", "total", "notice", "state", "poll", "reason", "allowance", "sources", "control-status", "day-summary", "matches", "empty", "breakdown", "retry-mode", "retry-counts"]) $(id).replaceChildren();
  document.title = "Guild Doctor";
}
function welcome(signIn) {
  clearPrivate();
  $("welcome").hidden = $("retry").hidden = false;
  $("signin").hidden = !signIn;
  $("welcome-title").textContent = signIn ? "See your worker" : navigator.onLine ? "Can’t reach the Guild" : "You’re offline";
  $("message").textContent = signIn
    ? "Sign in with the email you used to pair your worker. Come back here to see jobs and manage pickup."
    : "Reconnect to see your latest jobs. Your worker runs separately on its own device.";
}
function busy() {
  $("retry").disabled = $("refresh").disabled = $("pace").disabled = !!read || writing;
  retryBusy();
  if (data) renderControls();
}
function retryBusy() {
  const action = $("retry-now");
  if (!action) return;
  const sending = retryPost?.claimId === detailJob?.id;
  action.disabled = writing || !!retryPost;
  action.setAttribute("aria-busy", String(sending));
  action.querySelector("span").textContent = sending ? (writing ? "Requesting…" : "Checking status…") : "Retry now";
}
const options = { credentials:"same-origin", mode:"same-origin", cache:"no-store", redirect:"error" };
async function refresh(message = "") {
  if (read || writing) return;
  checkedAt = Date.now();
  const request = read = new AbortController();
  const timeout = setTimeout(() => request.abort(), 15000);
  busy();
  try {
    const key = selectedDay();
    const result = await fetch("/guild/app/status" + (key === null ? "" : "?day=" + key), {...options, signal:request.signal});
    if (read !== request) return;
    if (result.status === 401) return welcome(true);
    if (!result.ok) throw new Error();
    const next = await result.json();
    if (read !== request) return;
    if (!next.ok || !next.accountId || !Number.isSafeInteger(next.now) || !Array.isArray(next.jobs) ||
        next.week?.length !== 7 || !next.week.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error();
    if (data && data.accountId !== next.accountId) clearPrivate();
    data = next;
    receivedAt = Date.now();
    $("welcome").hidden = true;
    $("member").hidden = nav.hidden = $("account").hidden = false;
    $("account").textContent = (data.handle || "G")[0].toUpperCase();
    if (key !== null && next.selectedDay !== key) {
      history.replaceState(null, "", "#activity");
      message = "That date is outside the last seven UTC days. Showing recent activity.";
    }
    note("notice", message);
    renderWorker();
    chart();
    renderView();
    refreshDetail();
    if (retryPost) {
      const { claimId, error } = retryPost;
      const job = data.jobs.find(j => j.id === claimId);
      retryPost = undefined;
      if (error && !["requested", "running", "submitted", "accepted", "stopped"].includes(job?.retry?.state)) {
        note(detailJob?.id === claimId && sheet.open ? "retry-feedback" : "notice", error);
      }
    }
  } catch {
    if (read === request) welcome(false);
  } finally {
    clearTimeout(timeout);
    if (read === request) { read = null; busy(); }
  }
}
$("retry").onclick = $("refresh").onclick = () => refresh();

// Never repeat a write after a lost reply. Re-read the member's queue
// before offering another action, even if the sheet has since closed.
async function requestRetry(job) {
  if (writing || retryPost || !data || !sheet.open || detailJob !== job || !canRetryNow(job)) return;
  const { accountId } = data;
  const expected = { accountId, claimId: job.id, version: job.retry.version };
  cancelRead();
  const controller = new AbortController();
  const request = retryPost = { claimId: job.id, controller };
  const timeout = setTimeout(() => controller.abort(), 15000);
  writing = true;
  note("retry-feedback");
  if (document.activeElement === $("retry-now")) sheet.querySelector(".retry-detail").focus({preventScroll:true});
  busy();
  try {
    const result = await fetch("/guild/app/retry", {
      ...options, method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify(expected), signal:controller.signal,
    });
    if (retryPost !== request) return;
    if (result.status === 401) return welcome(true);
    const response = await result.json();
    if (result.status === 409) {
      request.error = typeof response?.error === "string" && response.error.length <= 180 && response.error.trim()
        ? response.error : "The job changed. Check the latest retry status.";
    } else if (!result.ok || response?.ok !== true) throw new Error();
  } catch {
    request.error = "Couldn’t confirm the request. Check the updated status before trying again.";
  } finally {
    clearTimeout(timeout);
    if (retryPost === request) {
      writing = false;
      await refresh();
    }
  }
}

// Send the exact settings displayed in the confirmation. The server checks
// them again with the member session and never accepts a new limit here.
async function changeSetting(expected) {
  if (writing || !data || read || expected.accountId !== data.accountId) return;
  writing = true;
  sheet.close();
  busy();
  let message = "";
  try {
    const control = Object.hasOwn(expected, "version");
    const result = await fetch("/guild/app/" + (control ? "control" : "pace"), {
      ...options, method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify(expected), signal:AbortSignal.timeout(15000),
    });
    if (result.status === 409) message = control ? "Worker status changed. Check its current state and try again." :
      "Your account or allowance changed. Review the updated settings.";
    else if (result.status === 403 && control) message = "Sign in as a Guild admin to clear a cooldown.";
    else if (!result.ok || !(await result.json()).ok) throw new Error();
    else if (expected.action === "clear") message = "Guild cooldown cleared. Restart the idle worker to check for work sooner.";
  } catch {
    message = "We couldn’t confirm the change. Check the latest worker status before trying again.";
  } finally {
    writing = false;
    await refresh(message);
  }
}
$("pace").onclick = () => {
  const {accountId, limit, resumeLimit} = data;
  const expected = {accountId, limit, resumeLimit, action:limit ? "pause" : "resume"};
  const label = limit ? "Pause pickup" : "Resume pickup";
  showSheet(label + "?", [el("p", limit
    ? "This pauses new assignments for your Guild account. Work already in progress can finish. Your allowance will be saved."
    : "Your worker can claim jobs, use agent credits and submit private drafts again. Existing Guild holds still apply."),
    el("p", "Saved allowance · " + limitText(limit || resumeLimit))],
    [button("Cancel", () => sheet.close()), button(label, () => changeSetting(expected), true)]);
};
$("account").onclick = () => {
  showSheet(data.handle || "Guild account", [info([
    ["Worker", data.paired ? data.railway ? "Railway" : "Paired" : "Not paired"],
    ["Last check-in", date(data.lastPoll) || "No check-in"],
    ["Saved allowance", limitText(data.limit || data.resumeLimit)],
    ["Automatic starts today", String(data.startsToday)],
    ["Next check due", data.cooldownUntil > now() && date(data.cooldownUntil)],
  ]), el("p", "Daily totals reset at midnight UTC. Keep the paired worker running to pick up jobs." +
    (data.retries?.enabled ? " Automatic retries use the same allowance and pause with pickup." : "")),
    link("Switch account", "/guild/switch")],
  [link("Guild dashboard", "/guild/dashboard"), link("Work settings", "/guild#capacity", true)]);
};

let promptEvent;
const installed = matchMedia("(display-mode: standalone)");
$("install").hidden = installed.matches || navigator.standalone === true;
window.addEventListener("beforeinstallprompt", event => {
  event.preventDefault();
  promptEvent = event;
});
window.addEventListener("appinstalled", () => { $("install").hidden = true; promptEvent = null; });
$("install").onclick = async () => {
  if (promptEvent) {
    const event = promptEvent;
    promptEvent = null;
    try { await event.prompt(); return; } catch { /* Show platform instructions below. */ }
  }
  showSheet("Install Guild Doctor", [
    el("p", "iPhone or iPad · Open this page in Safari, tap Share, then Add to Home Screen."),
    el("p", "Android · In Chrome, open the menu and choose Add to Home screen or Install app."),
    el("p", "Computer · Look for the install icon in the address bar, or bookmark this page."),
  ], [button("Done", () => sheet.close(), true)]);
};
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/guild/app/sw.js", {scope:"/guild/app/"})
    .catch(() => { $("install").title = "Offline access unavailable. You can still bookmark this page."; });
}
function cancelRead() {
  read?.abort();
  read = null;
  busy();
}
window.addEventListener("offline", () => { cancelRead(); welcome(false); });
window.addEventListener("online", () => refresh());
window.addEventListener("pagehide", () => { cancelRead(); clearPrivate(); });
window.addEventListener("pageshow", event => { if (event.persisted) void refresh(); });
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void refresh();
});
setInterval(() => {
  if (document.hidden || (sheet.open && !detailJob) || writing || read) return;
  const restarting = ["queued", "restarting"].includes(data?.controls?.status);
  const pickup = data?.retries?.requested || detailJob?.retry?.state === "requested";
  const active = restarting || data?.retries?.running || detailJob?.retry?.state === "running";
  const interval = pickup ? 5000 : active ? 15000 : 60000;
  if (Date.now() - checkedAt >= interval) void refresh();
  else if (data && !sheet.open) renderWorker();
}, 5000);
void refresh();
