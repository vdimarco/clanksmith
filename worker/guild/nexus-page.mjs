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
<style>
*{box-sizing:border-box}body{font:16px/1.5 system-ui,sans-serif;color:#20221f;background:#f5f5f2;margin:0}
main{max-width:46rem;margin:5vh auto;padding:1.35rem}h1{font-size:clamp(1.8rem,5vw,2.6rem);letter-spacing:-.045em;line-height:1.14;margin:1.8rem 0 1rem}
p{margin:.75rem 0;overflow-wrap:anywhere}a{color:inherit;text-underline-offset:3px}
section{border:1px solid #dcded6;border-radius:14px;background:white;padding:1.25rem;margin:1.25rem 0}
progress{accent-color:#38703f;display:block;width:100%;height:14px;margin:1rem 0}
small{display:block;color:#51554e;font-size:.9rem;overflow-wrap:anywhere}form{margin:1rem 0}
button,.go{cursor:pointer;display:inline-block;border:none;border-radius:8px;font:inherit;font-weight:600;padding:.65rem 1rem;background:#242722;color:white;text-decoration:none}
</style></head>
<body><main><a href="/guild/admin/workers#in-review">Back to drafts in review</a>
<h1>${active ? "Nexus is reviewing drafts" : "Nexus reviews"}</h1>
<section><strong>${complete} of ${total} drafts assessed</strong>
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
<p><a class="go" href="/guild/admin/workers#disagreements">View disagreements</a></p>
${!enabled ? "<p>Nexus is unavailable. Check the Fireworks configuration.</p>" : !active && (unavailable || remaining) ? '<form action="/guild/admin/nexus" method="post"><button>Review outstanding drafts</button></form>' : ""}
</main></body></html>`;
}
