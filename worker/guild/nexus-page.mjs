function esc(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function nexusPage(status, enabled) {
  const { total, complete, comparable, disagreements, private: withheld, missing_brief, restricted, unavailable, pending, running } = status;
  const active = enabled && (running || status.queued);
  const models = Object.entries(status.models).map(([name, n]) => esc(name) + " × " + n).join(" · ");
  const remaining = pending - status.queued;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Nexus reviews · Guild</title>${active ? '<meta http-equiv="refresh" content="5">' : ""}
<meta name="robots" content="noindex"><link rel="stylesheet" href="/site.css">
<style>
.w{max-width:820px}main{padding:clamp(25px,3vw,42px) 0 60px}h1{margin-top:8px}
.pg main p{margin-top:12px;overflow-wrap:anywhere}
.card{margin-top:22px;padding:clamp(16px,2vw,24px)}
progress{accent-color:#30754a;display:block;width:100%;height:14px;margin:14px 0}
small{display:block;margin-top:6px;color:var(--steel);font-size:14px;overflow-wrap:anywhere}form{margin-top:12px}
</style></head>
<body><div class="pg"><main><div class="w"><a class="back" href="/guild/admin/workers#in-review">Back to drafts in review</a>
<h1>${active ? "Nexus is reviewing drafts" : "Nexus reviews"}</h1>
<section class="card"><strong>${complete} of ${total} drafts assessed</strong>
<small>These totals cover drafts currently in review. Closed drafts keep their scores in work history.</small>
<progress aria-label="Assessed drafts" value="${complete}" max="${Math.max(total,1)}"></progress>
${active ? `<p>${running} in progress · ${status.queued} queued</p><small>This page refreshes every five seconds. Reviews continue if you close it.</small>` : ""}
${missing_brief ? `<p>${missing_brief} without an original brief</p>` : ""}
${withheld ? `<p>${withheld} private or excluded</p>` : ""}
${restricted ? `<p>${restricted} withheld for privacy</p>` : ""}
${unavailable ? `<p>${unavailable} without a usable reply</p>` : ""}
${remaining ? `<p>${remaining} awaiting a new review request</p>` : ""}
${models ? `<small>${models}</small>` : ""}
${status.priced ? `<small>Fireworks reported USD ${status.reportedUSD.toFixed(5)} for ${status.priced} saved reviews.</small>` : ""}
</section>
<p>${comparable} ${comparable === 1 ? "pair" : "pairs"} of scores · ${disagreements} at least ${status.threshold} points apart</p>
<p>Nexus reads the saved brief and the corresponding draft. Guild keeps the original grade and review decision.</p>
<p><a class="btn" href="/guild/admin/workers#disagreements">View score gaps</a></p>
${!enabled ? "<p>Nexus is unavailable. Check the Fireworks configuration.</p>" : !active && (unavailable || remaining) ? '<form action="/guild/admin/nexus" method="post"><button class="btn ghost">Review outstanding drafts</button></form>' : ""}
</div></main></div></body></html>`;
}
