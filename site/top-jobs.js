const root = document.querySelector("#top-jobs-list");
const tabs = document.querySelectorAll("#top-jobs-sort [data-sort]");
const more = document.querySelector("#top-jobs-all");

function text(className, value) {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = value;
  return node;
}

function render(jobs) {
  root.replaceChildren();
  if (!jobs.length) {
    const empty = document.createElement("p");
    empty.className = "steel";
    empty.textContent = "No listings in this view.";
    root.append(empty);
    return;
  }
  const list = document.createElement("div");
  list.className = "joblist";
  for (const job of jobs) {
    const href = typeof job.href === "string" && job.href.startsWith("/jobs/") ? job.href : "/jobs";
    const link = document.createElement("a");
    link.className = "job";
    link.href = href;
    link.append(text("job-title", job.title || "Job"));
    link.append(text("job-pay", job.pay || ""));
    const meta = document.createElement("span");
    meta.className = "job-meta";
    if (job.program) meta.append(text("job-program", job.program));
    if (job.age) meta.append(text("job-age", job.age));
    const tags = Array.isArray(job.tags) && job.tags.length ? job.tags : [job.kind || ""];
    for (const tag of tags) {
      if (tag) meta.append(text("tag", String(tag)));
    }
    link.append(meta);
    list.append(link);
  }
  root.append(list);
}

function showError(sort) {
  root.replaceChildren();
  const note = document.createElement("p");
  note.className = "steel";
  note.append("Listings did not load. ");
  const link = document.createElement("a");
  link.href = "/jobs?sort=" + sort;
  link.textContent = "Open the jobs page.";
  note.append(link);
  root.append(note);
}

async function load(sort) {
  for (const tab of tabs) {
    if (tab.dataset.sort === sort) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  if (more) more.href = "/jobs?sort=" + sort;
  try {
    const response = await fetch("/jobs.json?sort=" + encodeURIComponent(sort) + "&limit=8");
    if (!response.ok) throw new Error("status");
    const data = await response.json();
    const jobs = Array.isArray(data.jobs) ? data.jobs.slice(0, 8) : [];
    render(jobs);
  } catch {
    showError(sort);
  }
}

if (root) {
  for (const tab of tabs) {
    tab.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      load(tab.dataset.sort);
    });
  }
  load("trending");
}
