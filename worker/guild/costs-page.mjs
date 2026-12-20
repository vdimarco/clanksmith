import { ASSUMED, PRICES, PRICES_CHECKED } from "../ai-usage.mjs";

const esc = (value) => String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const count = (value) => Math.round(value).toLocaleString("en-US");
const compact = (value) => value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

export function usd(value) {
  if (value === null) return "Not yet";
  if (value > 0 && value < 0.0001) return "under $0.0001";
  const digits = value === 0 || value >= 1 ? 2 : value >= 0.01 ? 3 : 4;
  return "$" + value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

const dayLabel = (day) => new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const STYLE = `<style>
.card h2 + p{margin-top:8px}
.cost-chart{display:grid;grid-template-columns:repeat(30,minmax(0,1fr));gap:2px;height:170px;margin:34px 0 0;padding:0;list-style:none;border-bottom:1px solid var(--steel)}
.cost-chart li{position:relative;display:flex;align-items:flex-end;justify-content:center;height:100%}
.cost-chart li>i{display:block;width:100%;max-width:24px;background:var(--ink);border-radius:4px 4px 0 0}
.cost-chart li:hover>i,.cost-chart li:focus>i{background:var(--hot)}
.cost-chart span{display:none;position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);z-index:2;padding:5px 8px;background:var(--ink);color:var(--paper);font-size:.82rem;white-space:nowrap}
.cost-chart li:nth-child(-n+8) span{left:0;transform:none}
.cost-chart li:nth-child(n+23) span{left:auto;right:0;transform:none}
.cost-chart li:hover span,.cost-chart li:focus span{display:block}
.cost-axis{display:flex;justify-content:space-between;gap:12px;color:var(--steel);font-size:.82rem;margin-top:6px}
.cost-table td:not(:first-child),.cost-table th:not(:first-child){text-align:right;font-variant-numeric:tabular-nums}
.cost-table td:first-child{white-space:normal;min-width:6.5rem}
</style>`;

const table = (heads, rows) => `<div class="capacity-wrap"><table class="capacity-table cost-table"><thead><tr>${heads.map((head) => `<th scope="col">${esc(head)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

function chart(report) {
  const { days, startedAt } = report;
  const top = Math.max(...days.map((day) => day.usd));
  const started = new Date(startedAt).toISOString().slice(0, 10);
  if (!top) return `<p>No costs recorded yet. Tracking began ${esc(dayLabel(started))}.</p>`;
  const tip = (day) => dayLabel(day.day) + ": " + (day.tracked ? usd(day.usd) + ", " + count(day.calls) + (day.calls === 1 ? " call" : " calls") : "not tracked");
  return `<ul class="cost-chart" aria-label="Estimated cost per day">${days.map((day) =>
    `<li tabindex="0" aria-label="${esc(tip(day))}"><i style="height:${day.usd ? Math.max(1.5, day.usd / top * 100).toFixed(1) : 0}%"></i><span aria-hidden="true">${esc(tip(day))}</span></li>`).join("")}</ul>
<div class="cost-axis"><span>${esc(dayLabel(days[0].day))}</span><span>Highest day ${esc(usd(top))}</span><span>Today</span></div>
${days[0].tracked ? "" : `<p class="meta">Tracking began ${esc(dayLabel(started))}. Earlier days are blank.</p>`}
<details><summary>Daily figures</summary>${table(["Day (UTC)", "Calls", "Cost"], days.filter((day) => day.tracked).reverse().map((day) => [esc(dayLabel(day.day)), count(day.calls), esc(usd(day.usd))]))}</details>`;
}

export function costsContent(report) {
  const { projected, last30, plan, features } = report;
  const monthName = new Date(report.month + "-01T00:00:00Z").toLocaleDateString("en-US", { month: "long", timeZone: "UTC" });
  const stat = (value, label) => `<div class="stat"><b>${esc(value)}</b><span>${esc(label)}</span></div>`;
  const basis = report.ready
    ? `Projections carry forward the daily average from the last ${report.rateDays < 1.95 ? "day" : Math.round(report.rateDays) + " days"}. They assume volume and prices stay the same.`
    : report.early
      ? `Early estimate from the ${count(report.early.calls)} model ${report.early.calls === 1 ? "grade" : "grades"} saved in the Guild over the last ${count(report.early.days)} ${Math.round(report.early.days) === 1 ? "day" : "days"}, at about ${usd(report.early.perCall)} each, plus Nexus costs. X replies, Fair Game checks and replaced grades are not in it, so expect the real figure to be higher. Measured projections replace it after 24 hours of tracking.`
      : "Projections appear after the first 24 hours of tracking.";
  const gaps = [
    last30.uncosted ? `${count(last30.uncosted)} ${last30.uncosted === 1 ? "call has" : "calls have"} no known cost and ${last30.uncosted === 1 ? "is" : "are"} left out of the dollar figures, so the real cost may be higher.` : "",
    last30.refused ? `${count(last30.refused)} ${last30.refused === 1 ? "call was" : "calls were"} refused by the provider and counted as $0.` : "",
    report.monthComplete ? "" : `${monthName} covers only the days since tracking began.`,
  ].filter(Boolean);
  return `${STYLE}
<section class="card" id="projected"><h2 class="d">Projected cost</h2>${report.early ? '<p><strong>Early estimate</strong></p>' : ""}
<div class="stats">${stat(usd(projected.month), monthName + " total")}${stat(usd(projected.next30), "Next 30 days")}${stat(usd(projected.year), "Next 12 months")}</div>
<p class="meta">${esc(basis)}</p></section>
<section class="card" id="recorded"><h2 class="d">Recorded so far</h2>
<div class="stats">${stat(usd(report.monthToDate), monthName + " to date")}${stat(count(last30.calls), "Calls, last 30 days")}${stat(compact(last30.input + last30.output), "Tokens, last 30 days")}</div>
${gaps.map((gap) => `<p class="meta">${esc(gap)}</p>`).join("")}</section>
<section class="card" id="daily"><h2 class="d">Cost per day</h2>${chart(report)}</section>
<section class="card" id="features"><h2 class="d">Where it goes</h2>
${features.length ? table(["Use", "Last 30 days", "Next 30 days", "Calls", "Tokens in", "Tokens out"], features.map((row) => [
    `${esc(row.label)}<div class="meta">${esc(row.model)}</div>`, esc(usd(row.usd)), esc(usd(row.next30)), count(row.calls), count(row.input), count(row.output)])) : "<p>No model calls recorded yet.</p>"}</section>
<section class="card" id="plan"><h2 class="d">If volume changes</h2>
${table(["Calls per month", "Cost per month"], plan.rows.map((row) => [count(row.calls), esc(usd(row.usd))]))}
<p class="meta">${plan.measured ? `Uses the average cost of the last 30 days, ${esc(usd(plan.perCall))} per call.`
    : `An estimate until 20 calls have a cost. It assumes ${count(ASSUMED.input)} tokens in and ${count(ASSUMED.output)} out on ${esc(ASSUMED.model)}.`}</p></section>
<section class="card" id="basis"><h2 class="d">How this is worked out</h2>
<p>Each call uses the cost its provider reports. Without one, its token count is multiplied by the list price below.</p>
${table(["Model", "Per million in", "Per million out"], Object.entries(PRICES).map(([model, price]) => [esc(model), esc(usd(price.input)), esc(usd(price.output))]))}
<p class="meta">Prices checked ${esc(PRICES_CHECKED)}. These are estimates, not invoices. Cloudflare's free daily allowance is not deducted.</p>
<p class="meta">Not included: OpenAI use by the Railway worker, X API charges, hosting, and work members run on their own accounts.</p></section>`;
}
