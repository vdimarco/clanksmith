// Generate a private, self-contained preview outside the deployed site.
// No login, API, model, Guild mutation or network request is needed.
import { watch } from "node:fs";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fairGameReport } from "./fairgame-report.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const escape = value => String(value ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const count = value => value == null ? "Unknown" : value.toLocaleString("en-US");
const fact = (label, value) => '<div class="f"><dt>' + label + '</dt><dd>' + escape(value) + '</dd></div>';

// Only accept the conventional filename derived from the validated issue URL.
// Never follow a path supplied by a scan. A previous scan's file can outlive it.
async function matchingBrief(directory, snapshot, row) {
  if (row.outcome !== "accepted" || !Array.isArray(snapshot?.briefs)) return "";
  const match = row.url.match(/^https:\/\/github\.com\/([\w-]+)\/([\w.-]+)\/issues\/(\d+)$/);
  if (!match) return "";
  const file = match.slice(1).join("__") + ".md";
  if (!snapshot.briefs.includes("out/briefs/" + file)) return "";
  const folder = join(directory, "briefs");
  const path = join(folder, file);
  try {
    if (!(await lstat(folder)).isDirectory()) return "";
    const info = await lstat(path);
    if (!info.isFile() || info.size > 65536) return "";
    const body = await readFile(path, "utf8");
    return body.split(/\r?\n/).slice(0, 8).includes("- Issue: " + row.url) ? body.trim() : "";
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

function candidate(row) {
  const pass = row.outcome === "accepted";
  const title = escape(row.title || "Untitled issue");
  // URL is a canonical GitHub issue URL from fairGameReport.
  const issue = row.url ? '<a rel="noreferrer" href="' + escape(row.url) + '">' + title + '</a>' : title;
  const outcome = pass ? "Passed import checks" : row.outcome === "duplicate" ? "Duplicate" : "Excluded";
  const status = !pass ? escape(row.reason) : row.rewardConflict
    ? "Verify the reward before assigning this issue. The listed reward conflicts with the scout’s assessment."
    : "Check the current issue and reward before assigning work.";
  const value = row.ev > 0 ? "$" + row.ev.toFixed(2) : "Unpriced";
  return `<article class="candidate">
    <div><p class="sec-n">${outcome}</p><h3>${issue}</h3>
    <p class="decision">${status}</p>
    <p class="steel">${row.url ? escape(row.url.replace("https://github.com/", "").replace("/issues/", " #")) + " · " : ""}Payer score ${count(row.payerScore)} · ${escape(row.platform || "No platform listed")}</p>
    ${row.workBrief ? '<details><summary>Read the proposed Guild brief</summary><p>' + escape(row.workBrief) + '</p></details>' : ''}
    ${row.scoutBrief ? '<details><summary>Compare the original Fair Game brief</summary><p class="steel">Saved scout notes. Its estimates use Fair Game’s own competition model.</p><p>' + escape(row.scoutBrief) + '</p></details>' : ''}
    </div>
    <aside class="facts" aria-label="Candidate details"><h2>Saved issue data</h2><dl>
    ${fact("Listed reward", row.reward.replace(/ posted reward$/i, "") || "Unknown")}${fact("Guild estimate", pass ? value : "Excluded")}
    ${fact("Attempts", count(row.attempts))}${fact("Open pull requests", count(row.openPrs))}
    </dl><p class="fine">${pass ? "This preview treats each open pull request as one competing proposal. " + (row.openPrs == null ? "Without a count it assumes one competitor. " : "") + "This estimate is hypothetical. No payout is promised." : "This issue would stay out of the queue."}</p></aside>
  </article>`;
}

export async function renderPreview(report) {
  // The preview opens from a file, so it carries the shared styles with it.
  const shared = await readFile(join(root, "site/site.css"), "utf8");
  const template = (await readFile(join(root, "site/fairgame/index.html"), "utf8"))
    .replace('<link rel="stylesheet" href="/site.css">\n<style>', () => "<style>\n" + shared);
  if (!template.includes(shared)) throw new Error("Missing shared styles in the Fair Game template");
  const { rows, ranAt, collected, kept } = report;
  const passed = rows.filter(row => row.outcome === "accepted").length;
  const date = ranAt ? new Date(ranAt).toUTCString() : "No matching scan date";
  const scan = collected == null || kept == null ? "" : count(collected) + " issues scanned · " + count(kept) + " shortlisted · ";
  const list = rows.length ? rows.map(candidate).join("") : '<p class="lede">Fair Game exported no priced issues. There is nothing to review.</p>';
  const hero = `<section class="hero"><div class="w">
    <h1>Guild preview</h1>
    <p class="lede">${scan}${passed} of ${rows.length} passed import checks</p>
    <p class="steel">${date} · Offline preview · No jobs queued</p>
    ${list}
  </div></section>`;
  // The landing page has its own dated demo. Keep only its header and
  // explanation of the handoff so the two runs cannot be confused.
  let page = template.split('<section class="hero">')[0]
    .replace(/<nav aria-label="Primary">[\s\S]*?<\/nav>/, '<nav aria-label="Primary"><a href="#guild">How Guild works</a></nav>')
    .replace('href="/fairgame/"', 'href="#main"').replace('href="/guild"', 'href="https://clanksmith.com/guild"')
    .replace(/<meta (?:name="(?:description|claude:search)"|property="og:[^"]+")[^>]+>/g, "")
    .replace(/<link rel="preload"[^>]+>/g, "")
    .replace("</style>", `
    .hero .lede{margin:20px 0 4px;max-width:none}
    .candidate{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:32px;align-items:start;margin-top:30px;padding-top:26px;border-top:1px solid var(--rule)}
    .candidate h3{margin:12px 0;font-size:clamp(24px,2.7vw,34px);line-height:1.12;overflow-wrap:anywhere}
    .candidate h3 a{text-decoration-thickness:1px;text-underline-offset:5px}
    .candidate p{overflow-wrap:anywhere}
    .candidate .decision{border-left:3px solid var(--accent);padding-left:14px;margin:20px 0 14px}
    .candidate summary{font-weight:600;cursor:pointer;padding:16px 0;text-decoration:underline;text-underline-offset:4px}
    .candidate details+details{border-top:1px solid var(--line)}
    details p{background:var(--sheet);border-radius:8px;padding:16px;font-size:16px;white-space:pre-wrap}
    .facts dd{overflow-wrap:anywhere}
    @media(max-width:800px){.candidate{grid-template-columns:1fr;gap:16px}.facts dl{grid-template-columns:repeat(2,minmax(0,1fr))}.facts .f{padding:12px}.facts dt{font-size:.7rem}}
    </style>`);
  const flow = template.match(/<section class="sec" id="guild"[\s\S]*?<\/section>/)?.[0]?.replace(/<!-- demo-start -->[\s\S]*?<!-- demo-end -->/, "");
  if (!flow || !page.includes('<main id="main">')) throw new Error("Missing Fair Game handoff template");
  for (const [, name] of page.matchAll(/url\("\/fonts\/([\w.-]+\.woff2)"\)/g)) {
    const font = await readFile(join(root, "site/fonts", name));
    page = page.replace('/fonts/' + name, "data:font/woff2;base64," + font.toString("base64"));
  }
  return page + hero + flow + "</main></div></body></html>\n";
}

export async function buildPreview(directory, destination) {
  const load = async name => JSON.parse(await readFile(join(directory, name), "utf8"));
  const payload = await load("guild-leads.json");
  const snapshot = await load("latest.json").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const report = await fairGameReport(payload, snapshot);
  for (const row of report.rows) row.scoutBrief = await matchingBrief(directory, snapshot, row);
  const html = await renderPreview(report);
  await mkdir(dirname(destination), { recursive: true });
  const temp = destination + "." + process.pid + ".tmp";
  await writeFile(temp, html, { mode: 0o600 });
  await rename(temp, destination);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const paths = args.filter(arg => arg !== "--watch");
  if (paths.length > 1 || paths.some(p => p.startsWith("-"))) throw new Error("Usage: npm run fairgame:preview -- [out-directory] [--watch]");
  const directory = resolve(paths[0] || join(homedir(), "fairgame-bounties/out"));
  const destination = join(root, "runs/fairgame/index.html");
  const refresh = async () => {
    const report = await buildPreview(directory, destination);
    console.log("Reviewed " + report.rows.length + (report.rows.length === 1 ? " lead" : " leads") + " locally. No jobs queued. " + destination);
  };
  await refresh();
  if (args.includes("--watch")) {
    let timer;
    let pending = Promise.resolve();
    watch(directory, (_event, name) => {
      if (name && name !== "guild-leads.json" && name !== "latest.json") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        pending = pending.then(refresh).catch(() => console.error("Preview unchanged. Check the next completed Fair Game export."));
      }, 400);
    });
  }
}
