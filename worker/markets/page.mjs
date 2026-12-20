import { escapeHtml as esc, jobsShell } from "../x/boardjob.mjs";

const path = "/jobs/markets";
const styles = `
.market-head{display:flex;gap:8px 20px;flex-wrap:wrap;align-items:center;justify-content:space-between}
.market-head .back{font-size:.95rem}
@media(max-width:520px){.market-head{gap:2px}.market-head .back{min-height:36px}.hero .market-head + .market-intro{margin-top:2px}}
.hero .market-intro{margin-top:12px;max-width:54em}
.market-form{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;gap:12px;align-items:end;margin:20px 0 4px}
.market-form label{display:grid;gap:4px;min-width:0;font-size:.87rem;font-weight:600}
.market-form input,.market-form select{width:100%;min-width:0;height:46px;padding:0 12px;font:400 1rem "IBM Plex Sans",system-ui,sans-serif;color:inherit;background:var(--sheet);border:2px solid var(--ink);border-radius:0}
.market-form button{height:46px;cursor:pointer;background:var(--hot);color:var(--ink)}
.market-form button:hover{background:var(--ink);color:var(--paper)}
.market-info{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 20px;justify-content:space-between;font-size:.92rem}
.market-info a,.pages a{display:inline-flex;align-items:center;min-height:44px}
.market-info a{margin-left:12px}
.feeds{flex:auto;min-width:0;overflow-wrap:anywhere}
.feeds[open]{flex-basis:100%;margin-bottom:14px}
.feeds summary{cursor:pointer;padding-block:10px;text-align:right}
.feeds[open] summary{text-align:left}
.feeds ul{margin:0;padding:0;background:var(--sheet);list-style:none}
.feeds li{display:flex;gap:2px 16px;flex-wrap:wrap;align-items:baseline;padding:9px 12px;border-bottom:1px solid #ccc}
.feeds li span{font-size:.84rem}
.markets .job{position:relative;padding:14px 4px;row-gap:6px}
.markets .job-title{font-size:1.08rem;text-decoration:none}
.markets .job-title::after{content:"";position:absolute;inset:0}
.markets a.job-program{position:relative}
.markets .job-meta{overflow-wrap:anywhere}
.markets .job-pay{font-size:1.28rem;max-width:min(34vw,20rem)}
.markets .job-program{color:var(--ink);font-weight:600;overflow-wrap:anywhere}
.markets .job:hover .job-title{text-decoration:underline;text-underline-offset:3px}
.markets .empty{padding:24px 0}
.pages{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px 20px;margin-top:20px}
.pages a{font-weight:600}
@media(max-width:680px){
.market-form{grid-template-columns:minmax(0,1fr) auto;gap:8px}
.market-form label:first-child{grid-column:1/-1}
.feeds{flex-basis:100%}
.feeds summary{text-align:left}
.markets .job{grid-template-columns:minmax(0,1fr);padding-inline:0}
.markets .job-pay{max-width:none;text-align:left;font-size:1.1rem}
.markets .job-title{font-size:1rem}
}
`;

const date = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
function timestamp(label, value, includeTime = true) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const iso = new Date(ms).toISOString();
  const clock = includeTime ? " " + iso.slice(11, 16) + " UTC" : "";
  return `<span>${label} <time datetime="${iso}">${date.format(ms)}${clock}</time></span>`;
}

function pageHref(view, page, json = false) {
  const params = new URLSearchParams();
  if (view.q) params.set("q", view.q);
  if (view.source) params.set("source", view.source);
  if (page > 1) params.set("page", page);
  return esc(path + (json ? ".json" : "") + (params.size ? "?" + params : ""));
}

function pager(view) {
  const { page, total, pageSize } = view;
  const pages = Math.ceil(total / pageSize);
  if (pages < 2) return "";
  return `<nav class="pages" aria-label="Market pages">
${page > 1 ? `<a rel="prev" href="${pageHref(view, page - 1)}">Previous</a>` : ""}
<span>Page ${esc(page)} of ${pages}</span>
${page < pages ? `<a rel="next" href="${pageHref(view, page + 1)}">Next</a>` : ""}
</nav>`;
}

const states = new Map([
  ["pending", "First check pending"], ["ok", "Current"], ["stale", "Showing older listings"],
  ["unavailable", "Unavailable"], ["connect", "Site connection required"],
]);

function feedDetails(feeds) {
  if (!feeds.length) return "";
  const current = feeds.filter(feed => feed.state === "ok").length;
  const waiting = feeds.filter(feed => feed.state === "connect").map(feed => esc(feed.name));
  const warning = waiting.length ? " · Connection needed for " + waiting.join(", ") : "";
  return `<details class="feeds"><summary>Feed status · ${current} of ${feeds.length} current${warning}</summary>
<ul>${feeds.map(feed => `<li><strong>${esc(feed.name)}</strong><span>${states.get(feed.state) || "Unavailable"}${feed.state === "ok" || feed.state === "stale" ? " · " + esc(feed.count) : ""}</span>
${timestamp("Checked", feed.checkedAt)}
${feed.updatedAt !== feed.checkedAt ? timestamp("Updated", feed.updatedAt) : ""}
</li>`).join("")}</ul></details>`;
}

function listing(job) {
  // Feed adapters validate the marketplace host. Only link to public HTTPS listings.
  let url;
  try { url = new URL(job.url); } catch { return ""; }
  if (url.protocol !== "https:" || url.username || url.password) return "";
  const human = job.source === "humanswanted";
  const credit = human
    ? '<a class="job-program" href="https://humanswanted.io/" rel="noopener noreferrer" target="_blank">Humans Wanted</a>'
    : `<span class="job-program">${esc(job.market)}</span>`;
  return `<div class="job">
<a class="job-title" href="${esc(human ? job.url : url.href)}" rel="nofollow ugc noopener noreferrer" target="_blank">
<bdi>${esc(job.title)}</bdi> <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M1 11 11 1M2 1h9v9" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></a>
<span class="job-pay">${esc(job.reward || (human ? "Pay unlisted" : "Budget unlisted"))}</span>
<span class="job-meta">${credit}
<span class="tag">${esc(job.kind)}</span>${job.stale ? '<span class="tag">Older listing</span>' : ""}
${timestamp(human ? "First seen" : "Posted", job.postedAt, false)}${timestamp("Closes", job.deadline)}
${job.location ? `<bdi>${esc(job.location)}</bdi>` : ""}</span>
</div>`;
}

export function renderMarkets(view) {
  const { jobs, total, page, pageSize, q, source, markets, feeds } = view;
  const filtered = q || source;
  const first = (page - 1) * pageSize + 1;
  const count = jobs.length && total > jobs.length ? `${first} to ${first + jobs.length - 1} of ` : "";
  const rows = jobs.map(listing).join("");
  const intro = source === "humanswanted"
    ? "Search up to 100 recent AI training jobs from Humans Wanted by role, platform or location. Open a listing to check eligibility and apply on the hiring platform."
    : "Open a listing to check the posted budget, terms and availability on its market. These jobs can’t be claimed in Guild.";
  const missing = source && !markets.some(row => row.source === source)
    ? `<option value="${esc(source)}" selected>${esc(source)} (unavailable)</option>` : "";
  const options = markets.map(row => `<option value="${esc(row.source)}"${row.source === source ? " selected" : ""}>${esc(row.market)} (${esc(row.count)})</option>`).join("");
  const empty = filtered ? "No listings match these filters." : "No listings are available right now. Check the feed status for updates.";
  return jobsShell({
    title: "External markets | Clanksmith",
    description: "Search public job listings across external markets and check budgets and deadlines at the source.",
    canonical: "https://clanksmith.com" + path,
    footer: "External listings are for browsing only. Clanksmith does not handle payment.",
    styles,
    body: `<section class="hero"><div class="w">
<div class="market-head"><h1 class="d">External markets.</h1><a class="back" href="/jobs">Back to jobs</a></div>
<p class="market-intro">${intro}</p>
<form class="market-form" role="search" method="get" action="${path}">
<label>Keywords<input type="search" name="q" maxlength="100" value="${esc(q)}" placeholder="Search listings"></label>
<label>Market<select name="source"><option value="">All markets</option>${missing}${options}</select></label>
<button class="btn" type="submit">Search</button>
</form></div></section>
<section class="w list markets" aria-label="Market listings">
<div class="market-info"><p><strong>${count}${esc(total)} ${total === 1 ? "listing" : "listings"}</strong>
${filtered ? `<a href="${path}">Clear filters</a>` : ""}
<a href="${pageHref(view, page, true)}" aria-label="View results as JSON">JSON</a></p>${feedDetails(feeds)}</div>
<div class="joblist">${rows || `<p class="empty">${empty}</p>`}</div>
${pager(view)}</section>`,
  });
}
