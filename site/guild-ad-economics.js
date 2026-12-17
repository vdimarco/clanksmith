// Owner-entered costs are local to this page and never sent to a server.
export function economicsMetrics(row, spend, cost) {
  const valid = value => Number.isFinite(value) && value >= 0;
  const known = valid(spend) && valid(cost) && !row.incomplete;
  const cash = known ? row.receipts - row.paid - cost - spend : null;
  const committed = known ? cash - row.owed : null;
  const profit = known ? committed + row.forecast : null;
  const perDollar = amount => known && spend > 0 && Number.isFinite(amount) ? amount / spend : null;
  return {
    signup: valid(spend) && row.verified ? spend / row.verified : null,
    agent: valid(spend) && row.connected ? spend / row.connected : null,
    requesting: valid(spend) && row.requesting && !row.unknownRequests ? spend / row.requesting : null,
    ceiling: valid(cost) && !row.incomplete && row.connected ? (row.receipts - row.paid - row.owed + row.forecast - cost) / row.connected : null,
    cash, profit, gap: known ? Math.max(0, -profit) : null,
    ratio: perDollar(profit),
    receiptsRatio: perDollar(committed),
    linkedRatio: perDollar(known ? committed + row.linkedForecast : null),
  };
}

function bind(panel) {
  const row = JSON.parse(panel.dataset.report);
  const money = new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" });
  const read = selector => {
    const field = panel.querySelector(selector);
    return field.validity.valid ? field.valueAsNumber : null;
  };
  function refresh() {
    const metrics = economicsMetrics(row, read("[data-spend]"), read("[data-cost]"));
    const warning = panel.querySelector("[data-collection-risk]");
    if (warning) warning.hidden = !(Number.isFinite(metrics.ratio) && metrics.ratio >= 0 && metrics.linkedRatio < 0);
    for (const output of panel.querySelectorAll("[data-metric]")) {
      const amount = metrics[output.dataset.metric];
      output.textContent = Number.isFinite(amount) ? money.format(amount) : "N/A";
    }
  }
  panel.addEventListener("input", refresh);
  refresh();
}

if (typeof document !== "undefined") document.querySelectorAll(".ad-profit[data-report]").forEach(bind);
