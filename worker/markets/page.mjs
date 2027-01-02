import { escapeHtml as esc, jobsShell } from "../x/boardjob.mjs";

const path = "/jobs/markets";
const styles = `
.market-form{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;gap:12px;align-items:end;margin-top:24px}
.market-form .btn{min-height:44px}
.market-info{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 20px;justify-content:space-between;margin-top:12px;font-size:14px}
.market-info a,.pages a{display:inline-flex;align-items:center;min-height:44px;color:var(--accent);font-weight:600}
.market-info a{margin-left:12px}
.feeds{flex:auto;min-width:0;color:var(--steel);overflow-wrap:anywhere}
.feeds[open]{flex-basis:100%;margin-bottom:14px}
.feeds summary{cursor:pointer;padding-block:10px;text-align:right}
.feeds[open] summary{text-align:left}
.feeds ul{margin:0;padding:4px 16px;border:1px solid var(--line);border-radius:var(--radius);background:var(--sheet);list-style:none}
.feeds li{display:flex;gap:2px 16px;flex-wrap:wrap;align-items:baseline;padding:10px 0}
.feeds li+li{border-top:1px solid var(--line)}
.feeds li strong{color:var(--ink);font-weight:600}
.feeds li span{font-size:13px}
.markets .job-pay{max-width:min(34vw,20rem)}
.markets .job-program{color:var(--ink);font-weight:600;overflow-wrap:anywhere}
.markets .empty{padding:30px 6px;color:var(--steel)}
.pages{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px 20px;margin-top:20px;font-size:15px}
@media(max-width:680px){
.market-form{grid-template-columns:minmax(0,1fr) auto}
.market-form label:first-child{grid-column:1/-1}
.feeds{flex-basis:100%}
.feeds summary{text-align:left}
.markets .job{grid-template-columns:minmax(0,1fr)}
.markets .job-pay{max-width:none;text-align:left}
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
  return `<a class="job" href="${esc(url.href)}" rel="nofollow ugc noopener noreferrer" target="_blank">
<span class="job-title"><bdi>${esc(job.title)}</bdi> <span aria-hidden="true">↗</span></span>
<span class="job-pay">${esc(job.reward || "Budget unlisted")}</span>
<span class="job-meta"><span class="job-program">${esc(job.market)}</span>
<span class="tag">${esc(job.kind)}</span>${job.stale ? '<span class="tag">Older listing</span>' : ""}
${timestamp("Posted", job.postedAt, false)}${timestamp("Closes", job.deadline)}</span>
</a>`;
}

export function renderMarkets(view) {
  const { jobs, total, page, pageSize, q, source, markets, feeds } = view;
  const filtered = q || source;
  const first = (page - 1) * pageSize + 1;
  const count = jobs.length && total > jobs.length ? `${first} to ${first + jobs.length - 1} of ` : "";
  const rows = jobs.map(listing).join("");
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
    current: "markets",
    body: `<section class="hero"><div class="w">
<h1>External markets.</h1>
<p class="lede">Open a listing to check the posted budget, terms and availability on its market. These jobs can’t be claimed in Guild.</p>
<form class="market-form" role="search" method="get" action="${path}">
<label class="f">Keywords<input type="search" name="q" maxlength="100" value="${esc(q)}" placeholder="Search listings"></label>
<label class="f">Market<select name="source"><option value="">All markets</option>${missing}${options}</select></label>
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
