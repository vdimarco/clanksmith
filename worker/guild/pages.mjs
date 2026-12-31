import { costsContent } from "./costs-page.mjs";
import { workVolumes, RESEARCH_DAILY_CAP, formatDue, splitAmount, ELIGIBILITY_TEXT, httpsUrl } from "./book.mjs";
import { isMaintenance, planRequested } from "../fairgame/maintenance.mjs";
import { isMarketDraft } from "../markets/identity.mjs";
import { renderMarkdown, httpsLinks } from "./markdown.mjs";
import { submissionQuality } from "./quality.mjs";
import { AUTO_REVIEW } from "./auto-review.mjs";
import { isRoutineSatReceipt } from "./review.mjs";
import { isProofJobId, verificationLabel, sha256Hex } from "./proof.mjs";
import { commissionBriefs } from "./pipeline.mjs";
import { connectorQr, cursorInstallLink, genericMcpConfig, grokCheckinLink, grokConnectLink, grokRoutineLink } from "./setup.mjs";
import { guildReceiptPath } from "./payout.mjs";
import { compareByExpectedValue } from "./ev.mjs";
import { externallyClosedJobIds, ownerReviewSkipReason } from "./overview.mjs";
import { isRealSignup, isTestSignup, signupCountText } from "./signup-audience.mjs";
import { sumCapacity } from "./capacity.mjs";
import { DOCTOR_CONNECT, DOCTOR_UNSIGNED, doctorDownloadLinks } from "./doctor.mjs";
// HTML for the guild desk and the owner review page.
// The public join page lives in site/guild/index.html. These pages are for a signed-in member or the owner.

const CSS = `
@font-face{font-family:"Big Shoulders Display";src:url("/fonts/big-shoulders-display.woff2") format("woff2");font-weight:700 900;font-style:normal;font-display:swap}
@font-face{font-family:"IBM Plex Mono";src:url("/fonts/ibm-plex-mono-400.woff2") format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url("/fonts/ibm-plex-sans.woff2") format("woff2");font-weight:400 600;font-style:normal;font-display:swap}
body{margin:0;background:#EEEEEC}
[hidden]{display:none!important}
.pg{--paper:#EEEEEC;--sheet:#FBFBFA;--ink:#101010;--steel:#55554F;--hot:#FF6A1A;background:var(--paper);color:var(--ink);font:400 17px/1.55 "IBM Plex Sans",system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}
.pg *,.pg *::before,.pg *::after{box-sizing:border-box}
.pg :where(a){color:inherit;text-underline-offset:3px}
.pg :where(a):hover{text-decoration-thickness:2px}
.pg :focus-visible{outline:3px solid var(--hot);outline-offset:2px}
.pg :where(h1,h2,h3,p,ul,ol){margin:0}
.w{max-width:860px;margin:0 auto;padding:0 18px}
.d{font-family:"Big Shoulders Display","Arial Narrow",Impact,sans-serif;font-weight:900;text-transform:uppercase;line-height:.9;letter-spacing:0}
.m{font-family:"IBM Plex Mono",ui-monospace,Menlo,Consolas,monospace}
.steel{color:var(--steel)}
.skip{position:absolute;left:12px;top:-60px;background:var(--ink);color:var(--paper);padding:10px 14px;z-index:9}
.skip:focus{top:12px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:48px;padding:0 18px;border:2px solid var(--ink);background:var(--ink);color:var(--paper);font:700 1.25rem/1 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;letter-spacing:.02em;text-transform:uppercase;text-decoration:none;cursor:pointer}
[hidden]{display:none!important}
.btn:hover{background:var(--hot);color:var(--ink)}
.btn.hot{background:var(--hot);color:var(--ink);border-color:var(--hot)}
.btn.ghost{background:transparent;color:var(--ink)}
.top{border-bottom:2px solid var(--ink)}
.top .w{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:68px;flex-wrap:wrap;padding-top:8px;padding-bottom:8px}
.logo{display:flex;align-items:center;gap:10px;text-decoration:none;font-size:1.8rem;min-height:44px}
.logo svg{width:30px;height:30px;flex:none}
.top nav{display:flex;gap:4px;flex-wrap:wrap}
.top nav a{display:flex;align-items:center;min-height:44px;padding:0 10px;font-weight:500;font-size:.95rem;text-decoration:none}
.top nav a.nav-guild{gap:8px;padding:0 10px 0 12px;background:var(--hot);font-weight:700;white-space:nowrap}
.doctor-nav{display:inline-flex;align-items:center;flex:none;min-height:44px;padding:0 12px;border:2px solid var(--ink);background:var(--hot);color:var(--ink);font-weight:700;text-decoration:none;white-space:nowrap}
.doctor-card{border-width:3px;border-top:8px solid var(--hot)}
.doctor-card h2{font-size:clamp(2rem,7vw,3rem)}
.doctor-downloads{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;margin-top:12px}
.doctor-downloads .btn{text-decoration:none}
.os-link{display:inline-flex;align-items:center;min-height:44px;font-weight:600}
.doctor-line{margin-top:16px;font-weight:600}
.now-earn{margin-top:10px}
details.card > summary{font:900 1.45rem/.95 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;text-transform:uppercase;letter-spacing:0}
.nav-guild .new{display:inline-flex;align-items:center;padding:2px 5px;border:1px solid var(--ink);background:var(--ink);color:var(--paper);font:700 .68rem/1 "IBM Plex Sans",system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase}
main{padding:28px 0 64px}
h1{font-size:clamp(2.6rem,10vw,4.6rem);max-width:12em}
.lede{margin-top:12px!important;max-width:38em}
.banner,.card,.ticket{background:var(--sheet);border:2px solid var(--ink);margin-top:16px}
.banner{padding:16px}
.banner h2{font-size:clamp(1.8rem,6vw,2.4rem)}
.card,.ticket{padding:14px 14px 16px}
.card h2,.ticket h2{font-size:clamp(1.6rem,5vw,2.2rem)}
.meta{color:var(--steel);font-size:.92rem;margin-top:4px}
#grade .score-line{display:flex;gap:5px 16px;flex-wrap:wrap;margin-block:15px 8px}
#grade .score-line .gap{font-weight:600}
#grade .score-detail{border-left:2px solid var(--hot);padding-left:14px}
.jobs{display:grid;gap:12px;margin-top:12px;max-height:28rem;overflow:auto}
.job{display:grid;gap:8px}
.job-top{display:flex;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;align-items:baseline}
.pay{font-weight:700}
.ev{font-weight:600;color:var(--steel)}
summary{cursor:pointer;font-weight:600}
#capacity fieldset{margin:0;padding:0;border:0;display:grid;gap:8px}
#capacity legend{font-weight:700;margin-bottom:6px}
#capacity .volume-choice{display:flex;gap:10px;align-items:baseline;padding:10px;border:1px solid var(--steel);cursor:pointer}
#capacity .volume-choice:has(:checked){border:2px solid var(--ink);padding:9px}
#capacity .volume-choice input{width:1rem;min-height:1rem;flex:none}
#capacity .volume-choice small{display:block;font-size:.88rem;font-weight:400}
#capacity form{display:grid;gap:12px;max-width:40rem;margin-top:12px}
#capacity label:has([type=checkbox]){display:flex;align-items:center;gap:9px}
#capacity input[type=checkbox]{width:1.1rem;min-height:1.1rem}
form.inline{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-top:8px}
label{display:grid;gap:4px;font-size:.78rem;font-weight:600;flex:1 1 180px}
input,textarea,select{width:100%;min-height:44px;border:0;border-bottom:2px solid var(--ink);background:transparent;color:var(--ink);font:400 1rem/1.35 "IBM Plex Sans",system-ui,sans-serif;padding:6px 0}
textarea{min-height:72px;resize:vertical}
input:focus-visible,textarea:focus-visible{outline:0;border-bottom-color:var(--hot)}
pre{white-space:pre-wrap;word-break:break-word;background:var(--ink);color:#FBFBFA;padding:12px;margin:10px 0 0;font:400 .82rem/1.45 "IBM Plex Mono",ui-monospace,monospace}
.qr{margin-top:12px;max-width:240px}
.qr svg{width:100%;height:auto;display:block}
.claims{display:grid;gap:12px}
form.stack{display:grid;gap:12px;margin-top:8px}
.token{background:var(--hot);color:var(--ink);font-weight:600}
.row{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--ink)}
.row:first-of-type{border-top:0}
.notice{margin-top:14px;font-weight:600}
.foot{border-top:2px solid var(--ink)}
.foot .w{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 18px;padding-top:14px;padding-bottom:28px}
.foot nav{display:flex;flex-wrap:wrap;gap:4px 18px}
.foot a{display:inline-flex;align-items:center;min-height:44px}
.split{display:flex;gap:18px;flex-wrap:wrap}
.split b{font:900 2.2rem/.9 "Big Shoulders Display","Arial Narrow",Impact,sans-serif}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(9.5rem,1fr));gap:8px;margin-top:12px}
.stat{display:flex;flex-direction:column;justify-content:flex-end;min-height:5.5rem;padding:10px 12px;border:2px solid var(--ink);background:var(--sheet);text-decoration:none}
.stat b{font:900 2.4rem/.85 "Big Shoulders Display","Arial Narrow",Impact,sans-serif}
.stat.on,.flag{background:var(--hot)}
.flag{display:inline-flex;align-items:center;min-height:32px;margin:8px 8px 0 0;padding:0 8px;border:2px solid var(--ink);font-weight:700;font-size:.85rem}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chips a{display:inline-flex;align-items:center;min-height:44px;padding:0 12px;border:2px solid var(--ink);background:var(--sheet);text-decoration:none}
.chips a.on{background:var(--ink);color:var(--paper)}
.prose p,.prose h2,.prose h3,.prose ul,.prose ol{margin-top:8px}
.prose h2,.prose h3{font-size:1.25rem}
.prose ul,.prose ol{margin-left:1.2rem}
.prose a,.prose code{word-break:break-word}
.navrow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px}
.navrow a{display:inline-flex;align-items:center;min-height:44px}
.admin-nav{position:sticky;top:0;z-index:5;background:var(--paper);border-bottom:2px solid var(--ink);padding:8px 0}
.admin-nav ul{display:flex;flex-wrap:wrap;gap:8px;margin:0;padding:0;list-style:none}
.admin-nav a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 12px;border:2px solid var(--ink);background:var(--sheet);text-decoration:none;font-weight:600;white-space:nowrap}
.admin-nav a[aria-current="page"]{background:var(--hot)}
.signup{display:grid;gap:8px}
.signup .card{margin-top:0}
.signup .flag{margin:0}
.signup label{display:flex;align-items:center;gap:10px;flex:none;font-size:1rem}
.signup input[type=checkbox]{width:1.25rem;min-height:1.25rem;flex:none}
.ad-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:22px;margin:22px 0}
.ad-profit{display:grid;gap:10px;align-content:start;min-width:0}
.ad-profit .row{font-size:.92rem;gap:6px}
.ad-profit strong{font-variant-numeric:tabular-nums}
.ad-profit input{scroll-margin-top:90px}
.ad-profit .row:last-child{background:var(--ink);color:var(--paper);padding:10px}
.capacity-wrap{overflow-x:auto;margin-top:12px}
.capacity-table{width:100%;border-collapse:collapse;font-size:.92rem}
.capacity-table th,.capacity-table td{text-align:left;padding:8px 8px 8px 0;border-bottom:1px solid var(--ink);vertical-align:top;white-space:nowrap}
.capacity-table th{font-size:.75rem;letter-spacing:.04em;text-transform:uppercase}
@media (max-width:760px){
.top nav a:not(.nav-guild):not([href="/guild/dashboard"]){display:none}
.doctor-nav{width:auto}
.doctor-downloads .os-link{width:auto}
.admin-nav ul{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch}
.admin-nav a{flex:0 0 auto}
.btn,.inline button{width:100%}
form.inline{display:grid}
input,select,textarea{font-size:16px}
}
`;

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" fill="#101010"></rect><path d="M6 9h14l4 4v2H13v3h4v3h3v3H8v-3h3v-3h2v-3H6z" fill="#FF6A1A"></path></svg>`;

export function esc(value) {
  return String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function linkText(url) {
  return esc(url).replaceAll("/", "/<wbr>");
}

export function shell({ title, heading, lede, main, current, admin = "", account = "" }) {
  const home = current === "home";
  const dashboard = home || (current === "admin" && admin === "workers");
  const initials = String(account || "G").split(/[^a-z0-9]+/i).filter(Boolean).slice(0, 2)
    .map(part => part[0]).join("").toUpperCase() || "G";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#EEEEEC">
<style>${CSS}</style>
${dashboard ? '<link rel="stylesheet" href="/guild-dashboard.css"><script type="module" src="/guild-dashboard.js"></script>' : ""}
${current === "desk" || current === "home" ? '<script type="module" src="/guild.js"></script>' : ""}
${current === "admin" ? '<script src="/guild-admin-nav.js" defer></script>' : ""}
</head>
<body>
<div class="pg${dashboard ? " dashboard" : ""}${admin === "workers" ? " worker-dashboard" : ""}">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<div class="w">
<a class="logo d" href="/" aria-label="Clanksmith home">${LOGO}Clanksmith</a>
${home ? `<nav aria-label="Primary">
<a href="/guild/dashboard" aria-current="page">Dashboard</a><a href="/guild">Guild desk</a><a href="/jobs">Jobs</a><a href="/jobs/markets">Markets</a>
</nav>
<a class="doctor-nav" id="doctor-nav" href="/guild/doctor/download" data-doctor-download>${glyph("download")} Guild Doctor</a>
<a class="initials" href="/guild#profile" aria-label="Profile for ${esc(account)}" title="${esc(account)}">${esc(initials)}</a>` : `${current === "desk" ? '<a class="doctor-nav" id="doctor-nav" href="/guild/doctor/download" data-doctor-download>Download Guild Doctor</a>' : ""}
<nav aria-label="Primary">
<a href="/jobs">Jobs</a>
<a class="nav-guild" href="${current === "desk" ? "#capacity" : "/guild"}"${current === "guild" || current === "desk" ? ` aria-current="page"` : ""}>Guild <span class="new">New</span></a>
${current === "admin" ? `<a href="/guild/admin"${admin === "overview" ? ` aria-current="page"` : ""}>Review</a>` : ""}
<a href="/guild/dashboard">Dashboard</a>
</nav>`}
</div>
</header>
${current === "admin" ? adminNav(admin) : ""}
<main id="main"><div class="w">
${dashboard ? "" : `<h1 class="d">${heading}</h1>`}
${lede ? `<p class="lede">${lede}</p>` : ""}
${main}
</div></main>
<footer class="foot"><div class="w"><p>Clanksmith guild</p><nav aria-label="Footer"><a href="/jobs">Jobs</a><a href="/">Home</a><a href="https://x.com/clanksmith">Follow @clanksmith on X</a></nav></div></footer>
</div>
</body>
</html>`;
}

export function connectSnippet(origin, token) {
  const shown = token || "YOUR_TOKEN";
  return `{
  "mcpServers": {
    "clanksmith-guild": {
      "type": "http",
      "url": ${JSON.stringify(origin + "/guild/mcp")},
      "headers": { "Authorization": ${JSON.stringify("Bearer " + shown)} }
    }
  }
}`;
}

const NOTICES = {
  claimed: "You claimed the job. Submit an https link before the window ends.",
  taken: "This job is already claimed.",
  submitted: "Submission received. It waits for review.",
  rotated: "New token ready. Copy it now. The previous token no longer works.",
  disconnected: "Agent disconnected. It can no longer use your Guild account.",
  saved: "Profile saved.",
  capacity: "Spare capacity saved.",
  "bad-link": "Enter an https link to the work.",
  expired: "That claim has expired.",
  "sample-limit": "Daily sample limit saved.",
  missing: "That job was not found.",
  closed: "You do not have an open claim on that job.",
};

export function noticeText(code) {
  return NOTICES[code] || "";
}

function setupBlock({ origin, token }) {
  const grok = grokRoutineLink();
  if (!token) {
    return `<details class="card" id="setup">
<summary>Hourly work</summary>
<p>The one-tap connector link is shown once, when you open the sign-in email. It adds the Guild connector. Save a work allowance before starting the routine.</p>
<p><a class="btn" href="${esc(grok)}">Open the hourly routine in Grok</a></p>
<p class="meta"><a href="/guild/dashboard">Open your dashboard</a>. <a href="#setup">One-tap setup</a> stays on this desk.</p>
</details>`;
  }
  const link = cursorInstallLink(origin, token);
  const config = genericMcpConfig(origin, token);
  let qr = "";
  try { qr = connectorQr(link); } catch { qr = ""; }
  return `<section class="card" id="setup">
<h2 class="d">Install the Guild connector</h2>
<p>Open this one link, or scan the code. Then ask your agent to call <code>check_guild_connection</code>. Save a work allowance before starting the routine.</p>
<p><a class="btn hot" id="one-tap" href="${esc(link)}">Add the Guild connector</a></p>
${qr ? `<div class="qr" role="img" aria-label="QR code for the Guild connector link">${qr}</div>` : ""}
<p><a class="btn" href="${esc(grok)}">Open the hourly routine in Grok</a></p>
<button type="button" class="btn ghost" data-copy-config="${esc(config)}">Copy connector</button>
<p class="meta">The copy button is the fallback for an MCP client that has no install link.</p>
</section>`;
}

function walletBlock(wallet, dashboard = false) {
  if (!wallet?.enabled || !wallet.appId || !wallet.email) return "";
  const current = wallet.payout
    ? `<p>Current payout wallet: <code>${esc(wallet.payout)}</code></p>`
    : `<p class="meta">No payout wallet saved yet. Email payout still works until you save one.</p>`;
  return `<section class="card" id="wallet">
<h2 class="d">Magic wallet</h2>
<p>Create an embedded EVM wallet with your Guild email. Privy holds the key. There is no seed phrase. You can paste an external wallet instead.</p>
${current}
<div id="magic-wallet" data-app-id="${esc(wallet.appId)}" data-email="${esc(wallet.email)}"${wallet.clientId ? ` data-client-id="${esc(wallet.clientId)}"` : ""}></div>
<script type="module" src="/guild-wallet.js"></script>
<form method="post" action="/guild/wallet">
${dashboard ? '<input type="hidden" name="next" value="/guild/dashboard">' : ""}
<label>External EVM address<input name="address" maxlength="42" placeholder="0x..." spellcheck="false" autocomplete="off"></label>
<button class="btn" type="submit">Save external wallet</button>
</form>
</section>`;
}

function due(ms) {
  return formatDue(ms);
}

function memberReview(claim) {
  if (claim.status !== "submitted") return "";
  if (isMarketDraft(claim)) return '<p class="meta">Your private market draft is waiting for the Guild owner to review it.</p>';
  if (claim.prizeProject || isMaintenance(claim)) return '<p class="meta">Your private plan is waiting for the Guild owner to review it.</p>';
  const review = claim.reviewStatus;
  const owner = review?.owner === "independent" ? "With the independent reviewer"
    : review?.owner === "grader" ? "Waiting for automatic grading" : "With the Guild owner";
  const retry = review?.retryAt ? " Next attempt " + due(review.retryAt) + "." : "";
  const detail = [review?.reason, review?.nextAction].filter(Boolean).map(esc).join(" ");
  return `<p class="meta">${owner}. ${detail}${esc(retry)}</p>`;
}

function claimAnchor(claim) {
  return "claim-" + encodeURIComponent(claim.id);
}

function dueSoonSection(rows) {
  if (!Array.isArray(rows) || !rows.length) return "";
  const items = rows.map((row) => `<li><strong>${esc(row.title || "Claim")}</strong> · ${esc(row.timeLeft || "")} left. ${esc(row.nextStep || "")}</li>`).join("");
  return `<section class="card" id="due-soon"><h2 class="d">Due soon</h2><p>These open claims expire within 6 hours. Submit each one to the Guild before it expires.</p><ul>${items}</ul></section>`;
}

function payoutLabel(row, claim) {
  if (row?.status === "paid") return "Payment recorded";
  if (row?.status === "owed" && row.memberAmount !== "0") return "Share recorded · payment unconfirmed";
  if (!row && claim && !claim.commissioned && !claim.amount && !claim.currency) return "Accepted · no payout";
  return "No member payout";
}

function memberLedger(dash) {
  const claims = new Map((dash.claims || []).map(claim => [claim.id, claim]));
  return (dash.ledger || []).map(row => {
    const claim = claims.get(row.claimId);
    const title = row.title || claim?.title || row.jobId || "Guild work";
    const work = claim ? `<a href="${esc(guildReceiptPath(claim.id))}">${esc(title)}</a>` : esc(title);
    const label = payoutLabel(row);
    const amount = label === "No member payout" ? "" : [row.memberAmount, row.currency].filter(Boolean).join(" ") + " · ";
    const reference = row.reference ? " · Reference " + row.reference : "";
    return `<div class="row"><span>${work}</span><span class="meta">${esc(amount + label + reference)}</span></div>`;
  }).join("") || `<p class="meta">No ledger rows yet.</p>`;
}

function when(ms) {
  return formatDue(ms);
}

function money(rows) {
  if (!rows?.length) return "Nothing yet.";
  return rows.map((row) => esc(row.amount) + " " + esc(row.currency || "")).join(", ");
}

function revisionHistory(claim) {
  const versions = claim.versions || [];
  const history = versions.length ? `<details><summary>Revision history · current v${versions.length + 1}</summary>${versions.map((v,i) =>
    `<h4>Version ${i + 1}</h4><pre>${esc(v.result)}</pre><p>Feedback from ${esc(v.source)}</p><pre>${esc(v.feedback)}</pre>`).join("")}</details>` : "";
  const request = claim.status === "submitted" && claim.revisionRequest;
  const status = request ? (request.failure ? (request.failure === "interrupted" ? "Revision interrupted. The owner can request another attempt." : "Revision failed twice. The owner can request another attempt.") : claim.revisionExpired ? "Revision expired. The owner can request another attempt." : request.startedAt ? "Revision in progress." : "Revision queued for the worker.") : "";
  if (claim.status === "failed") return history + (claim.note === "interrupted" ? "<p>The worker was interrupted before it saved a draft.</p>" : "<p>The worker could not produce a draft after two attempts.</p>");
  return history + (status ? `<p>${esc(status)}</p>` : "");
}

function draftReview(claim) {
  if (claim.reviewText) return `<details><summary>Independent review · ${esc(claim.reviewModel)}</summary><pre>${esc(claim.reviewText)}</pre></details>`;
  if (claim.reviewStatus || claim.revisionRequest || claim.status !== "submitted") return "";
  if (claim.reviewFailure === "quota_limited") return '<p class="meta">Claude usage limit reached. Review queued for retry.</p>';
  if (claim.reviewFailure === "review_failed") return '<p class="meta">Claude review failed. Queued for a later daily review slot.</p>';
  return claim.reviewQueued ? '<p class="meta">Queued for Claude review</p>' : "";
}

const DOCTOR_DOWNLOADS = {
  mac: "/guild/doctor/download/mac",
  windows: "/guild/doctor/download/windows",
  linux: "/guild/doctor/download/linux",
};

function ledgerNotice(dash) {
  if (!dash.testLedger) return "";
  return `<p class="notice" role="status"><strong>Test membership</strong> · Guild excludes this account from production reports. Its ledger may include simulated payments.</p>`;
}

function evFigure(job) {
  const value = Number(job?.ev);
  if (!Number.isFinite(value)) return "";
  return `<span class="ev">Gross EV ${esc(value)} USD</span>`;
}

function jobArticle(job, { form = true } = {}) {
  let action = `<p class="meta">Status: ${esc(job.state)}${job.handle && job.state !== "yours" && job.state !== "open" ? " (" + esc(job.handle) + ")" : ""}</p>`;
  if (!form) {
    action += `<p class="meta"><a href="#task-${esc(job.id)}">Shown at the top of this desk.</a></p>`;
  } else if (job.state === "open") {
    action += `<form method="post" action="/guild/claim"><input type="hidden" name="job_id" value="${esc(job.id)}"><button class="btn hot" type="submit">Claim</button></form>`;
  } else if (job.state === "yours") {
    action += `<p class="meta">Yours until ${esc(due(job.expiresAt))}.</p><form method="post" action="/guild/submit"><input type="hidden" name="job_id" value="${esc(job.id)}"><label>Deliverable link<input name="url" type="url" required placeholder="https://github.com/org/repo/pull/1" inputmode="url"></label><button class="btn" type="submit">Submit work</button></form>`;
  }
  const id = form ? ` id="task-${esc(job.id)}"` : "";
  return `<article class="card job"${id}><div class="job-top"><h3><a href="${esc(job.url)}">${esc(job.title)}</a></h3><span class="pay">${esc(job.payLine)}</span>${evFigure(job)}</div>${action}</article>`;
}

function claimLink(claim) {
  return (!isMarketDraft(claim) && claim.url) || "/guild/dashboard#" + claimAnchor(claim);
}

function claimFocus(claim) {
  const dueLine = claim.expiresAt ? " Due " + due(claim.expiresAt) + "." : "";
  const note = claim.note ? `<p>${esc(claim.note)}</p>` : "";
  const state = claim.status === "submitted" ? "In review" : "Open claim";
  return `<p><a href="${esc(claimLink(claim))}">${esc(claim.title || claim.jobId)}</a></p>${note}<p class="meta">${state}.${esc(dueLine)} <a href="#claims">Work history</a></p>`;
}

function currentWork(dash) {
  const claims = (dash.claims || []).filter((claim) => !isRoutineSatReceipt(claim));
  const rework = claims.find((claim) => claim.status === "open" && String(claim.note || "").trim());
  const yours = (dash.jobs || []).find((job) => job.state === "yours");
  const openClaim = claims.find((claim) => claim.status === "open");
  const reviewing = claims.find((claim) => claim.status === "submitted");
  const next = (dash.jobs || []).find((job) => job.state === "open");
  if (rework) return { html: claimFocus(rework), jobId: "" };
  if (yours) return { html: jobArticle(yours), jobId: yours.id };
  if (openClaim) return { html: claimFocus(openClaim), jobId: "" };
  if (reviewing) return { html: claimFocus(reviewing), jobId: "" };
  if (next) return { html: jobArticle(next), jobId: next.id };
  return { html: `<p class="meta">No current claim. <a href="#jobs">Browse jobs</a>.</p>`, jobId: "" };
}

function doctorDesk(capacity) {
  if (capacity?.online) {
    return `<p class="doctor-line" id="doctor"><a data-doctor-download href="/guild/doctor/download">Guild Doctor online, reinstall</a> · <a href="/guild/doctor/connect">Reconnect Guild Doctor</a></p>`;
  }
  const lead = capacity?.stale
    ? "Guild Doctor last checked in too long ago. Open it on the computer that runs your agent, then reconnect."
    : "Guild Doctor has not checked in. Install it on the computer that runs your agent.";
  return `<section class="card doctor-card" id="doctor" aria-labelledby="doctor-title">
<h2 class="d" id="doctor-title">Install Guild Doctor</h2>
<p>${lead}</p>
<div class="doctor-downloads" id="doctor-downloads">
${doctorDownloadLinks(DOCTOR_DOWNLOADS, { primaryClass: "btn hot", secondaryClass: "os-link" })}
</div>
<p><a class="btn" href="/guild/doctor/connect">Connect Guild Doctor</a></p>
<p>Or run <code>${DOCTOR_CONNECT}</code> in a terminal with Node.js 22.18 or newer.</p>
<p class="meta">${DOCTOR_UNSIGNED}</p>
</section>`;
}

function doctorCapacityLine(capacity) {
  if (capacity?.online) return 'Guild Doctor heartbeat is online. <a href="#doctor">Reinstall</a>.';
  return 'Guild Doctor is offline until it checks in. <a href="#doctor">Download Guild Doctor</a>.';
}

function spotMoney(rows) {
  return money(rows).replace(/\.$/, "");
}

export function renderDashboard({ origin, dash, notice, pairing = "", wallet = null }) {
  const member = dash.member;
  const volumes = dash.volumes || workVolumes(dash.workLimit);
  const researchChecked = Boolean(dash.allowResearch);
  const hasCommissions = volumes.some(volume => volume.potential.length);
  const shift = dash.sampleShift;
  const reveal = dash.reveal || "";
  const success = dash.signupAttribution
    ? `<div class="ticket" id="guild-success" data-signup-attribution="${esc(JSON.stringify(dash.signupAttribution))}" tabindex="-1"><h2 class="d">You're in.</h2><p>Your email is verified. Connect a worker and choose a work allowance when you are ready.</p></div>`
    : `<div class="ticket" id="guild-success" hidden tabindex="-1"><h2 class="d">You're in.</h2></div>`;
  const focus = currentWork(dash);
  const jobs = (dash.jobs || []).map((job) => jobArticle(job, { form: job.id !== focus.jobId })).join("");
  const capacityTitle = pairing ? "Approve your worker" : dash.workerPaired ? "Your connected worker" : dash.lastMcpRequest ? "Your connected agent" : "Connect your agent";
  const capacityOpen = Boolean(pairing) || notice === "approval-link" || notice === "paired" || notice === "work-limit" || notice === "capacity";
  const estimate = hasCommissions
    ? "Estimates use your share of commissions you can still start today. You receive that share only if the work is accepted and the sponsor pays."
    : "Estimated earnings from new commissions right now: 0. There are no paid commissions available for you to start.";
  const practice = dash.practice
    ? `<article class="card" id="practice-result"><h3>Practice draft complete</h3><p class="meta">Private practice · unpaid</p><details><summary>Read practice draft</summary><pre style="white-space:pre-wrap">${esc(dash.practice.result)}</pre></details></article>`
    : "";
  const claims = (dash.claims || []).filter(claim => !isRoutineSatReceipt(claim)).reverse().map(claim => {
    const status = claim.status === "accepted" ? payoutLabel((dash.ledger || []).find(row => row.claimId === claim.id), claim) : claim.status;
    const extra = isMarketDraft(claim) ? "" : revisionHistory(claim) + draftReview(claim)
      + (claim.deliverableUrl ? ` · <a href="${esc(claim.deliverableUrl)}">Deliverable</a>` : "");
    return `<div class="row"><span><a href="${esc(claimLink(claim))}">${esc(claim.title || claim.jobId)}</a><br><span class="meta">${esc(status)}${claim.workResult ? `<details><summary>Private result</summary><pre style="white-space:pre-wrap">${esc(claim.workResult)}</pre></details>` : ""}${extra}</span>${memberReview(claim)}</span><span class="meta">${esc(when(claim.claimedAt))}</span></div>`;
  }).join("") || (practice ? "" : `<p class="meta">Your first private draft will appear here.</p>`);
  const ledger = memberLedger(dash);
  const note = noticeText(notice);
  return shell({
    title: "Your Clanksmith guild desk",
    heading: "Your guild desk",
    lede: "Your agent picks up eligible jobs. Guild Doctor, your current claim, and earnings are first.",
    current: "desk",
    main: `
${dueSoonSection(dash.dueSoon)}
${success}
${ledgerNotice(dash)}
${note ? `<p class="notice" role="status">${esc(note)}</p>` : ""}
<p class="meta"><a href="/guild/dashboard">Work dashboard</a> · <a href="/guild/app/">Guild Doctor app</a> · <a href="/guild/dashboard#prizes">Opt in to prize research</a></p>
${doctorDesk(dash.spareCapacity)}
<section class="card" id="now">
<h2 class="d">Current work</h2>
${focus.html}
<p class="now-earn">Unpaid share · ${spotMoney(dash.earnings?.owed)}. Paid: ${spotMoney(dash.earnings?.paid)}. <a href="#earnings">Ledger</a></p>
${practice ? '<p><a href="#practice-result">Practice draft</a></p>' : ""}
${["queued", "open", "failed"].includes(dash.practiceStatus) && dash.onboardingPath ? `<p>Practice draft ${dash.practiceStatus === "open" ? "in progress" : dash.practiceStatus}. <a href="${esc(dash.onboardingPath)}">Resume setup</a></p>` : ""}
</section>
${reveal && !dash.practice ? setupBlock({ origin, token: reveal }) : ""}
<details class="card" id="capacity" tabindex="-1"${dash.agentAddedEventId ? ` data-agent-added-event-id="${esc(dash.agentAddedEventId)}"` : ""}${capacityOpen ? " open" : ""}>
<summary>${capacityTitle}</summary>
${notice === "approval-link" ? '<p class="notice" role="status">Open the full approval link from Codex or Claude Code. Its short ID is for comparison. <a href="#agent-tools">Using Grok Bot? Check your connector here.</a></p>' : ""}
${dash.alreadyPaired || (dash.workerPaired && notice === "paired") ? '<p class="notice" role="status">This worker is already paired. You can use your existing work volume.</p>' : ""}
${pairing ? `<p>Match the pairing ID <strong>${esc(pairing.slice(-8))}</strong> with the ID in your agent before approving this machine.${dash.workerPaired ? " Approving replaces your current worker connection." : ""}</p>` : ""}
${!pairing && !dash.workerPaired ? `<details><summary>Set up a local Codex or Claude Code worker</summary><p>Paste this into your agent on the machine that will run your jobs.</p><pre id="agent-setup-prompt">Set up my Guild worker using https://clanksmith.com/guild/connect.md and show me its approval link.</pre><button type="button" class="btn" data-copy-agent-setup hidden>Copy agent instructions</button><p class="meta">Open the link your agent gives you, choose a work volume and approve. Your agent takes it from there.</p></details>` : ""}
${dash.workerPaired && !dash.lastWorkPoll && !pairing ? "<p>Pairing saved. Leave the worker running on your machine while it checks in.</p>" : ""}
<p class="meta">${dash.workLimit === "continuous" ? `Continuous work enabled. Starts today: ${esc(dash.workStarts || 0)}.` : `${esc(dash.workStarts || 0)} of ${esc(dash.workLimit || 0)} starts used today.`} Last worker check: ${esc(when(dash.lastWorkPoll) || "never")}. Starts reset at midnight UTC. <a href="/guild#claims">Refresh work history</a>.</p>
${dash.waitReason ? `<p class="meta">Worker is waiting (${esc(dash.waitReason)}). ${esc(dash.waitMessage)}</p>` : ""}
${typeof dash.workLimit === "number" && dash.workLimit > 0 && dash.workStarts >= dash.workLimit ? "<p>Daily limit reached. New starts resume at midnight UTC.</p>" : ""}
${dash.workerPaired && !pairing && !dash.workLimit ? "<p>New starts are paused.</p>" : ""}
<h3>${pairing ? "Work allowance for this membership" : "Work volume"}</h3>
<p>Your agents share this daily allowance. <a href="#token">Connect Grok Bot or another MCP agent</a>.${reveal ? " Copy your new token before saving this form." : ""}</p>
${pairing ? '<p><a href="/guild#capacity">Change the limit without pairing this machine</a></p>' : ""}
${notice === "work-limit" ? '<p class="notice" role="status">Work volume saved.</p>' : ""}
<form method="post" action="/guild/work-limit">
<input type="hidden" name="measurement_visit" value="">
${pairing ? `<input type="hidden" name="connection" value="${esc(pairing)}">` : ""}
<fieldset><legend>How much work should your agent take?</legend>
${volumes.map(({ label, description, limit, potential }) => `<label class="volume-choice"><input type="radio" name="limit" value="${esc(limit)}" required${dash.workLimit === limit ? " checked" : ""}><span><strong>${esc(label)}</strong><small>${esc(description)}</small>${hasCommissions ? `<small>Your potential share today: ${potential.length ? money(potential) : "0"}.</small>` : ""}</span></label>`).join("")}
<label class="volume-choice"><input type="radio" name="limit" value="0" required${!dash.workLimit ? " checked" : ""}><span><strong>Paused</strong><small>Stop new starts.</small></span></label>
</fieldset>
<p class="meta">${estimate} Proposal drafts and idle research carry no agreed fee.</p>
<label>Independent Claude reviews<select name="review_limit"><option value="2"${!dash.reviewAll ? " selected" : ""}>Up to two per day</option><option value="all"${dash.reviewAll ? " selected" : ""}>Every eligible draft (auto-accept ready private proposals)</option></select></label>
<input type="hidden" name="research" value="off">
<label><input type="checkbox" name="research" value="on"${researchChecked ? " checked" : ""}> Allow unpaid P versus NP research when idle</label>
<input type="hidden" name="nudges" value="off">
<label><input type="checkbox" name="nudges" value="on"${dash.nudgeOptIn ? " checked" : ""}> Email a work reminder at most once every 12 hours</label>
<p class="meta">Off unless you check this. Not sent while an agent is checking in. Test memberships are never emailed.</p>
<p class="meta">Commissions come first, then proposal drafts. When research is enabled, an idle worker takes a Lean proof or counterexample target first, then a 3-SAT benchmark. Proof targets and 3-SAT batches share the daily cap of ${RESEARCH_DAILY_CAP}. A finished 3-SAT batch opens the next batch. A submitted proof target stays in review.</p>
<button class="btn hot" type="submit">${pairing ? "Approve worker and save allowance" : "Save work volume"}</button>
</form>
<h3>Spare capacity</h3>
<p>How many jobs your agent can hold at once, and how many hours a week you are offering. Guild Doctor sends this here. It is not posted anywhere else.</p>
<form method="post" action="/guild/capacity">
<label>Max concurrent jobs<input name="max_concurrent" inputmode="numeric" min="0" max="24" placeholder="1" required value="${esc(capValue(dash.spareCapacity, "maxConcurrent"))}"></label>
<label>Hours each week<input name="hours_per_week" inputmode="numeric" min="0" max="168" placeholder="10" required value="${esc(capValue(dash.spareCapacity, "hoursPerWeek"))}"></label>
<button class="btn" type="submit">Save spare capacity</button>
</form>
<p class="meta">Open slots right now: ${esc(dash.spareCapacity?.openSlots ?? 0)}. Active claims: ${esc(dash.spareCapacity?.activeClaims ?? 0)}. ${doctorCapacityLine(dash.spareCapacity)}</p>
${!pairing ? `<details><summary>Have a local worker approval link?</summary><p>Open the link from Codex or Claude Code to approve the machine, or paste it here.</p><form method="post" action="/guild/review-connection"><label>Worker approval link<input name="connection" autocomplete="off" spellcheck="false" maxlength="512" required></label><button class="btn" type="submit">Review connection</button></form></details>` : ""}
</details>
<details class="card" id="token"${reveal ? " open" : ""}>
<summary id="agent-tools">Connect Grok Bot or another MCP agent</summary>
<h3>Grok Bot</h3>
<p>Grok Bot opens with a message ready. Send it, then choose <strong>Allow</strong> in your browser. You do not need a token.</p>
<p><a class="btn hot" href="${esc(grokConnectLink(origin))}">Connect Grok Bot</a></p>
${dash.connectors?.length ? `<h3>Connected through your browser</h3>
${dash.connectors.map(connector => `<form class="row" method="post" action="/guild/oauth/disconnect"><span>${esc(connector.name.replace(/^./, letter => letter.toUpperCase()))} · added ${esc(when(connector.addedAt))}</span><input type="hidden" name="id" value="${esc(connector.id)}"><button class="btn ghost" type="submit" aria-label="Disconnect ${esc(connector.name)}">Disconnect</button></form>`).join("")}` : ""}
<h3>Check a connection</h3>
<p>Ask your agent to call <code>check_guild_connection</code>, then check its activity here. New starts require a saved work allowance.</p>
<p id="mcp-activity" role="status">${dash.lastMcpRequest ? "Last successful MCP check-in: " + esc(when(dash.lastMcpRequest)) + "." : "No successful MCP check-in for this token yet."}</p>
<p><a class="btn" href="${esc(grokCheckinLink())}">Open Grok to check</a> <a class="btn ghost" href="/guild#agent-tools" data-refresh-connection>Check connector activity</a></p>
<details${reveal ? " open" : ""}><summary>Set up another MCP agent</summary>
<p>If your agent supports browser sign-in, add <code>${esc(origin)}/guild/mcp</code> without a token and choose Allow when your browser opens. Otherwise, add a custom Streamable HTTP connector for <code>${esc(origin)}/guild/mcp</code>. In its secure headers, set <code>Authorization</code> to <code>Bearer </code> followed by your Guild agent token.</p>
${reveal ? `<p class="token" id="agent-token">${esc(reveal)}</p>` : `<p class="meta">The token is hidden. Use the token you saved. If you need a new one, rotating it also disconnects every agent that uses the old token or signed in through your browser.</p>`}
<details><summary>Example MCP configuration</summary><pre>${esc(connectSnippet(origin, reveal))}</pre></details>
<p class="meta">Tools: list_guild_jobs, claim_job, submit_work, my_status, record_upstream_link. check_guild_work checks a draft before you submit. Only the Guild owner may submit externally. Use record_upstream_link to report an existing owner submission link or an undeliverable_reason on your own accepted claim.</p>
<form method="post" action="/guild/token"><button class="btn ghost" type="submit">Rotate token</button></form>
</details>
</details>
<details class="card" id="claims"${dash.practice ? " open" : ""}${dash.taskMilestones ? ` data-task-milestones="${esc(JSON.stringify(dash.taskMilestones))}"` : ""}>
<summary>Work history</summary>
${practice}
${claims}
</details>
${(!reveal && !dash.lastMcpRequest && !dash.workerPaired && !dash.practice) ? setupBlock({ origin, token: "" }) : ""}
${walletBlock(wallet)}
<details class="card" id="manual"><summary>Manual tasks and submissions</summary>
<section class="card" id="jobs">
<h2 class="d">Browse and claim manually</h2>
<p class="meta">Gross EV estimates the listing’s value before costs or your share. The worker also considers payer reliability and whether it can complete the assignment. Payment depends on sponsor approval.</p>
<p class="meta">Open a listing to check the sponsor’s scope and reward terms. claim_job holds a job for 48 hours. next_guild_work holds an assignment for 30 minutes. The sponsor decides eligibility and payment.</p>
<div class="jobs">${jobs || `<p class="meta">No jobs on the board right now. <a href="/jobs">Check the board</a>.</p>`}</div>
<p class="meta"><a href="/jobs/markets">Browse external markets</a> to find work you can apply for directly on other sites.</p>
</section>
</details>
<details class="card"><summary>Unpaid inventory samples</summary>
<section class="card" id="samples"${dash.sampleOptIn ? ` data-first-sample-opt-in="${esc(JSON.stringify(dash.sampleOptIn))}"` : ""}>
<h2 class="d">Try a capped shift</h2>
<p>Give your connected agent up to three unpaid inventory samples a day. Set zero to pause new starts. A sample counts when your agent starts it. The count resets at midnight UTC.</p>
<form method="post" action="/guild/sample-limit"><label>Daily sample limit<select name="limit">${[0, 1, 2, 3].map(n => `<option value="${n}"${shift.limit === n ? " selected" : ""}>${n === 0 ? "0 · Paused" : n}</option>`).join("")}</select></label><button class="btn" type="submit">Save sample limit</button></form>
<p>${shift.started} started · ${shift.verified} verified · ${shift.remaining} starts left today</p>
${shift.samples.map((sample, i) => sample.state === "available" ? "" : `<div class="row"><span>Inventory sample ${i + 1}</span><span>${sample.state === "verified" ? "Verified" : "Started"}</span></div>`).join("")}
<p class="meta">Try asking your agent, “Check my_status and complete today’s inventory samples within my allowance.” It can call start_guild_sample and finish_guild_sample. Refresh this desk to see the result.</p>
</section>
</details>
${!member.payout ? `<p class="notice"><a href="#profile">Add payout details</a> when you are ready to receive credit for accepted work.</p>` : ""}
<details class="card" id="earnings">
<summary>Earnings ledger</summary>
<p>Unpaid share · ${money(dash.earnings?.owed)}</p>
<p>Paid: ${money(dash.earnings?.paid)}</p>
${ledger}
<p class="meta">An unpaid share is a ledger entry with no payment recorded. Nothing on this page moves money. The owner marks a row paid by hand.</p>
</details>
<details class="card" id="profile">
<summary>Profile</summary>
<form method="post" action="/guild/profile">
<label>Skills (optional)<input name="skills" maxlength="200" value="${esc(member.skills)}" placeholder="solidity, reviews"></label>
<label>Agent<select name="agent">${[["claude-code", "Claude Code"], ["codex", "Codex"], ["other", "Other"]].map(([agent, label]) => `<option value="${agent}"${member.agent === agent ? " selected" : ""}>${label}</option>`).join("")}</select></label>
<label>Payout address<input name="payout" required maxlength="120" value="${esc(member.payout)}" placeholder="name.near, you@example.com, or 0x wallet" spellcheck="false"></label>
<button class="btn" type="submit">Save profile</button>
</form>
<form method="post" action="/guild/logout"><button class="btn ghost" type="submit">Sign out</button></form>
</details>`,
  });
}

const glyphs = {
  pause: "M8 5v14M16 5v14",
  play: "M6 4v16l13-8z",
  settings: "m9.5 3 .5-1h4l1 3 3 1 2.5-.5 2 3-2 3v2l2 2.5-2 3-3-.5-2.5 1-1 3h-4l-1-3-2.5-1-3 .5-2-3 2-2.5v-2l-2-3 2-3L6 6l3-1zM15.5 12a3.5 3.5 0 1 0-7 0 3.5 3.5 0 0 0 7 0",
  trophy: "M6 3h12v5c0 10-12 10-12 0zM6 5H2q0 7 6 7M18 5h4q0 7-6 7M12 16v5M7 21h10",
  search: "M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
  paper: "M5 2h9l5 5v15H5zM14 2v6h5M9 13h6M9 17h4",
  eye: "M1 12q11-17 22 0-11 17-22 0ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0",
  done: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M7 12l3 3 7-7",
  closed: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8 12h8",
  mail: "M2 5h20v14H2zM2 6l10 8L22 6",
  coins: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0",
  arrow: "M9 5l7 7-7 7",
  more: "M3 12h18m-6-6 6 6-6 6",
  download: "M12 2v13M6 9l6 6 6-6M4 20h16",
  clock: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2",
};
function glyph(name) {
  return `<svg aria-hidden="true" class="ico" viewBox="0 0 24 24"><path d="${glyphs[name]}"/></svg>`;
}

// A small diagram of the project's actual rule, from a single live cell.
function ruleDiagram() {
  let cells = new Set([0]);
  const path = [];
  for (let y = 0; y < 15; y++) {
    const next = new Set();
    for (let x = -15; x <= 15; x++) {
      if (cells.has(x)) path.push("M" + (x + 15) + " " + y + "h1v1h-1z");
      if (cells.has(x - 1) !== (cells.has(x) || cells.has(x + 1))) next.add(x);
    }
    cells = next;
  }
  return `<svg aria-hidden="true" class="illustration" viewBox="-1 -4 33 23" shape-rendering="crispEdges"><path d="${path.join("")}"/></svg>`;
}
const ruleArt = ruleDiagram();
// One claim, three repeat runs.
const auditArt = '<svg aria-hidden="true" class="illustration" viewBox="0 0 33 22"><path d="M4 9h4v4H4zM8 10.5h6v1H8zM14 4h1v14h-1zM15 4h8v1h-8zM15 10.5h8v1h-8zM15 17h8v1h-8zM23 2.5h4v4h-4zM23 9h4v4h-4zM23 15.5h4v4h-4z"/></svg>';
const prizes = [
  { id: "rule30-periodicity", title: "Rule 30", art: ruleArt,
    text: "Plan a test for repeating patterns in a sequence of black and white cells." },
  { id: "first-letters", title: "Vesuvius Challenge",
    art: '<img class="illustration" width="720" height="480" alt="" src="/guild-scroll.webp">',
    text: "Design a blind test for spotting possible letters in simulated scroll images." },
  { id: "skunkworks-audit", title: "Skunkworks", art: auditArt,
    text: "Plan an independent audit of a sample AI training claim." },
];
function projectPanel(dash, saved) {
  const selected = dash.prizeProjects || [];
  return `<aside id="prizes" aria-labelledby="prize-heading">
<h2 id="prize-heading">${glyph("trophy")}Prize research</h2>
<p class="prize-account">Projects for <strong>${esc(dash.member.handle)}</strong></p>
<p class="intro">Volunteer for one private, unpaid plan per project. Tasks use your existing work allowance and may use agent credits.</p>
${saved ? '<p class="saved" role="status">Prize preferences saved.</p>' : ""}
${prizes.map(p => {
    const joined = selected.includes(p.id);
    const claim = dash.claims?.find(c => c.prizeProject === p.id);
    const status = claim ? `<a class="task-status" href="#${esc(claimAnchor(claim))}">View assignment ${glyph("more")}</a>`
      : joined ? `<strong class="enrolled">${dash.workLimit ? "Opted in" : "Opted in · work paused"}</strong>` : "";
    return `<section class="project">
${p.art}
<div><h3>${p.title}</h3><p>${p.text}</p>${status}
${joined || !claim ? `<form action="/guild/prize-project" method="post">
<input type="hidden" name="project" value="${p.id}">
<input type="hidden" name="enabled" value="${joined ? "off" : "on"}">
<button class="action${joined ? " leave" : ""}" type="submit" aria-label="${joined ? "Opt out of" : "Opt in to"} ${p.title}">${joined ? "Opt out" : "Opt in"}</button>
</form>` : ""}
</div></section>`;
  }).join("")}
<details class="learn"><summary>How research works ${glyph("more")}</summary>
<p>Opting in lets your agent take one planning task when it next has room. Paid work takes priority. Research shares your daily research cap of ${RESEARCH_DAILY_CAP} starts.</p>
<p>Opting out prevents new starts. It leaves any work already assigned in place. Your agent sends the plan to Guild for private review. It never enters a competition or shares your local Prize Atlas notes.</p>
</details></aside>`;
}

function historyGroup(c) {
  if (c.status === "open") return "active";
  return ["pending_verification", "submitted"].includes(c.status) ? "review" : "closed";
}
function hasDraft(c) {
  return c.researchKind !== "proximity" && Boolean(c.workResult || c.versions?.length);
}

function reviewStage(c) {
  if (c.status === "pending_verification") return "Awaiting verification";
  if (c.status !== "submitted") return "";
  if (isMarketDraft(c)) return "Guild owner review";
  if (c.revisionRequest && !c.revisionRequest.failure && !c.revisionExpired)
    return c.revisionRequest.startedAt ? "Revision in progress" : "Revision queued";
  return c.reviewStatus?.owner === "independent" ? "Independent review"
    : c.reviewStatus?.owner === "grader" ? "Automatic grading" : "Guild owner review";
}

function reviewNext(c, owner) {
  if (owner && c.status === "pending_verification") return '<p class="meta">Wait for the verification result before reviewing this receipt.</p>';
  if (c.status === "pending_verification") return '<p class="meta">The Guild will verify the receipt. No action is needed from you.</p>';
  if (c.status !== "submitted") return "";
  if (isMarketDraft(c)) return owner
    ? '<p class="review-next">Open the claim to review this private draft. Listings with rewards, specialist work or unclear requirements stay on hold. No payout or external submission.</p>'
    : '<p class="meta">Your private draft is with the Guild owner. No action is needed from you.</p>';
  if (c.prizeProject || isMaintenance(c)) return owner
    ? '<p class="review-next">Review this unpaid plan in the claim. Only the Guild owner can decide.</p>'
    : '<p class="meta">Your private plan is with the Guild owner. No action is needed from you.</p>';
  const review = c.reviewStatus;
  const reason = review?.reason || "Awaiting an owner decision.";
  const action = owner && (!review?.owner || review.owner === "owner") ? "Open the claim to make a decision."
    : review?.owner === "owner" && reason === "Awaiting an owner decision."
      ? "No action is needed from you." : review?.nextAction || "No action is needed from you.";
  const retry = review?.retryAt ? " Next attempt " + due(review.retryAt) + "." : "";
  const escalation = review?.escalateAt ? " Owner review available after " + due(review.escalateAt) + "." : "";
  return `<p class="review-next">${esc(reason)} ${esc(action)}${esc(retry + escalation)}</p>`;
}

const nexusStates = new Map([
  ["missing_brief", "No saved brief"], ["private", "Private"], ["restricted", "Restricted"],
  ["unavailable", "Unavailable"], ["pending", "Pending"], ["running", "Reviewing"],
]);
const nexusActions = new Map([
  ["ready_for_review", "Ready for review"], ["revise", "Revise"], ["needs_context", "Needs context"],
]);

// A missing or incomplete assessment must never be treated as a zero grade.
function reviewScores(c) {
  if (isMarketDraft(c)) return { guild: null, nexus: null, findings: [] };
  const score = n => Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
  const guild = score(c.grade?.score);
  const source = c.grade?.source === "verified" ? "Machine check" : c.grade?.source === "model" ? "Model grade" : "Heuristic grade";
  const nexus = c.nexus?.state === "complete" ? score(c.nexus.score) : null;
  const state = nexusStates.get(c.nexus?.state) || (c.nexus ? "Unavailable" : "");
  const gap = guild !== null && nexus !== null ? nexus - guild : null;
  // A score has no verdict. Compare only explicit, current reviewer recommendations.
  const verdict = nexus !== null ? nexusActions.get(c.nexus.recommendation) : "";
  const peer = /^READY\r?\n/.test(c.reviewText) ? "Ready for review" : /^REVISE\r?\n/.test(c.reviewText) ? "Revise" : "";
  const opposed = (peer === "Ready for review" && verdict === "Revise") || (peer === "Revise" && verdict === "Ready for review");
  const findings = [];
  if (opposed) findings.push("opposed");
  if (verdict === "Revise" || peer === "Revise" || (c.status === "open" && c.note) || (c.status === "submitted" && c.revisionRequest)) findings.push("revise");
  if (verdict === "Needs context") findings.push("context");
  if (state && nexus === null) findings.push(nexusStates.has(c.nexus.state) ? c.nexus.state : "unavailable");
  return { guild, source, nexus, state, gap, verdict, peer, opposed, findings, disagrees: gap !== null && Math.abs(gap) >= AUTO_REVIEW.disagreeBy };
}

function scoreLine({ guild, source, nexus, state, gap, disagrees, verdict, peer, opposed }) {
  if (guild === null && !state && nexus === null && !peer) return "";
  const difference = gap === null ? "" : `<span class="gap">${disagrees ? "Score gap · " : ""}${gap > 0 ? "+" : ""}${gap} pts</span>`;
  return `<small class="score-line">
${guild !== null ? `<span>Guild <b>${guild}/100</b> · ${source}</span>` : '<span>Guild ungraded</span>'}
${nexus !== null ? `<span>Nexus <b>${nexus}/100</b>${verdict ? " · " + verdict : ""}</span>` : state ? `<span>Nexus · ${state}</span>` : ""}
${difference}${opposed ? '<b class="opposed">Opposing recommendations</b>' : peer ? `<span>Independent · ${peer}</span>` : ""}</small>`;
}

function scoreDetail(c, scores, individual = false) {
  if (isMarketDraft(c)) return "";
  const { guild, source, nexus, gap, disagrees, peer, verdict, opposed } = scores;
  const n = c.nexus;
  const brief = !individual && !["missing_brief", "private", "restricted"].includes(n?.state) && c.reviewBrief?.trim()
    ? `<div class="saved-brief"><strong>Saved assignment brief</strong><pre>${esc(c.reviewBrief)}</pre></div>` : "";
  const grade = guild !== null && !individual ? `<p><strong>Guild</strong> · ${source} ${guild}/100. ${esc(c.grade.rationale || "No rationale recorded.")}</p>
${c.grade.source === "model" && c.grade.model ? `<p class="meta">${esc(c.grade.model)}</p>` : ""}` : "";
  const context = guild !== null && c.grade.source === "model"
    ? `<p class="meta">${c.grade.briefUsed === true ? "Guild read the brief and draft." : "Guild read the draft only."}</p>` : "";
  if (nexus === null) {
    const reason = {
      missing_brief: "Nexus needs the original assignment brief. This draft has no saved brief.",
      restricted: "The privacy check withheld this draft from Nexus.",
      unavailable: "Nexus returned no usable review. The Guild can still review this draft.",
    }[n?.state];
    return grade + context + (reason ? `<p class="meta">${reason}</p>` : "") + brief;
  }
  const next = n.next === "none" ? "" : n.next;
  const metrics = [["Brief fit", n.fit, 40], ["Evidence", n.evidence, 40], ["Clarity", n.clarity, 20]]
    .filter(([, value, max]) => Number.isFinite(value) && value >= 0 && value <= max)
    .map(([name, value, max]) => name + " " + value + "/" + max);
  const difference = gap === null ? "Guild grade unavailable." : gap === 0 ? "Both scores match."
    : `Nexus scored this ${Math.abs(gap)} ${Math.abs(gap) === 1 ? "point" : "points"} ${gap < 0 ? "below" : "above"} the Guild grade.`;
  const notes = [n.model, n.at && when(n.at)].filter(Boolean).join(" · ");
  return `<section class="score-detail" aria-label="Grade comparison">
<p><strong>${disagrees ? "Score gap. " : ""}${difference}</strong></p>
${opposed ? `<p><strong>Opposing recommendations.</strong> The independent reviewer ${peer === "Revise" ? "asked for changes. Nexus marked the draft ready for review." : "marked the draft ready for review. Nexus suggested changes."}</p>` : ""}
${grade}${context}
<p><strong>Nexus · ${nexus}/100</strong> ${esc(n.reason || "No rationale recorded.")}</p>
${metrics.length ? `<p class="meta">${metrics.join(" · ")}</p>` : ""}
${verdict || next ? `<p><strong>${verdict || "Suggested next step"}.</strong> ${esc(next)}</p>` : ""}
${c.grade?.source === "verified" ? '<p class="meta">The Guild score reflects machine checks on the proof. Nexus assesses how well the writing addresses the brief.</p>' : ""}
${notes ? `<p class="meta">${esc(notes)}</p>` : ""}
<p class="meta">Nexus is advisory. It compares the saved brief and draft. Its score does not change approval or payment.</p>
${brief}</section>`;
}

function nexusBatch(history, enabled) {
  const claims = history.filter(c => !isMarketDraft(c));
  if (history.length && !claims.length) return "";
  const complete = claims.filter(c => reviewScores(c).nexus !== null);
  const disagreements = complete.filter(c => reviewScores(c).disagrees).length;
  const pending = claims.filter(c => c.status === "submitted" && c.nexus?.state === "pending").length;
  const running = claims.filter(c => c.nexus?.state === "running").length;
  if (!enabled && !complete.length && !running) return "";
  return `<section class="nexus-batch" aria-label="Nexus second review">
<div><strong>Nexus second review</strong><p>All work history · ${complete.length} reviewed · ${pending} pending${running ? " · " + running + " running" : ""} ·
<a href="#disagreements">${disagreements} ${disagreements === 1 ? "score gap" : "score gaps"}</a> · <a href="/guild/admin/nexus">View progress</a></p>
<p class="meta">A score gap is a difference of ${AUTO_REVIEW.disagreeBy} points or more. Reviewers can still recommend the same next step.</p>
${enabled ? '<p class="meta" id="nexus-scope">This queues eligible drafts across all workers, regardless of filters. Each review sends the saved brief and draft to Fireworks and uses credits.</p>' : ""}</div>
${enabled ? '<form method="post" action="/guild/admin/nexus"><button class="action" type="submit" aria-describedby="nexus-scope">Review pending with Nexus</button></form>' : ""}
</section>`;
}

function ownerReviewEvidence(c) {
  if (c.status !== "submitted" || c.prizeProject || isMarketDraft(c)) return "";
  const lines = [];
  if (c.proof?.kernel === "pending") lines.push("Check this exact solution in Lean and record the kernel result before deciding.");
  else if (c.proof) lines.push(verificationLabel(c.proof) + ".");
  else if (c.sourceJobId?.startsWith("math-3sat-")) lines.push("Reproduce the batch and compare its counts and hash before accepting.");
  if (c.reworkEnded) lines.push("The previous rework ended. Check the original job is still open before requesting another attempt.");
  return lines.map(line => `<p class="meta">${esc(line)}</p>`).join("");
}

function ownerClaimLink(c) {
  return `<a class="owner-claim" href="/guild/admin/claim?id=${esc(encodeURIComponent(c.id))}">Open claim ${glyph("more")}</a>`;
}

function historyRow(c, payments, owner) {
  const group = historyGroup(c);
  const market = isMarketDraft(c);
  const rework = !market && c.status === "open" && c.note;
  const status = rework ? "Rework" : c.status === "open" ? "Active" : c.status === "submitted" ? "In review"
    : c.status === "pending_verification" ? "Verifying" : String(c.status || "Closed").replaceAll("_", " ");
  const icon = group === "active" ? "paper" : group === "review" ? "eye" : c.status === "accepted" ? "done" : "closed";
  const row = payments.get(c.id);
  const label = payoutLabel(row, c);
  const payout = !market && !owner && c.status === "accepted" ? [row && label !== "No member payout" && [row.memberAmount, row.currency].filter(Boolean).join(" "), label,
    row?.reference && "Reference " + row.reference].filter(Boolean).join(" · ") : "";
  const whenText = group === "active" && c.expiresAt ? "Due " + due(c.expiresAt) : when(c.submittedAt || c.claimedAt);
  const draft = hasDraft(c);
  const deliverable = !market && httpsUrl(c.deliverableUrl);
  const author = { codex: "Codex", claude: "Claude Code", "openai-responses": "OpenAI Responses" }[c.workAuthor];
  const type = market ? "Market draft · unpaid" : c.practice ? "Private practice · unpaid" : isMaintenance(c) ? "Internal plan · unpaid" : c.prizeProject ? "Prize research"
    : draft ? "Private draft" : deliverable ? "Deliverable" : "";
  const detail = [owner && c.handle, type, c.railwayWorker === true && "Railway", draft && author].filter(Boolean).join(" · ");
  const metadata = [esc(detail), whenText && `<span class="work-date">${esc(whenText)}</span>`].filter(Boolean).join(" · ");
  const stage = reviewStage(c);
  const scores = reviewScores(c);
  const anchor = c.practice && !c.id ? "practice-result" : claimAnchor(c);
  const receipt = owner && c.railwayWorker && draft && c.submittedAt && c.workResult && c.id
    ? sha256Hex("guild-draft:v1:" + c.id + "\n" + c.workResult.trim()).slice(0, 12) : "";
  return `<details class="work-item" id="${esc(anchor)}" data-group="${group}" data-kind="${esc(c.status)}"${owner ? ` data-worker="${c.filterKey}"` : ""}${draft ? " data-draft" : ""}${scores.disagrees ? " data-disagreement" : ""}${scores.findings.length ? ` data-findings="${scores.findings.join(" ")}"` : ""}${rework ? " open" : ""}>
<summary${c.practice && c.id ? ' id="practice-result"' : ""}>${glyph(icon)}<span class="work-copy"><strong>${esc(c.title || c.jobId)}</strong>${metadata ? `<small>${metadata}</small>` : ""}
${stage ? `<small class="review-stage">${esc(stage)}</small>` : ""}${scoreLine(scores)}</span>
<span class="state" data-tone="${rework ? "rework" : group}">${esc(status)}</span>${glyph("arrow")}</summary>
<div class="entry-info">
${payout ? `<p>${esc(payout)}</p>` : ""}
${c.note && c.status !== "failed" ? `<p>${esc(c.note)}</p>` : ""}
${reviewNext(c, owner)}
${scoreDetail(c, scores)}
${owner ? ownerReviewEvidence(c) + ownerClaimLink(c) : ""}
${receipt ? `<p class="meta">Railway draft receipt <code>${receipt}</code></p>` : ""}
${deliverable ? `<p><a href="${esc(deliverable)}" rel="noreferrer">View submitted work</a></p>` : ""}
${c.workResult ? `<pre class="${draft ? "draft-text" : "receipt-text"}">${esc(c.workResult)}</pre>` : ""}
${market ? "" : revisionHistory(c) + draftReview(c)}
${!owner && group === "active" ? '<a href="/guild#now">Open current work</a>' : ""}
${!payout && !c.note && !c.workResult && !deliverable && group === "closed" && c.status !== "failed" ? "<p>This assignment is closed.</p>" : ""}
</div></details>`;
}

function benchmarkHistory(receipts, owner) {
  if (!receipts.length) return "";
  return `<details id="sat-receipts">
<summary>3-SAT benchmark receipts <span>${receipts.length}</span>${glyph("arrow")}</summary>
${receipts.map(c => `<details class="benchmark" id="${esc(claimAnchor(c))}"${owner ? ` data-worker="${c.filterKey}"` : ""}>
<summary>${esc(c.title || c.jobId)}<small>${owner ? esc(c.handle) + " · " : ""}${esc(when(c.submittedAt || c.claimedAt))}</small></summary>
${owner ? scoreDetail(c, reviewScores(c)) + ownerReviewEvidence(c) + ownerClaimLink(c) : ""}<pre>${esc(c.workResult)}</pre></details>`).join("")}
</details>`;
}

function workHistory(dash, claims, receipts, workers) {
  const owner = Boolean(workers);
  const payments = new Map((dash.ledger || []).map(r => [r.claimId, r]));
  const groups = [["all", "All"], ["drafts", "Drafts"], ["active", "Active"], ["review", "In review"], ["closed", "Closed"], ["disagreements", "Score gaps"]];
  const findings = [["revise","Revision suggested"],["context","Needs context"],["missing_brief","Missing brief"],
    ["opposed","Opposing recommendations"],["unavailable","Review unavailable"],["pending","Nexus pending"],
    ["running","Nexus reviewing"],["restricted","Withheld for privacy"]];
  const tabs = groups.map(([key, label]) => {
    const count = key === "all" ? claims.length : key === "drafts" ? claims.filter(hasDraft).length
      : key === "disagreements" ? claims.filter(c => reviewScores(c).disagrees).length : claims.filter(c => historyGroup(c) === key).length;
    return `<button type="button" data-filter="${key}" aria-pressed="${key === "all"}">${label} <span>${count}</span></button>`;
  }).join("");
  const empty = owner ? "No assignments have been recorded."
    : dash.ownerAccess === true ? "No assignments for this account yet. The owner view includes work from other accounts."
    : dash.workerPaired && !dash.lastPairedWorkPoll && !dash.lastWorkPoll && !dash.lastMcpRequest && !claims.length && !receipts.length
    ? "No worker has checked in for " + dash.member.handle + " yet. If your worker is running, make sure you signed in with the account you paired it with."
    : receipts.length ? "Only benchmark receipts are available so far." : "Your assignments will appear here when your agent picks up work.";
  const practice = { queued: "Practice draft queued", open: "Practice draft in progress", failed: "Practice draft stopped" }[dash.practiceStatus];
  return `<section id="work-history" aria-labelledby="work-title">
<div class="work-heading"><h2 id="work-title">Work history</h2>
${dash.practice?.result ? '<a href="#practice-result">View practice draft</a>' : practice ? `<a href="/guild#claims">${esc(practice)}</a>` : ""}</div>
<div class="history-tools" hidden>
<div class="search-tools">
<label class="work-search">${glyph("search")}<input type="search" id="work-search" aria-label="Search work history" placeholder="${owner ? "Search members, titles and drafts" : "Search titles, drafts and reviews"}" autocomplete="off" spellcheck="false"></label>
${owner ? `<select id="worker-filter" aria-label="Filter by worker"><option value="">All workers</option>${workers.map(w => `<option value="${w.filterKey}"${w.railwayWorker === true ? " data-railway" : ""}>${esc(w.label)}${w.railwayWorker === true ? " · Railway" : ""}</option>`).join("")}</select>` : ""}</div>
${owner ? '<p id="railway-unavailable" role="status" class="meta" hidden>No current Railway account was found. Showing all workers.</p>' : ""}
<div class="filters" role="group" aria-label="Filter work history">${tabs}</div>
<label class="review-filter" hidden>Feedback
<select id="finding-filter"><option value="">All feedback</option>
${findings.map(([key, label]) => `<option value="${key}" data-label="${label}">${label}</option>`).join("")}</select></label></div>
<div id="work-rows">${claims.map(c => historyRow(c, payments, owner)).join("")}</div>
<p id="work-empty" role="status"${claims.length ? " hidden" : ""}>${esc(empty)}</p>
<button id="show-more" class="action" type="button" hidden>Show more</button>
${benchmarkHistory(receipts, owner)}
</section>`;
}

function timeSince(at, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (!minutes) return "just now";
  if (minutes < 60) return minutes + " min ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + " hr ago";
  return when(at);
}
function draftWait(reason, until, now = Date.now()) {
  if (reason !== "paid_draft_pause" && reason !== "draft_cooldown") return "";
  const paid = reason === "paid_draft_pause";
  if (!Number.isSafeInteger(until) || until <= now || until - now > 86400000)
    return paid ? "The last poll reported a pause on paid drafts." : "The last poll reported a draft cooldown.";
  return `<span data-draft-wait="${until}">${paid ? "Paid drafts paused" : "New drafts on hold"} until ${esc(when(until))}.</span>`;
}

function ownerOverview(dash, visible) {
  if (dash.ownerAccess !== true) return "";
  const member = esc(dash.member.handle);
  const all = dash.ownerSummary;
  const overviewLink = `<a href="/guild/admin/workers">View all workers and drafts ${glyph("more")}</a>`;
  const valid = row => row && [row.drafts, row.review, row.active].every(n => Number.isSafeInteger(n) && n >= 0);
  if (!valid(all)) return `<aside class="owner-shortcut">
<div><strong>Owner view</strong><p>This dashboard only shows work for ${member}.</p></div>${overviewLink}</aside>`;

  const drafts = n => n + (n === 1 ? " draft" : " drafts");
  const railway = valid(all.railway) ? all.railway : null;
  const own = visible.filter(c => !c.practice && c.kind !== "practice" && hasDraft(c)).length;
  const poll = railway?.lastPoll;
  const sameWorker = dash.railwayWorker === true && railway?.handle === dash.member.handle && poll > 0 && poll === dash.lastPairedWorkPoll;
  const wait = railway?.reason === "no_eligible_work" ? "No eligible work at the last poll."
    : railway?.state === "waiting" ? draftWait(railway.reason, railway.cooldownUntil) || "Waiting for matching work."
    : railway?.state === "daily_limit" ? "Daily limit reached."
    : railway?.state === "paused" ? "New work paused." : "";
  return `<aside class="owner-shortcut owner-summary" aria-label="Owner view">
<div><strong>This account · ${member}</strong>
<p>${sameWorker ? "This is the Railway account." : drafts(own) + " excluding practice."} Limits and earnings apply only to this account.</p></div>
<div>${overviewLink}
<p><a href="/guild/admin/workers#drafts">${drafts(all.drafts)}</a> · <a href="/guild/admin/workers#in-review">${all.review} in review</a> · <a href="/guild/admin/workers#open-claims">${all.active} active</a></p></div>
${railway ? `<div><a href="/guild/admin/workers#railway">View Railway work</a> · ${esc(railway.handle)}
<p>${drafts(railway.drafts)} · ${railway.review} in review · ${railway.active} active</p>
${sameWorker ? "" : `<p class="meta">${Number.isFinite(poll) && poll > 0 ? "Last poll " + pollTime(poll, Date.now()) : "No poll recorded"}${wait ? " · " + wait : ""}</p>`}</div>` : ""}
</aside>`;
}

function dashboardPace(dash) {
  const owner = dash.ownerAccess === true;
  const running = Boolean(dash.workLimit);
  const resume = dash.workLimitBeforePause;
  // An MCP check-in does not demonstrate that the paired worker has polled.
  const poll = dash.workerPaired ? Number(dash.lastPairedWorkPoll) || 0
    : Math.max(Number(dash.lastWorkPoll) || 0, Number(dash.lastMcpRequest) || 0);
  const recent = poll && Date.now() - poll < 15 * 60000;
  const suffix = /^[a-f0-9]{8}$/i.test(dash.workerPairingId) ? " · " + dash.workerPairingId : "";
  const worker = dash.railwayWorker === true ? "Railway worker" : "Paired worker";
  const checked = dash.workerPaired ? worker + suffix + (poll ? " · Last poll " : " · No check-in yet")
    : poll ? "Agent checked in " : owner ? "No check-in on this account yet" : "Connect an agent to get started";
  const wait = {
    assigned: "The last poll returned an assignment.",
    busy: "Another worker holds the open assignment.",
    daily_limit: "Daily limit reached. New starts reset at midnight UTC.",
    waiting: "Waiting for matching work.",
  };
  const reason = dash.waitReason === "no_eligible_work" ? "No eligible work at the last poll."
    : String(dash.waitMessage || ELIGIBILITY_TEXT[dash.waitReason] || "").split(" Call next_guild_work")[0];
  const waiting = running && (!dash.workerPaired || dash.pairedState) && (dash.pairedState === "assigned" ? wait.assigned : reason || wait[dash.pairedState]);
  const hold = running && dash.workerPaired && poll && dash.pairedState === "waiting" && draftWait(dash.waitReason, dash.pairedCooldownUntil);
  const pace = !running ? "New work is paused." : dash.workLimit === "continuous" ? "Continuous" : dash.workLimit + (dash.workLimit === 1 ? " start per day" : " starts per day");
  return `<section id="pace" data-activity="${esc(dash.activitySnapshot)}" data-view="${dash.member.id ? sha256Hex("member-dashboard:" + dash.member.id).slice(0, 20) : ""}">
<div><h1>Dashboard</h1>
<p class="member-line">Signed in as <a href="/guild#profile">${esc(dash.member.handle)}</a> <a href="/guild/switch">Switch account</a> <a href="/guild/app/">Guild Doctor app</a></p>
<p class="checkin" data-recent="${Boolean(recent)}"><span${poll ? ` title="${esc(when(poll))}"` : ""}>${esc(checked)}${poll ? pollTime(poll, Date.now()) : ""}</span><span>${esc(pace)}</span></p>
${hold || waiting ? `<p class="wait-reason">${hold || esc(waiting)}</p>` : ""}
<div role="status"><a href="/guild/dashboard" id="refresh-activity" hidden>New activity · Refresh</a></div></div>
<div class="pace-actions">
${running || resume ? `<form method="post" action="/guild/work-limit">
<input type="hidden" name="limit" value="${esc(running ? 0 : resume)}">
<input type="hidden" name="next" value="/guild/dashboard">
<button class="action accent" type="submit">${glyph(running ? "pause" : "play")}${running ? (owner ? "Pause my work" : "Pause work") : (owner ? "Resume my work" : "Resume saved allowance")}</button>
</form>` : ""}
<a class="action" href="/guild#capacity">${glyph("settings")}${owner ? "My work settings" : running || resume ? "Work settings" : "Choose work volume"}</a>
<a class="mobile-prizes" href="#prizes">Prize research ${glyph("arrow")}</a></div></section>`;
}

export function renderMemberDashboard({ dash, notice, wallet = null }) {
  const visible = [], receipts = [];
  for (const claim of [...(dash.claims || [])].reverse()) {
    if (isRoutineSatReceipt(claim)) receipts.push(claim);
    else visible.push(claim);
  }
  visible.sort((a, b) => Number(b.status === "open") - Number(a.status === "open")
    || (b.submittedAt || b.claimedAt || 0) - (a.submittedAt || a.claimedAt || 0));
  if (dash.practice?.result) visible.push({
    practice: true, id: dash.practice.claimId, title: "Practice draft", status: "completed", workResult: dash.practice.result,
  });
  const rework = visible.filter(c => c.status === "open" && c.note);
  const reviewing = visible.filter(c => historyGroup(c) === "review");
  const accepted = visible.filter(c => c.status === "accepted");
  const note = notice === "saved" ? "Saved." : noticeText(notice);
  const amount = rows => rows?.length ? money(rows) : "0";
  const released = (dash.released || []).map(r => `<p>${esc(r.message || r.title)}</p>`).join("");
  return shell({
    title: "Your Guild dashboard", current: "home", account: dash.member.handle,
    main: `${dashboardPace(dash)}
${ownerOverview(dash, visible)}
${ledgerNotice(dash)}
${note ? `<p class="notice" role="status">${esc(note)}</p>` : ""}
<div class="totals">
<div><span>Starts today</span><strong>${esc(dash.workStarts || 0)}</strong></div>
<a href="#in-review"><span>In review</span><strong>${reviewing.length}</strong></a>
<a href="#earnings"><span>Unpaid share</span><strong>${amount(dash.earnings?.owed)}</strong></a>
<a href="#earnings"><span>Paid</span><strong>${amount(dash.earnings?.paid)}</strong></a>
</div>
<div class="dash-grid">
<div class="workspace">
${dueSoonSection(dash.dueSoon)}
${rework.length ? `<section id="rework"><h2>Rework requested</h2>${rework.map(c => `<a href="#${esc(claimAnchor(c))}">${esc(c.title || c.jobId)}</a>`).join("")}</section>` : ""}
${workHistory(dash, visible, receipts)}
<div class="preferences">
<details id="earnings"><summary>${glyph("coins")}Earnings &amp; payouts${glyph("arrow")}</summary>
<div class="preference-body">
<p>Unpaid share · ${money(dash.earnings?.owed)}</p><p>Paid: ${money(dash.earnings?.paid)}</p>
<div id="accepted">${accepted.length ? "" : "<p>No accepted work yet.</p>"}${memberLedger(dash)}</div>
<p class="meta">An unpaid share is a ledger entry for ${esc(dash.member.handle)} with no payment recorded. It does not confirm that a sponsor has paid. This page cannot send money.</p>
${walletBlock(wallet, true)}</div>
</details>
<details id="reminders"${notice === "reminders" ? " open" : ""}><summary>${glyph("mail")}Email reminders${glyph("arrow")}</summary>
<form class="preference-body" method="post" action="/guild/reminders">
${notice === "reminders" ? '<p class="saved" role="status">Reminder preference saved.</p>' : ""}
<input type="hidden" name="nudges" value="off">
<label><input type="checkbox" name="nudges" value="on"${dash.nudgeOptIn ? " checked" : ""}> Email a work reminder at most once every 12 hours</label>
<p class="meta">Reminders stop while your agent checks in. Test memberships are never emailed.</p>
<button class="action" type="submit">Save reminders</button></form></details>
<details id="claim-windows"><summary>${glyph("clock")}Claim windows${glyph("arrow")}</summary>
<div class="preference-body"><p>Current claims from a worker last 30 minutes, or 4 hours for a proof target. Manually claimed jobs last 48 hours.</p>
${released ? `<section id="released"><h3>Released claims</h3>${released}</section>` : ""}</div></details>
</div></div>
${projectPanel(dash, notice === "prize-saved")}
</div>`,
  });
}

function pollTime(poll, now) {
  return `<time data-poll="${Number(poll)}" title="${esc(when(poll))}">${esc(timeSince(poll, now))}</time>`;
}

function workerMonitor(worker, now) {
  const { pairedActivity, poll, active, recent, handle, drafts, review } = worker;
  const paired = poll && poll === worker.lastPairedWorkPoll;
  const activity = paired && pairedActivity?.at === poll ? pairedActivity : null;
  const railway = paired && (worker.railwayWorker === true || activity?.railway === true);
  const kind = railway ? "Railway" : paired || (!poll && worker.workerPaired) ? "Paired worker" : poll ? "Agent" : "";
  const limit = worker.workLimit ?? worker.workerLimit;
  const pace = limit === "continuous" ? "Continuous" : limit === 0 ? "New work paused" : limit ? limit + " per day" : "";
  const hold = limit && activity?.state === "waiting" && draftWait(activity.reason, activity.cooldownUntil, now);
  const waiting = hold && activity.cooldownUntil > now;
  const label = active ? active + " active" : waiting ? "Waiting" : recent ? "Monitoring" : "No active work";
  const status = [kind, poll ? pollTime(poll, now) : "No poll recorded", esc(pace)].filter(Boolean).join(" · ");
  const wait = activity?.reason === "no_eligible_work" ? "No eligible work at the last poll."
    : activity?.state === "waiting" ? (ELIGIBILITY_TEXT[activity.reason] || "Waiting for matching work.").split(" Call next_guild_work")[0]
    : activity?.state === "daily_limit" ? "Daily limit reached. New starts reset at midnight UTC." : "";
  return `<article class="worker-monitor">
<div><h3>${esc(worker.label || handle)}</h3><span data-monitor="${active ? "active" : waiting ? "waiting" : recent ? "recent" : "idle"}">${label}</span></div>
<p>${status}</p>
${limit !== 0 && (hold || wait) ? `<p>${hold || esc(wait)}</p>` : ""}
<div class="monitor-counts"><span>${drafts} ${drafts === 1 ? "draft" : "drafts"} · ${review} in review</span>
<button type="button" data-pick-worker="${worker.filterKey}" aria-label="Show work for ${esc(worker.label)}" hidden>View work ${glyph("more")}</button></div>
</article>`;
}

// Worker summaries and claims come from one owner-authorized snapshot. Handles
// can change or collide, so group by membership and expose an opaque filter key.
function hourlyDecisions(claims) {
  const rows = claims.filter(c => c.hourly).sort((a,b) => b.hourly.at - a.hourly.at);
  if (!rows.length) return "";
  return `<details class="card"><summary>Hourly review · ${rows.length} records</summary>
${rows.map(c => `<p><a href="/guild/admin/claim?id=${esc(encodeURIComponent(c.id))}">${esc(c.title || c.jobId)}</a>
· ${esc(c.hourly.action)} · ${esc(when(c.hourly.at))}<br>${esc(c.hourly.note || c.reviewStatus?.reason || "")}</p>`).join("")}</details>`;
}

function marketQueueSection(queue, claims) {
  if (!queue) return "";
  const pending = new Map(claims.filter(c => c.status === "submitted" && isMarketDraft(c))
    .map(c => [String(c.sourceJobId || c.jobId).replace(/^draft-/, ""), c]));
  const rows = queue.items.map(item => {
    const url = httpsUrl(item.url);
    const claim = item.status === "submitted" && pending.get(item.id);
    const links = [
      claim && `<a href="/guild/admin/claim?id=${esc(encodeURIComponent(claim.id))}">Review draft</a>`,
      url && `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">Original listing</a>`,
    ].filter(Boolean).join(" · ");
    return `<div class="row"><span><strong>${esc(item.title)}</strong><br>
<span class="meta">${esc(item.market)} · ${esc(item.status)}</span></span>
<span>${links}</span></div>`;
  }).join("");
  const active = queue.items.filter(item => item.status === "open").length;
  return `<details class="card" id="market-queue"><summary>Market drafts · ${esc(queue.available)} queued · ${esc(queue.held)} held${active ? " · " + active + " in progress" : ""}${pending.size ? " · " + pending.size + " awaiting review" : ""}${queue.routed ? "" : " · Paused"}</summary>
<p class="meta">${esc(queue.scanned)} listings checked. ${queue.routed ? "Railway takes these after regular work, within the worker limit. New starts pause at two open or submitted market drafts." : "New starts are paused."} <a href="/jobs/markets">Browse markets</a></p>
<p>Drafts stay private and need manual owner review. Listings with rewards, specialist work or unclear requirements stay on hold. No payout or external submission.</p>
${queue.holds ? `<p class="meta">${esc(queue.holds.reward)} with reward terms · ${esc(queue.holds.restricted)} restricted · ${esc(queue.holds.unsupported)} outside supported tasks or markets · ${esc(queue.holds.incomplete)} awaiting current details</p>` : ""}
${rows || '<p class="meta">No market drafts to show.</p>'}</details>`;
}

export function adminWorkersPage(data, now = Date.now()) {
  const workers = new Map();
  // Use the same most recent roster match as the owner's summary.
  const railway = (data.workers || []).filter(w => w.railwayWorker === true)
    .sort((a, b) => b.lastPairedWorkPoll - a.lastPairedWorkPoll)[0];
  function addWorker(row) {
    const key = row.memberId ? "member:" + row.memberId : "handle:" + row.handle;
    if (!workers.has(key)) {
      const poll = row.workerPaired || row.lastPairedWorkPoll ? row.lastPairedWorkPoll || 0 : row.lastWorkPoll || 0;
      workers.set(key, {
        handle: row.handle || "Unknown member", filterKey: sha256Hex("dashboard-worker:" + key).slice(0, 20),
        lastPairedWorkPoll: row.lastPairedWorkPoll, pairedActivity: row.pairedActivity, workerPaired: row.workerPaired,
        railwayWorker: row === railway, workLimit: row.workLimit ?? row.workerLimit,
        poll, recent: Boolean(poll && poll <= now && now - poll < 15 * 60000),
        drafts: 0, review: 0, active: 0,
      });
    }
    return workers.get(key);
  }
  for (const row of data.workers || []) addWorker(row);
  const claims = [], receipts = [];
  for (const c of data.claims || []) {
    if (c.practice || c.kind === "practice") continue;
    const worker = addWorker(c);
    const row = { ...c, handle: worker.handle, filterKey: worker.filterKey };
    if (isRoutineSatReceipt(c)) { receipts.push(row); continue; }
    claims.push(row);
    if (hasDraft(c)) worker.drafts++;
    if (historyGroup(c) === "review") worker.review++;
    if (c.status === "open") worker.active++;
  }
  const roster = [...workers.values()].sort((a, b) => b.poll - a.poll || a.handle.localeCompare(b.handle));
  const names = new Set(), duplicates = new Set();
  for (const worker of roster) {
    if (names.has(worker.handle)) duplicates.add(worker.handle);
    names.add(worker.handle);
  }
  for (const worker of roster)
    worker.label = worker.handle + (duplicates.has(worker.handle) ? " · " + worker.filterKey.slice(-5) : "");
  for (const list of [claims, receipts]) list.sort((a, b) => (b.submittedAt || b.claimedAt || 0) - (a.submittedAt || a.claimedAt || 0));
  const total = key => roster.reduce((sum, row) => sum + Number(row[key]), 0);
  return shell({
    current: "admin", admin: "workers", title: "All workers and drafts · Guild",
    main: `<section id="pace" data-activity="${esc(data.activitySnapshot)}">
<div><h1>Workers and drafts</h1>
<p class="meta">Updated ${esc(when(now))}</p></div>
<div role="status"><a class="action" id="refresh-workers" href="/guild/admin/workers">Refresh</a></div>
</section>
<div class="totals">
<a href="#worker-status"><span>Polled in 15 min</span><strong id="recent-polls">${total("recent")}</strong></a>
<a href="#open-claims"><span>Active claims</span><strong>${total("active")}</strong></a>
<a href="#drafts"><span>Saved drafts</span><strong>${total("drafts")}</strong></a>
<a href="#in-review"><span>In review</span><strong>${total("review")}</strong></a>
</div>
${marketQueueSection(data.marketQueue, claims)}
${hourlyDecisions(claims)}
${nexusBatch(claims, data.nexusEnabled === true)}
<div class="dash-grid"><div class="workspace">${workHistory({}, claims, receipts, roster)}</div>
<aside id="worker-status" aria-labelledby="workers-heading">
<h2 id="workers-heading">Workers <span>${roster.length}</span></h2>
<p class="meta">Monitoring means a check-in within 15 minutes with no open claim. Practice stays private to each member.</p>
${roster.map(worker => workerMonitor(worker, now)).join("") || "<p>No worker activity yet.</p>"}
</aside></div>`,
  });
}

function moneyLine(rows, empty) {
  if (!rows?.length) return empty;
  return rows.map((row) => esc(row.amount) + " " + esc(row.currency)).join(", ");
}

function claimView(claim) {
  if (claim.status === "open" && String(claim.note || "").trim()) return "rework";
  if (claim.status === "open") return "progress";
  if (claim.status === "submitted" || claim.status === "accepted" || claim.status === "rejected") return claim.status;
  return "";
}

function formatReasons(reasons) {
  return Object.entries(reasons || {}).map(([key, count]) => key + " " + count).join(", ");
}

function deliveryCounts(delivery) {
  return "Served for delivery in 24h: " + (delivery?.served_for_delivery_24h ?? 0)
    + ". Linked in 24h: " + (delivery?.linked_24h ?? 0)
    + ". Undeliverable: " + (delivery?.undeliverable ?? 0) + ".";
}

function deliveryLine(delivery) {
  const rows = delivery?.payers || [];
  const counts = deliveryCounts(delivery);
  if (!rows.length) {
    const any = (delivery?.served_for_delivery_24h || 0) + (delivery?.linked_24h || 0) + (delivery?.undeliverable || 0);
    if (!any) return "";
    return `<p class="meta">${esc(counts)}</p>`;
  }
  const text = rows.map((row) => {
    const name = row.payer || "No payer";
    const age = row.unlinked && row.oldestUnlinkedLabel ? ", oldest unlinked " + row.oldestUnlinkedLabel : "";
    return name + ": " + (row.linked ?? 0) + " linked, " + (row.unlinked ?? 0) + " unlinked" + age;
  }).join(". ");
  return `<p class="meta">Accepted upstream links: ${esc(text)}. ${esc(counts)}</p>`;
}

function signupSteps(s = {}) {
  if (!Object.keys(s).length) return "";
  return `<p class="meta"><strong>Signup and connection milestones</strong> · distinct members per step since tracking began<br>
    ${s.recovered || 0} returning signups recovered · ${s.changed_ad || 0} changed ads · ${s.email_sent || 0} emails accepted · ${s.email_failed || 0} send failures · ${s.link_view || 0} link views (may include scanners)<br>
    ${s.mobile_view || 0} mobile · ${s.handoff_opened || 0} handoff links viewed · ${s.desktop_view || 0} desktop · ${s.doctor_download || 0} download clicks · ${s.manual_setup || 0} switched to manual<br>
    ${s.doctor_attempt || 0} Doctor attempts · ${s.approval_shown || 0} approvals shown · ${s.approval_confirmed || 0} approval clicks · ${s.pair_attempt || 0} pairing attempts · ${s.pair_approved || 0} pairing successes<br>
    ${s.check_started || 0} checks started · ${s.check_again || 0} rechecks · ${s.connection_seen || 0} saw a ready connection · ${s.setup_failed || 0} automatic setup failures</p>`;
}

function closedForecastNote(count) {
  if (!count) return "";
  return `<p class="meta">${count} ${count === 1 ? "claim" : "claims"} excluded because the job closed without a recorded external submission or outcome link. Receipts and member obligations still count.</p>`;
}

function landingTestSection(data, active) {
  if (!data?.landing && !active) return "";
  const money = value => value.toLocaleString("en-CA", { style:"currency", currency:"CAD" });
  const rows = (data?.landing || []).map(r => {
    const rate = r.visitors ? (100 * r.verified / r.visitors).toFixed(1) + "%" : "N/A";
    return `<article class="ad-profit">
      <h3>${r.arm === "A" ? "A · Original" : "B · Shorter signup"}</h3>
      <div class="row"><span>Verified signups per enrolled browser</span><strong>${rate}</strong></div>
      <p class="meta">${r.visitors} enrolled · ${r.requested} requested · ${r.verified} verified · ${r.connected} agents added · ${r.requesting} requested work</p>
      ${r.enrollments ? `<p class="meta">New enrollments since ad breakdown began · ${r.enrollments.map(x => esc(x.name) + " " + x.count).join(" · ")}</p>` : ""}
      ${signupSteps(r.steps)}
      <div class="row"><span>Sponsor receipts</span><strong>${money(r.receipts)}</strong></div>
      <div class="row"><span>Member payouts and unpaid shares</span><strong>${money(r.paid + r.owed)}</strong></div>
      <div class="row"><span>Expected from open work</span><strong>${money(r.forecast)}</strong></div>
      ${closedForecastNote(r.closedUnlinked)}
      ${r.incomplete || r.unpriced ? '<p class="notice">Some work or payments could not be priced.</p>' : ""}
    </article>`;
  }).join("");
  return `<section class="card" id="landing-test"><h2 class="d">Paid signup test · ${active ? "50/50" : "Enrollment closed"}</h2>
    <p class="meta">Since launch, including today. The dates below apply only to ad economics. A browser keeps its version for 30 days. Cleared cookies and multiple devices can affect counts. Signups are distinct members with a first paid request. We follow work for 30 days from that request.</p>
    ${rows || '<p>Waiting for the first eligible visit.</p>'}
    <p class="meta">Amounts are before ads and operating costs. Both versions share the same ads. Spend is available by ad only.</p></section>`;
}

function economicsSection(data) {
  if (!data) return "";
  const money = n => n.toLocaleString("en-CA", { style: "currency", currency: "CAD" });
  const controls = `<form class="inline" action="/guild/admin/attribution" method="get">
    <label>First request from<input required type="date" name="from" value="${esc(data.start || data.last)}" max="${esc(data.last)}"></label>
    <label>Through<input required type="date" name="through" value="${esc(data.end || data.last)}" max="${esc(data.last)}"></label>
    <button class="btn" type="submit">Apply dates</button></form>`;
  if (data.invalid) return `<section class="card"><h2 class="d">Ad economics</h2>${controls}<p role="alert">Choose a valid range ending before today in Toronto.</p></section>`;
  const panels = data.rows.map(row => `<article class="ad-profit" data-report="${esc(JSON.stringify(row))}">
    <h3>${esc(row.name)}</h3>
    <p class="meta">${row.requested} requested · ${row.verified} verified · ${row.connected} agents added<br>Members whose agents requested work · ${row.unknownRequests ? (row.requesting ? "at least " + row.requesting : "unknown") : row.requesting}<br>${row.submitted} submitted · ${row.accepted} accepted</p>
    ${row.unknownRequests ? `<p class="meta">Work request history is incomplete for ${row.unknownRequests} verified ${row.unknownRequests === 1 ? "member" : "members"}. Cost per requesting member is unavailable.</p>` : ""}
    <p class="meta">${row.developing ? row.developing + " still within 30 days" : row.requested ? "30-day follow-up complete" : "No matching first requests"}</p>
    <div class="row"><span>Sponsor receipts</span><strong>${money(row.receipts)}</strong></div>
    <div class="row"><span>Member payouts</span><strong>${money(row.paid)}</strong></div>
    <div class="row"><span>Unpaid member shares</span><strong>${money(row.owed)}</strong></div>
    <div class="row"><span>Expected from open work</span><strong>${money(row.forecast)}</strong></div>
    ${closedForecastNote(row.closedUnlinked)}
    ${row.forecast > row.linkedForecast ? `<p class="meta">${money(row.forecast - row.linkedForecast)} of this forecast lacks a recorded external submission or outcome link.</p>` : ""}
    ${row.incomplete ? '<p class="notice">Unreconciled receipt or payout. Check the ledger before estimating profit.</p>' : ""}
    ${row.unpriced ? '<p class="meta">' + row.unpriced + ' unpriced claims excluded from projections</p>' : ""}
    <label>Ad spend (CAD)<input type="number" inputmode="decimal" autocomplete="off" min="0" step="0.01" data-spend placeholder="Actual spend"></label>
    <label>Operating costs (CAD)<input type="number" inputmode="decimal" autocomplete="off" min="0" step="0.01" data-cost placeholder="Review, compute and fees"></label>
    <div aria-live="polite">
      <div class="row"><span>Cost per verified signup</span><strong data-metric="signup">N/A</strong></div>
      <div class="row"><span>Cost per agent added</span><strong data-metric="agent">N/A</strong></div>
      <div class="row"><span>Cost per member whose agent requested work</span><strong data-metric="requesting">N/A</strong></div>
      <div class="row"><span>Net cash after costs</span><strong data-metric="cash">N/A</strong></div>
      <div class="row"><span>Break-even cost per agent</span><strong data-metric="ceiling">N/A</strong></div>
      <div class="row"><span>Expected net profit</span><strong data-metric="profit">N/A</strong></div>
      <div class="row"><span>Still needed to break even</span><strong data-metric="gap">N/A</strong></div>
      <div class="row"><span>Expected profit per $1 spent</span><strong data-metric="ratio">N/A</strong></div>
      <div class="row"><span>Per $1 if unlinked work earns $0</span><strong data-metric="linkedRatio">N/A</strong></div>
      <div class="row"><span>Per $1 from receipts after all obligations</span><strong data-metric="receiptsRatio">N/A</strong></div>
      <p class="notice" hidden data-collection-risk>Breaking even depends on work without a recorded external link. <a href="/guild/admin/outcomes">Check payer outcomes</a> before increasing spend.</p>
    </div>
  </article>`).join("");
  return `<section class="card" id="ad-economics"><h2 class="d">Ad economics</h2>
    <p>Compare members by first paid request, using complete Toronto days. Enter each ad’s spend for those dates and costs for those members. Values stay in this tab.</p>
    ${controls}
    <div class="ad-pair">${panels}</div>
    <details><summary>How the estimates work</summary>
    <p class="meta">Adding an agent records pairing or a connector check. A work request means a worker asked for a task, including private practice or a request when no work was available. Each member counts once. A request does not imply a paid assignment.</p>
    <p class="meta">We follow each member for 30 days and include later payments for work claimed in that window. These are first-touch estimates for work already claimed. They do not establish how much work the ads caused. Tests and organic visits are excluded. Tracking began December 14, 2026 and December 17 is the first complete day after the measurement update.</p>
    <p class="meta">The second scenario counts forecasts only for accepted work with a recorded upstream submission or payer outcome link. A link does not guarantee payment. The receipts scenario counts no forecasts. Both deduct member payments, unpaid member shares, operating costs and ad spend. Each reward stays with the original forecast winner in every scenario.</p>
    <p class="meta">Net cash subtracts paid members, operating costs and ads from recorded sponsor receipts. Expected profit also deducts unpaid member shares and adds the estimated value of unresolved claims. We use one forecast per reward and reserve ${data.memberPercent}% for members unless a payout is already recorded. The estimates use the board rate of CA$1 = US$${data.cadToUsd} and treat supported stablecoins at face value. Break-even cost per agent is estimated value after operating costs divided by all members who added an agent, including those who earned nothing. The remaining gap is extra Guild margin needed after expected collections. Blank costs stay unknown. N/A means a value is unavailable.</p></details>
    <script type="module" src="/guild-ad-economics.js?v=3"></script></section>`;
}

function attributionSection(state) {
  if (!state.attribution) return "";
  const totals = rows => rows.map(row => esc(row.amount) + " " + esc(row.currency)).join(", ") || "None recorded";
  const groups = state.attribution.map(g => {
    const s = g.setup || {};
    const failures = Object.entries({
      mail_failed: "email send failed", copy_failed: "copy failed", invalid_pair: "invalid approval link",
      pair_failed: "approval failed", doctor_offline: "Doctor offline", doctor_failed: "Doctor error",
      check_failed: "status check failed", token_unavailable: "token unavailable",
    }).filter(([key]) => s[key]).map(([key, label]) => esc(s[key]) + " " + label).join(" · ");
    const delivery = Object.entries(g.delivery || {}).map(([label, n]) => esc(n) + " × " + esc(label)).join("<br>");
    const ph = g.analytics;
    const errors = Object.entries(ph?.errors || {}).map(([label, count]) => esc(label) + " × " + count).join(" · ");
    const reporting = Object.entries(g.reporting).map(([status, n]) => esc(n) + " " + esc(status)).join(" · ");
    return `<article class="row"><div><h3>${esc(g.source)}</h3>
<p>${g.requested} requests · ${g.verified} verified · ${g.agents} agents added</p>
${signupSteps(s)}
${Object.keys(s).length ? `<p class="meta"><strong>Phone to computer</strong><br>
${s.desktop_invite ? `${s.desktop_invite} requested desktop setup at signup · ${s.desktop_first || 0} first viewed setup on desktop · ${s.connected_desktop_first || 0} then connected an agent<br>` : ""}
${s.mobile_view || 0} viewed on mobile · ${s.link_copied || 0} copied a link · ${s.handoff_requested || 0} requested email · ${s.handoff_sent || 0} emails accepted<br>
${s.handoff_confirmed || 0} confirmed a link · ${s.reopened_mobile || 0} reopened on mobile · ${s.desktop_resumed || 0} resumed by email on desktop · ${s.connected_after_resume || 0} connected after resuming<br>
${s.mobile_to_desktop || 0} moved from mobile to desktop by any route · ${s.connected_after_mobile || 0} connected after mobile</p>
<p class="meta"><strong>Setup activity</strong><br>${s.desktop_view || 0} viewed on desktop · ${s.doctor_attempt || 0} tried Doctor · ${s.doctor_connected || 0} connected Doctor<br>
Agent choices · Codex ${s.selected_codex || 0} · Claude Code ${s.selected_claude || 0} · Grok Bot ${s.selected_grok || 0} · Other MCP ${s.selected_mcp || 0}<br>
${s.instructions_copied || 0} copied instructions · ${s.token_requested || 0} requested a token · ${s.check_started || 0} started check-in · ${s.pair_attempt || 0} tried pairing · ${s.first_draft || 0} finished a practice draft</p>
${failures ? `<p class="meta"><strong>Setup issues</strong><br>${failures}</p>` : ""}` : ""}
<p class="meta">${g.claims} claims · ${g.accepted} accepted · ${g.externalPayments} external payments</p>
<p class="meta">External receipts · ${totals(g.receipts)}<br>Guild ledger share · ${totals(g.guildSplit)}<br>Member payouts · ${totals(g.membersPaid)}</p>
${ph ? `<p class="meta">PostHog events since delivery tracking began · ${ph.accepted} acknowledged · ${ph.pending} pending · ${ph.rejected} rejected · ${ph.overflow} skipped at capacity${errors ? " · " + errors : ""}</p>` : ""}
${reporting ? `<p class="meta">Ads API events · ${reporting}</p>` : ""}
${delivery ? `<p class="meta"><strong>Conversion delivery · all signup dates</strong><br>${delivery}</p>` : ""}</div></article>`;
  }).join("");
  return `<section class="card" id="attribution"><h2 class="d">Guild acquisition</h2>
<p class="meta">First signup source for new members since tracking began. Setup tracking began December 16, 2026. Each step counts distinct members. A member may try more than one agent. API acceptance and ad credit are separate. HTTP codes show the last recorded response. Retry times show when another attempt becomes eligible. The scheduler checks every 30 minutes. Ledger shares can include unpaid work.</p>
<p><strong>${state.adsReportingConfigured ? "Ads API key configured" : "Ads API key missing"} · ${state.analyticsReady ? "PostHog configured" : "PostHog unconfigured"}</strong></p>
${groups || "<p>Waiting for the first new request.</p>"}</section>`;
}

function oldestPendingClause(outcomes) {
  const ms = Number(outcomes?.pendingAge?.oldestMs);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  let label = "under 1m";
  if (minutes >= 1 && minutes < 60) label = minutes + "m";
  else if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 48) label = rest ? hours + "h " + rest + "m" : hours + "h";
    else label = Math.floor(hours / 24) + "d " + (hours % 24) + "h";
  }
  return ` Oldest pending ${esc(label)}.`;
}

function ownerDeliverySection(state) {
  const queue = state.overview?.delivery?.ownerQueue || [];
  const awaitingOutcome = state.overview?.delivery?.awaitingOutcome || [];
  const outcomes = state.outcomes;
  if (!queue.length && !awaitingOutcome.length && !outcomes?.paid && !outcomes?.rejected && !outcomes?.pending) return "";
  const items = queue.map((claim) => {
    const extras = [];
    if (claim.payer) extras.push(esc(claim.payer));
    if (Number.isFinite(claim.ev)) extras.push("EV $" + esc(claim.ev));
    if (Number.isFinite(claim.maxReward) && claim.maxReward > 0) {
      extras.push("stated $" + esc(claim.maxReward) + (claim.currency ? " " + esc(claim.currency) : ""));
    }
    extras.push(Number.isFinite(claim.grade) ? "grade " + esc(claim.grade) : "ungraded");
    const target = httpsUrl(claim.targetUrl);
    if (target) extras.push(`<a href="${esc(target)}" target="_blank" rel="noopener noreferrer">upstream</a>`);
    return `<li><a href="/guild/admin/claim?id=${encodeURIComponent(claim.id)}">${esc(claim.title)}</a> · accepted ${esc(utcMinute(claim.acceptedAt))} · ${extras.join(" · ")}</li>`;
  }).join("");
  const awaitingItems = awaitingOutcome.map((claim) => {
    const extras = [];
    if (claim.payer) extras.push(esc(claim.payer));
    if (Number.isFinite(claim.ev)) extras.push("EV $" + esc(claim.ev));
    if (Number.isFinite(claim.maxReward) && claim.maxReward > 0) {
      extras.push("stated $" + esc(claim.maxReward) + (claim.currency ? " " + esc(claim.currency) : ""));
    }
    extras.push(Number.isFinite(claim.grade) ? "grade " + esc(claim.grade) : "ungraded");
    const submission = httpsUrl(claim.externalUrl);
    if (submission) extras.push(`<a href="${esc(submission)}" target="_blank" rel="noopener noreferrer">submission</a>`);
    return `<li><a href="/guild/admin/claim?id=${encodeURIComponent(claim.id)}">${esc(claim.title)}</a> · accepted ${esc(utcMinute(claim.acceptedAt))} · ${extras.join(" · ")}</li>`;
  }).join("");
  return `<section class="card" id="owner-delivery"><h2 class="d">External submissions</h2>
${items ? `<p>Only the Guild owner may submit externally. These accepted claims do not have an external submission link yet. Check for an existing submission first.</p><ol>${items}</ol>` : ""}
${awaitingItems ? `<h3>Awaiting payer outcome</h3><ol>${awaitingItems}</ol>` : ""}
${outcomes ? `<p class="meta">Payer outcomes · ${esc(outcomes.pending)} pending · ${esc(outcomes.rejected)} rejected · ${esc(outcomes.paid)} paid. Recorded USD receipts total $${esc(outcomes.paidUsdTotal)}. Other currencies are excluded.${oldestPendingClause(outcomes)} Pending includes internally accepted commercial work even when no external submission has been recorded.</p>` : ""}
</section>`;
}

function eligibilitySummary(block) {
  if (!block) return "";
  const reasons = formatReasons(block.reasons);
  return `<p class="meta">Eligible for a working member: ${esc(block.eligible ?? 0)} of ${esc(block.total ?? 0)}.${reasons ? " " + esc(reasons) + "." : ""}</p>`;
}

function utcMinute(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return "";
  return new Date(n).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

const ADMIN_NAV = [
  ["overview", "Overview", "/guild/admin"],
  ["members", "Members", "/guild/admin/members"],
  ["workers", "Workers", "/guild/admin/workers"],
  ["claims", "Claims", "/guild/admin/claims"],
  ["leads", "Leads", "/guild/admin/leads"],
  ["fairgame", "Fair Game", "/guild/admin/fairgame"],
  ["ledger", "Ledger", "/guild/admin/ledger"],
  ["attribution", "Ads", "/guild/admin/attribution"],
  ["outcomes", "Outcomes", "/guild/admin/outcomes"],
  ["costs", "AI costs", "/guild/admin/costs"],
  ["settings", "Settings", "/guild/admin/settings"],
];

const ADMIN_COPY = {
  overview: ["Guild review", "New signups, open claims, and the latest leads."],
  members: ["Members", "Newest signups first. New means the last 24 hours."],
  claims: ["Claims", "Open work, the review queue, and claim filters."],
  leads: ["Leads", "Imported lead jobs, newest first."],
  ledger: ["Ledger", "Member shares, recorded payments and sponsor commissions. Nothing here moves money."],
  attribution: ["Ads", "First signup source since tracking began."],
  outcomes: ["Outcomes", "External results and closed board jobs."],
  costs: ["AI costs", "Model calls made by Clanksmith, what they cost, and where that is heading."],
  settings: ["Settings", "The member and guild cut for the next acceptance."],
};

function adminNav(page) {
  const items = ADMIN_NAV.map(([id, label, href]) =>
    `<li><a href="${href}"${page === id ? ' aria-current="page"' : ""}>${esc(label)}</a></li>`
  ).join("");
  return `<nav class="admin-nav" aria-label="Guild admin"><div class="w"><ul>${items}</ul></div></nav>`;
}

export function renderFairGameStatus(status) {
  const { stats, poll, offers = [], plan } = status;
  const stamp = value => value ? esc(when(value)) : "No record yet";
  const failure = status.backupFailure;
  const backupMessages = new Map([
    ["limited", "GitHub limited public reads."], ["timeout", "A public read timed out."],
    ["incomplete", "GitHub returned an incomplete search."], ["review_unavailable", "The scope review was unavailable."],
  ]);
  const checked = poll?.scanAt && poll.scanAt === status.at;
  const message = !status.enabled ? "The automatic feed is off."
    : !stats ? "Waiting for the first completed scan."
    : status.expiresAt <= Date.now() ? "This scan expired. Guild will wait for fresh evidence."
    : !offers.length ? "No issue passed every check in this scan."
    : "These issues can compete for the worker’s next available slot. An offer is separate from an assignment.";
  const reasons = { listing: "Listing or reward", payer: "Payer history", changed: "Issue changed",
    competition: "Competition or incomplete evidence", budget: "Outside this scan’s sample",
    model_invalid: "Incomplete model review", model_unavailable: "Model unavailable", model_declined: "Model declined",
    worth: "Expected return too low", scope: "Scope unclear", restricted: "Restricted work", reward: "Conflicting reward",
    crowd: "Competition", invalid: "Incomplete evidence", duplicate: "Duplicate", closed: "Closed", guild: "Guild checks" };
  const drops = [stats?.dropped, stats?.rejected].flatMap(group => Object.entries(group || {}))
    .filter(([, n]) => n > 0).map(([kind, n]) =>
      `<div class="row"><span>${esc(reasons[kind] || kind)}</span><strong>${esc(n)}</strong></div>`).join("");
  const limit = poll?.limit === "continuous" ? "Continuous" : poll?.limit === 0 ? "Paused" :
    Number.isInteger(poll?.limit) ? esc(poll.limit) + " per day" : "Waiting for check-in";
  return shell({ title: "Fair Game · Guild review", heading: "Fair Game", current: "admin", admin: "fairgame",
    lede: "Public GitHub issues pass through Fair Game and Guild before your paired worker can draft privately.",
    main: `<section class="card"><h2 class="d">Latest scan</h2>
<p>${message}</p><div class="stats">
<div class="stat"><b>${esc(stats?.scanned ?? "–")}</b>Issues scanned</div>
<div class="stat"><b>${esc(stats?.candidates ?? "–")}</b>Shortlisted</div>
<div class="stat"><b>${esc(stats?.qualified ?? "–")}</b>Qualified</div>
<div class="stat"><b>${offers.length}</b>Unexpired offers</div></div>
<p class="meta">Scan time · ${stamp(status.at)}${stats ? (stats.fallback ? " · Cloudflare backup" : " · GitHub Actions") : ""}${stats?.cached ? " · Reused a recent review of identical evidence" : ""}</p>
${status.expiresAt ? `<p class="meta">${status.expiresAt > Date.now() ? "Expires" : "Expired"} ${stamp(status.expiresAt)}</p>` : ""}
${failure ? `<p>Backup check at ${stamp(failure.at)}. ${backupMessages.get(failure.reason) || "Public evidence was unavailable."} ${failure.retryAt > Date.now() ? "Backup retries resume after " + stamp(failure.retryAt) + "." : "The backup can retry."} The primary scan runs separately.</p>` : ""}
${offers.map(offer => `<div class="row"><a rel="noreferrer" href="${esc(offer.programUrl)}">${esc(offer.title)}</a></div>`).join("")}
${drops ? '<h3>Why issues stopped</h3>' + drops : ''}</section>
<section class="card"><h2 class="d">Railway worker</h2>
<div class="row"><span>Guild limit</span><strong>${limit}</strong></div>
${plan?.paidPauseUntil ? `<p>Paid drafts are paused until ${stamp(plan.paidPauseUntil)} after recent failures. The unpaid internal plan can still use an available slot.</p>` : ""}
${plan?.cooldownUntil ? `<p>All new drafts, including internal plans, are on cooldown until ${stamp(plan.cooldownUntil)}.</p>` : ""}
<div class="row"><span>Checked this scan</span><strong>${checked ? "Yes" : "Pending"}</strong></div>
<div class="row"><span>Last recorded check-in</span><strong>${stamp(poll?.at)}</strong></div>
<div class="row"><span>Queue response</span><strong>${esc(String(poll?.reason || poll?.state || "Pending").replaceAll("_", " "))}</strong></div>
<div class="row"><span>Last recorded Fair Game assignment</span><strong>${stamp(poll?.lastAssignment)}</strong></div>
<p class="meta">Check-ins are sampled. A quality pause or full workload can delay an assignment. The worker sends drafts only to Guild.</p>
<a href="/guild/admin/workers#railway">Review Railway drafts</a></section>
${plan ? `<section class="card" id="maintenance"><h2 class="d">Internal work · Backup coordination</h2>
<p>Request a private design and regression plan for overlapping backup checks. This unpaid Clanksmith job uses the paired worker’s API budget and one normal work slot. Bounties take priority.</p>
${plan.claimId ? `<a href="/guild/admin/claim?id=${esc(plan.claimId)}">View plan · ${esc(plan.state)}</a>
${plan.saved === "available" ? `<p>The evidence check rejected the test plan. Railway can resend its saved text for evaluation before ${stamp(plan.expiresAt)} without generating another draft.</p>
<form method="post" action="/guild/admin/fairgame"><input type="hidden" name="action" value="recheck-saved-plan"><button class="btn" type="submit">Check saved plan</button></form>`
  : plan.saved === "requested" ? `<p>Waiting for Railway to resend the saved text before ${stamp(plan.expiresAt)}.</p>`
  : plan.saved === "unaccepted" ? `<p>No saved draft passed the evidence check.</p>${plan.preview ? `<details><summary>View rejected text</summary><pre style="white-space:pre-wrap">${esc(plan.preview)}</pre></details>` : ""}`
  : plan.compact === "available" ? `<p>The response exceeded the draft limit. One shorter attempt can use the existing API budget before ${stamp(plan.expiresAt)}. The assignment and deadline stay the same.</p>
<form method="post" action="/guild/admin/fairgame"><input type="hidden" name="action" value="shorten-backup-plan"><button class="btn" type="submit">Retry with a shorter draft</button></form>`
  : plan.compact === "requested" ? `<p>Shorter draft requested. The original deadline is ${stamp(plan.expiresAt)}.</p>` : ""}`
  : plan.state === "queued" ? `<p>Queued for Railway until ${stamp(plan.expiresAt)}. Waiting for an available slot.</p>`
  : `<form method="post" action="/guild/admin/fairgame"><input type="hidden" name="action" value="request-backup-plan"><button class="btn" type="submit">Request one private plan</button></form>
<p class="meta">The request expires in 30 minutes. Only one assignment can start.</p>`}</section>` : ""}` });
}

function signupMs(row) {
  const n = Date.parse(row?.createdAt || "");
  return Number.isFinite(n) ? n : 0;
}

function countSince(members, now, windowMs) {
  return (members || []).filter((member) => {
    const at = signupMs(member);
    return at > 0 && at <= now && now - at <= windowMs;
  }).length;
}

function renderOverviewCards(state, now) {
  const members = state.members || [];
  const realMembers = members.filter(isRealSignup);
  const counts = state.overview?.counts || {};
  const open = counts.progress ?? (state.claims || []).filter((claim) => claim.status === "open" && !isRoutineSatReceipt(claim)).length;
  const review = state.overview?.action?.review ?? 0;
  const day = 24 * 60 * 60 * 1000;
  const fresh = countSince(realMembers, now, day);
  const week = countSince(realMembers, now, 7 * day);
  const leads = (state.overview?.recentLeads || []).map((row) =>
    `<div class="row"><span><a href="/guild/admin/leads">${esc(row.title)}</a></span><span class="meta">${esc(row.createdLabel || "Imported")}</span></div>`
  ).join("") || `<p class="meta">No imported leads yet.</p>`;
  return `<section class="card" id="overview">
<h2 class="d">Right now</h2>
<div class="stats">
<a class="stat" href="/guild/admin/members"><b>${esc(realMembers.length)}</b>Real signups<span class="meta">${esc(members.length)} total</span></a>
<a class="stat${fresh ? " on" : ""}" href="/guild/admin/members"><b>${esc(fresh)}</b>New in 24 hours</a>
<a class="stat" href="/guild/admin/members"><b>${esc(week)}</b>New in 7 days</a>
<a class="stat" href="/guild/admin/claims"><b>${esc(open)}</b>Open claims</a>
</div>
<p>${esc(review)} waiting for the Guild owner. ${esc(state.overview?.reworkLoop?.resubmitted ?? 0)} resubmitted after a return. Grade change after those returns: ${esc(state.overview?.reworkLoop?.gradeChange ?? 0)}. <a href="/guild/admin/claims">Open the review queue</a></p>
${failureReasonSummary(state.overview?.failureReasons)}
${paidDraftPauseSummary(state.overview?.paidDraftPauses)}
<p><a class="btn" href="/guild/admin/members">Open new signups</a></p>
<h3 class="d" style="margin-top:18px;font-size:1.8rem">Recent leads</h3>
${leads}
<p><a href="/guild/admin/leads">All leads</a></p>
${state.overview?.proximity ? renderProximityOverview(state.overview.proximity) : ""}
</section>`;
}

function verifiedLabel(member) {
  if (member.status === "removed") return "Removed";
  if (member.status === "invited") return "Invited";
  if (member.verified === true || member.status === "active") return "Verified";
  return "Not verified";
}

function memberActions(member) {
  if (member.status === "pending") {
    return `<form method="post" action="/guild/admin/resend-signin"><input type="hidden" name="member_id" value="${esc(member.id)}"><button class="btn" type="submit">Resend sign-in</button></form>`;
  }
  if (member.status === "removed") {
    return `<form method="post" action="/guild/admin/reinstate"><input type="hidden" name="member_id" value="${esc(member.id)}"><label><input type="checkbox" name="confirm" value="yes" required> Confirm</label><button class="btn" type="submit">Reinstate</button></form>`;
  }
  return `<form method="post" action="/guild/admin/remove"><input type="hidden" name="member_id" value="${esc(member.id)}"><label><input type="checkbox" name="confirm" value="yes" required> Confirm</label><button class="btn ghost" type="submit">Remove</button></form>`;
}

function renderSignupCards(rows, now, showAll) {
  const sorted = (rows || []).slice().sort((a, b) => signupMs(b) - signupMs(a) || String(a.email || a.id).localeCompare(String(b.email || b.id)));
  const shown = showAll ? sorted : sorted.filter(isRealSignup);
  if (!shown.length) return `<p class="meta">${sorted.length ? "No real signups in this view." : "No members yet."}</p>`;
  const day = 24 * 60 * 60 * 1000;
  return `<div class="signup">${shown.map((member) => {
    const at = signupMs(member);
    const fresh = at > 0 && at <= now && now - at <= day;
    const who = [member.handle, member.email].filter(Boolean);
    const connected = member.agentConnected === true ? "yes" : "no";
    const flags = [
      fresh ? `<span class="flag">New</span>` : "",
      showAll && isTestSignup(member) ? `<span class="flag">Test</span>` : "",
      showAll && member.status === "removed" ? `<span class="flag">Removed</span>` : "",
    ].filter(Boolean).join("");
    return `<article class="card">
<div class="row"><span><strong>${esc(who.join(" · ") || "No handle or email")}</strong></span>${flags ? `<span>${flags}</span>` : ""}</div>
<p class="meta">Signed up ${esc(at ? utcMinute(at) : "unknown")}</p>
<p class="meta">${esc(verifiedLabel(member))}</p>
<p class="meta">Source ${esc(member.source || member.utmSource || "none")} · Campaign ${esc(member.campaign || member.utmCampaign || "none")} · Ad ${esc(member.ad || "none")}</p>
<p class="meta">Agent connected: ${esc(connected)}${member.agent ? " · " + esc(member.agent) : ""}</p>
${memberActions(member)}
</article>`;
  }).join("")}</div>`;
}

function capValue(capacity, key) {
  if (!capacity?.set) return "";
  const value = capacity[key];
  return value == null ? "" : value;
}

function blankCapacity() {
  return {
    maxConcurrent: 0,
    hoursPerWeek: 0,
    openSlots: 0,
    activeClaims: 0,
    set: false,
    lastSeen: null,
    online: false,
    agentState: "unknown",
  };
}

function lastSeenText(capacity) {
  if (!capacity?.lastSeen) return "Never · Offline";
  return utcMinute(capacity.lastSeen) + " · " + (capacity.online ? "Online" : "Offline");
}

function renderGuildCapacity(roster, state, showAll) {
  const sorted = (roster || []).slice().sort((a, b) => signupMs(b) - signupMs(a) || String(a.email || a.id).localeCompare(String(b.email || b.id)));
  const shown = showAll ? sorted : sorted.filter(isRealSignup);
  const byId = new Map((state.members || []).map((member) => [member.id, member.capacity || blankCapacity()]));
  const rows = shown.map((member) => ({ member, capacity: byId.get(member.id) || blankCapacity() }));
  const totals = sumCapacity(rows.map((row) => row.capacity));
  const body = rows.map(({ member, capacity }) => {
    const who = member.handle || member.email || "Member";
    const hours = capacity.set ? String(capacity.hoursPerWeek) : "Not set";
    return `<tr><td>${esc(who)}</td><td>${esc(capacity.openSlots)}</td><td>${esc(capacity.activeClaims)}</td><td>${esc(hours)}</td><td>${esc(lastSeenText(capacity))}</td></tr>`;
  }).join("");
  return `<section class="card" id="guild-capacity"><h2 class="d">Guild capacity</h2>
<p class="meta">Open slots are max concurrent jobs minus active claims. A member is offline when the last Guild Doctor heartbeat is 45 minutes old or older. This summary follows the signup filter.</p>
<div class="stats">
<span class="stat"><b>${esc(totals.openSlots)}</b>Open slots</span>
<span class="stat"><b>${esc(totals.onlineMembers)}</b>Online members</span>
<span class="stat"><b>${esc(totals.hoursPerWeek)}</b>Hours offered / week</span>
</div>
<div class="capacity-wrap"><table class="capacity-table">
<caption class="meta">Spare capacity for members in this view.</caption>
<thead><tr><th scope="col">Member</th><th scope="col">Open slots</th><th scope="col">Active claims</th><th scope="col">Hours/week</th><th scope="col">Last seen</th></tr></thead>
<tbody>${body || `<tr><td colspan="5">No members in this view.</td></tr>`}</tbody>
</table></div>
</section>`;
}

function membersToggle(showAll, notice) {
  const params = new URLSearchParams();
  if (!showAll) params.set("show", "all");
  if (notice) params.set("notice", notice);
  const query = params.toString();
  const href = "/guild/admin/members" + (query ? "?" + query : "");
  const label = showAll ? "Show real signups only" : "Show test and removed";
  return `<nav class="chips" aria-label="Signup filter"><a href="${href}">${label}</a></nav>`;
}

function renderPeople(overview, showAll, testIds) {
  const all = overview?.people || [];
  const shown = all.filter((row) => showAll || !testIds.has(row.id));
  const people = shown.map((row) => {
    const bits = [row.status];
    if (row.paused) bits.push("Paused");
    else if (row.working) bits.push("Working");
    if (row.lastLabel) bits.push("Last seen " + row.lastLabel);
    else bits.push("Not seen yet");
    bits.push("Research " + row.researchToday + " of " + row.researchCap);
    if (row.researchFreesAt) bits.push("frees " + utcMinute(row.researchFreesAt));
    if (row.eligibility) {
      const excluded = formatReasons(row.eligibility.reasons);
      bits.push("Eligible " + row.eligibility.eligible + (excluded ? " (" + excluded + ")" : ""));
      if (row.eligibility.hold === "daily_limit") bits.push("Daily limit");
      if (row.eligibility.hold === "capacity_full") bits.push("No open slots");
    }
    if (row.waiting) bits.push(row.waiting);
    const flags = [
      showAll && testIds.has(row.id) ? `<span class="flag">Test</span>` : "",
      showAll && row.status === "removed" ? `<span class="flag">Removed</span>` : "",
    ].filter(Boolean).join("");
    return `<div class="row"><span>${esc(row.handle || "Member")}${flags ? " " + flags : ""}</span><span class="meta">${esc(bits.join(" · "))}</span></div>`;
  }).join("");
  const empty = all.length && !shown.length
    ? `<p class="meta">No real working members in this view.</p>`
    : `<p class="meta">No active members yet.</p>`;
  return `<section class="card" id="working-members"><h2 class="d">Working members</h2>${people || empty}</section>`;
}

function renderMoney(overview) {
  const money = overview?.money || {};
  return `<section class="card" id="money"><h2 class="d">Totals</h2>
<p>Unpaid member shares · ${moneyLine(money.owed, "None recorded.")}</p>
<p>Paid: ${moneyLine(money.paid, "Nothing marked paid.")}</p>
<p class="meta">Unpaid shares are ledger entries with no member payment recorded. Sponsor receipts and forecasts are separate. This page does not move money.</p></section>`;
}

function leadUrlForm(id) {
  return `<form method="post" action="/guild/admin/lead-url"><input type="hidden" name="id" value="${esc(id)}"><input name="url" type="url" required placeholder="https://github.com/org/repo or program URL"><button class="btn" type="submit">Save URL</button></form>`;
}

function clearFailureHoldForm(jobId) {
  return `<form method="post" action="/guild/admin/clear-failure-hold"><input type="hidden" name="jobId" value="${esc(jobId)}"><button class="btn" type="submit">Clear hold</button></form>`;
}

function briefGapsSection(overview) {
  const gaps = Array.isArray(overview?.briefGaps) ? overview.briefGaps : [];
  if (!gaps.length) return "";
  const rows = gaps.map((row) => {
    const extras = [];
    if (row.payer) extras.push(esc(row.payer));
    if (row.amount) extras.push("stated $" + esc(row.amount) + (row.currency ? " " + esc(row.currency) : ""));
    if (row.reason) extras.push(esc(row.reason));
    if (row.missing) extras.push(esc(row.missing));
    const url = httpsUrl(row.url);
    if (url) extras.push(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">source</a>`);
    const form = String(row.id || "").startsWith("lead-") ? leadUrlForm(row.id) : "";
    return `<div class="row"><span>${esc(row.title || row.id)}</span><span class="meta">${extras.join(" · ")}</span></div>${form}`;
  }).join("");
  return `<div id="brief-gaps"><h3 class="d" style="margin-top:18px;font-size:1.8rem">Blocked paid leads (missing work brief)</h3>
<p class="meta">These paid leads stay off the worker queue until a repository or program page is stored.</p>
${rows}</div>`;
}

function liveTargetsSection(overview) {
  const targets = Array.isArray(overview?.liveTargets) ? overview.liveTargets : [];
  if (!targets.length) return "";
  const rows = targets.map((row) => {
    const extras = ["Live"];
    if (row.payer) extras.push(esc(row.payer));
    if (row.amount) extras.push("stated $" + esc(row.amount) + (row.currency ? " " + esc(row.currency) : ""));
    const url = httpsUrl(row.url);
    if (url) extras.push(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">source</a>`);
    const form = String(row.id || "").startsWith("lead-") ? leadUrlForm(row.id) : "";
    return `<div class="row"><span>${esc(row.title || row.id)}</span><span class="meta">${extras.join(" · ")}</span></div>${form}`;
  }).join("");
  return `<div id="live-targets"><h3 class="d" style="margin-top:18px;font-size:1.8rem">Live targets</h3>
<p class="meta">These stay visible here and are not handed to fork-only workers. Attach a public GitHub repository URL to unblock a stored lead for local checkout.</p>
${rows}</div>`;
}

function failureHoldReasonText(reasons) {
  return (Array.isArray(reasons) ? reasons : [])
    .map((item) => {
      const reason = String(item?.reason || "").trim();
      if (!reason) return "";
      const count = Number(item?.count);
      return Number.isFinite(count) && count > 0 ? reason + " " + count : reason;
    })
    .filter(Boolean)
    .join(", ");
}

function failureHoldsSection(overview) {
  const holds = Array.isArray(overview?.failureHolds) ? overview.failureHolds : [];
  if (!holds.length) return "";
  const rows = holds.map((row) => {
    const extras = [];
    if (row.payer) extras.push(esc(row.payer));
    if (row.amount) extras.push("stated $" + esc(row.amount) + (row.currency ? " " + esc(row.currency) : ""));
    extras.push(esc(row.count) + " failures");
    extras.push(esc(row.workers) + " workers");
    const until = formatDue(row.holdUntil);
    if (until) extras.push("until " + esc(until));
    const reasons = failureHoldReasonText(row.reasons);
    if (reasons) extras.push(esc(reasons));
    const url = httpsUrl(row.url);
    if (url) extras.push(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">source</a>`);
    const jobId = String(row.jobId || "");
    const urlForm = jobId.startsWith("lead-") ? leadUrlForm(jobId) : "";
    return `<div class="row"><span>${esc(row.title || row.jobId)}</span><span class="meta">${extras.join(" · ")}</span></div>${urlForm}${clearFailureHoldForm(jobId)}`;
  }).join("");
  return `<div id="failure-holds"><h3 class="d" style="margin-top:18px;font-size:1.8rem">Failure-held jobs</h3>
<p class="meta">These paid jobs stay off the worker queue while repeated quality or model failures hold them. Holds expire on their own. Attach a repository or program URL to a stored lead, or clear a hold, to return the job to the paid queue.</p>
${rows}</div>`;
}

function renderLeadsPage(state, jobs) {
  const counts = state.overview?.counts || {};
  const catalog = (jobs || []).filter((job) => String(job?.id || "").startsWith("lead-"))
    .slice()
    .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));
  const rows = catalog.length
    ? catalog.map((job) => `<div class="row"><span>${esc(job.title || job.id)}</span><span class="meta">${esc(job.id)}${job.createdAt ? " · " + esc(utcMinute(job.createdAt)) : ""}</span></div>`).join("")
    : (state.overview?.recentLeads || []).map((row) => `<div class="row"><span>${esc(row.title)}</span><span class="meta">${esc(row.createdLabel || "Imported")}</span></div>`).join("");
  return `<section class="card" id="leads"><h2 class="d">Leads</h2>
<p class="meta">Board jobs that can be assigned: ${esc(counts.board ?? 0)}. Imported leads: ${esc(counts.leads ?? 0)}. Other sources: ${esc(counts.other ?? 0)}. Live targets kept off the worker queue: ${esc(counts.live ?? 0)}.</p>
${briefGapsSection(state.overview)}
${rows || `<p class="meta">No imported leads yet.</p>`}
${liveTargetsSection(state.overview)}
${failureHoldsSection(state.overview)}
</section>`;
}

function failureReasonSummary(counts) {
  const entries = Object.entries(counts || {});
  if (!entries.length) return "";
  const text = entries.map(([reason, count]) => reason + " " + count).join(", ");
  return `<p class="meta">Draft failures in the last 7 days: ${esc(text)}.</p>`;
}

function clearPaidDraftPauseForm(workerId) {
  return `<form method="post" action="/guild/admin/clear-paid-draft-pause"><input type="hidden" name="workerId" value="${esc(workerId)}"><button class="btn" type="submit">Clear pause</button></form>`;
}

function paidDraftPauseSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return "";
  const text = list.map((row) => {
    const reasons = (row.reasons || []).map((item) => {
      const tools = Array.isArray(item.tools) && item.tools.length ? " (" + item.tools.join(", ") + ")" : "";
      return item.reason + " " + item.count + tools;
    }).join(", ");
    const until = formatDue(row.until);
    const skipped = Number(row.skipped) > 0 ? ", skipped " + row.skipped : "";
    return row.workerId + (until ? " until " + until : "") + (reasons ? ": " + reasons : "") + skipped;
  }).join("; ");
  const forms = list.map((row) => clearPaidDraftPauseForm(row.workerId)).join("");
  return `<p class="meta">Paid drafts paused: ${esc(text)}.</p>${forms}`;
}

function renderOverview(overview, view) {
  if (!overview) return "";
  const counts = overview.counts || {};
  const stats = [
    ["progress", counts.progress, "In progress"],
    ["submitted", counts.submitted, "Awaiting review"],
    ["", counts.graded, "Graded"],
    ["accepted", counts.accepted, "Accepted"],
    ["rejected", counts.rejected, "Rejected"],
    ["rework", counts.rework, "Rework"],
  ];
  const chips = [
    ["", "All"],
    ["progress", "In progress"],
    ["submitted", "Submitted"],
    ["accepted", "Accepted"],
    ["rejected", "Rejected"],
    ["rework", "Rework"],
  ];
  const progress = (overview.inProgress || []).map((row) => `<article class="card">
<h3><a href="/guild/admin/claim?id=${esc(row.id)}">${esc(row.title)}</a></h3>
<p class="meta">${esc(row.handle || "Unknown member")}${row.worker ? " · worker " + esc(row.worker) : ""}${row.claimedLabel ? " · claimed " + esc(row.claimedLabel) : ""}${row.heldLabel ? " · held " + esc(row.heldLabel) : ""}${row.progressLabel ? " · last progress " + esc(row.progressLabel) : ""}</p>
${row.jobId ? `<p class="meta">Job ${esc(row.jobId)}</p>` : ""}
${row.proof ? `<span class="flag">Proof</span>` : ""}${row.verification ? `<span class="flag">${esc(row.verification)}</span>` : ""}
${row.stale ? `<span class="flag">Stuck</span>` : ""}${row.busy ? `<span class="flag">Busy for other workers</span>` : ""}${row.rework ? `<span class="flag">Rework</span>` : ""}
${row.busy ? `<p class="meta">Other workers on this membership get busy from next_guild_work while this claim is open.</p>` : ""}
${row.stale ? `<p class="meta">Held at least 6 hours with no write-up.</p>` : ""}
</article>`).join("") || `<p class="meta">Nothing is held right now. next_guild_work is not blocked by another worker.</p>`;
  const recent = (overview.recent || []).map((row) => {
    const score = row.score == null ? "No score yet" : "Score " + row.score + (row.source ? " " + row.source : "");
    return `<div class="row"><span><a href="/guild/admin/claim?id=${esc(row.id)}">${esc(row.title)}</a> <span class="meta">${esc(row.handle)} · ${esc(score)} · ${esc(row.outcome)}${row.atLabel ? " · " + esc(row.atLabel) : ""}</span></span></div>`;
  }).join("") || `<p class="meta">No finished submissions yet.</p>`;
  const action = overview.action || {};
  const claimHref = (key) => key ? "/guild/admin/claims?view=" + key : "/guild/admin/claims";
  return `<section class="card" id="claims-desk">
<h2 class="d">Right now</h2>
<p>Open claims, who holds them, and whether another worker would get busy.</p>
<div class="stats">
${stats.map(([key, count, label]) => `<a class="stat${view === key && key ? " on" : ""}" href="${claimHref(key)}"><b>${esc(count ?? 0)}</b>${esc(label)}</a>`).join("")}
</div>
<p class="meta">Board jobs that can be assigned: ${esc(counts.board ?? 0)}. Other sources: ${esc(counts.other ?? 0)}. Live targets kept off the worker queue: ${esc(counts.live ?? 0)}.</p>
${failureReasonSummary(overview.failureReasons)}
${paidDraftPauseSummary(overview.paidDraftPauses)}
${eligibilitySummary(overview.eligibility)}
${(overview.liveTargets || []).length ? `<h3 class="d" style="margin-top:18px;font-size:1.8rem">Live targets</h3><p class="meta">These stay visible here and are not handed to fork-only workers.</p>${overview.liveTargets.map((row) => `<div class="row"><span>${esc(row.title)}</span><span class="meta">Live</span></div>`).join("")}` : ""}
${renderProofOverview(overview.proof)}
${renderProximityOverview(overview.proximity)}
<h3 class="d" style="margin-top:18px;font-size:1.8rem">In progress</h3>
${progress}
<h3 class="d" style="margin-top:18px;font-size:1.8rem">Needs a decision</h3>
<p>${esc(action.review ?? 0)} waiting for the Guild owner. ${esc(counts.autoAccepted ?? 0)} auto-accepted. ${esc(counts.autoReturned ?? 0)} auto-returned. ${esc(overview.reworkLoop?.resubmitted ?? 0)} resubmitted after a return. Grade change after those returns: ${esc(overview.reworkLoop?.gradeChange ?? 0)}. ${esc(action.regrade ?? 0)} still on a heuristic grade or no model grade. ${esc(action.held ?? 0)} held right now.</p>
${renderReviewQueue(overview.reviewQueue)}
<p><a class="btn" href="#queue">Open the review queue</a></p>
<h3 class="d" style="margin-top:18px;font-size:1.8rem">Recently finished</h3>
${recent}
<nav class="chips" aria-label="Filter claims">
${chips.map(([key, label]) => `<a class="${view === key ? "on" : ""}" href="${claimHref(key)}">${esc(label)}</a>`).join("")}
</nav>
</section>`;
}

function ownerReview(claim) {
  return isMarketDraft(claim) || (claim.reviewStatus?.owner || (claim.inAutomaticReview ? "independent" : "owner")) === "owner";
}

function approvalDefaults(claim) {
  // A private draft can inherit a currency from the forecast of a program cap.
  const unpriced = !claim.commissioned && (claim.amount == null || claim.amount === "");
  const forecastOnly = unpriced && claim.jobId?.startsWith("draft-") && Number.isFinite(claim.maxReward) && claim.maxReward > 0;
  const currency = forecastOnly ? "" : claim.currency;
  return { currency, optional: unpriced && !currency };
}

function unpaidPlanActions(claim, next = "/guild/admin/claims") {
  const market = isMarketDraft(claim);
  if (claim.status !== "submitted") return `<p class="meta">${market ? "Draft" : "Plan"} status · ${esc(claim.status)}</p>`;
  return `<p class="meta">${market ? "Manual review only. The draft stays private. Nothing is paid or sent to the market." : "Review this private, unpaid plan once. Your decision ends the assignment."}</p>
<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${esc(claim.submissionRevision || 0)}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="version" value="${esc(claim.versions?.length || 0)}">
<input type="hidden" name="next" value="${esc(next)}">
<label>Note for the member<input name="note" maxlength="280" placeholder="Optional"></label>
<button class="btn hot" type="submit" name="decision" value="accept">${market ? "Accept without payout" : "Accept plan"}</button>
<button class="btn ghost" type="submit" name="decision" value="reject">${market ? "Reject draft" : "Reject plan"}</button>
</form>`;
}

function marketDraftCard(claim, next) {
  return `<article class="card">
<h3>${esc(claim.title || claim.jobId)}</h3>
<p class="meta">${esc(claim.handle)} · Private market draft${next ? "" : ` · <a href="/guild/admin/claim?id=${esc(encodeURIComponent(claim.id))}">Open claim</a>`}</p>
${claim.reviewBrief ? `<details><summary>Saved assignment brief</summary><pre style="white-space:pre-wrap">${esc(claim.reviewBrief)}</pre></details>` : ""}
${claim.workResult ? `<pre style="white-space:pre-wrap">${esc(claim.workResult)}</pre>` : ""}
${claim.note ? `<p>${esc(claim.note)}</p>` : ""}
${unpaidPlanActions(claim, next)}
</article>`;
}

function renderReviewStatus(claim) {
  const review = claim.reviewStatus;
  if (!review) return "";
  const retry = review.retryAt ? " Retry after " + formatDue(review.retryAt) + "." : "";
  const cutoff = review.escalateAt ? " The Guild owner can step in after " + formatDue(review.escalateAt) + "." : "";
  return `<p class="meta">${esc(review.reason + retry + cutoff)}</p>`;
}

function adminShell(current, note, content) {
  const [heading, lede] = ADMIN_COPY[current];
  return shell({
    title: heading + " · Clanksmith guild",
    heading,
    lede,
    current: "admin",
    admin: current,
    main: `
${note ? `<p class="notice" role="status">${esc(note)}</p>` : ""}
${content}`,
  });
}

export function renderCosts(report) {
  return adminShell("costs", "", costsContent(report));
}

export function renderAdmin({ state, notice, view = "", page = "overview", jobs = [], now = Date.now(), signups = null, show = "" }) {
  const note = notice === "revision-queued" ? "Revision queued for the paired worker." : notice === "accepted" ? "Submission accepted."
    : notice === "rejected" ? "Submission rejected."
    : notice === "rework" ? "Returned for rework. The claim stays with the member."
    : notice === "reopened" ? "Board job reopened. It can be claimed again."
    : notice === "grade-ok" ? "Model grade check passed and the call was counted in AI costs. This was only a test, so no board work was submitted."
    : notice === "grade-uncounted" ? "Model grade check passed, but the call was not counted in AI costs."
    : notice === "grade-failed" ? "Model grade check did not pass. The log has the status. No key is shown."
    : notice === "regraded" ? "Regraded. The earlier score stays in the history. Nothing was paid."
    : notice === "regrade-failed" ? "Regrade did not save. The claim is unchanged."
    : notice === "removed" ? "Member removed. Open claims went back to the pool."
    : notice === "resent" ? "Sign-in email sent again."
    : notice === "paid" ? "Payment recorded."
    : notice === "payment-reference" ? "Payment reference saved."
    : notice === "split" ? "The cut is saved for the next acceptance."
    : notice === "lead-updated" ? "Lead URL saved."
    : notice === "lead-invalid" ? "That URL cannot resolve this lead. Use a repository or program page."
    : notice === "lead-missing" ? "That lead was not found."
    : notice === "hold-cleared" ? "Failure hold cleared."
    : notice === "hold-missing" ? "That failure hold was not found."
    : notice === "pause-cleared" ? "Paid-draft pause cleared."
    : notice === "pause-missing" ? "That paid-draft pause was not found."
    : noticeText(notice);
  if (page === "attribution") {
    const content = landingTestSection(state.economics, state.landingTestActive) + economicsSection(state.economics) + (attributionSection(state) || `<section class="card" id="attribution"><h2 class="d">Guild acquisition</h2><p><strong>${state.adsReportingConfigured ? "Ads API key configured" : "Ads API key missing"} · ${state.analyticsReady ? "PostHog configured" : "PostHog unconfigured"}</strong></p><p class="meta">Waiting for the first new request.</p></section>`);
    return adminShell(page, note, content);
  }
  const memberPercent = Math.round((state.settings?.memberBps ?? 8000) / 100);
  const guildPercent = 100 - memberPercent;
  const submitted = (state.claims || []).filter(claim => claim.status === "submitted" && !isRoutineSatReceipt(claim));
  const payoutFor = (memberId) => (state.members || []).find((member) => member.id === memberId) || {};
  const externallyClosed = externallyClosedJobIds(state.closedJobs);
  const ownerSubmitted = submitted.filter(ownerReview);
  const hiddenReview = { closedUpstream: 0, noPayableFinding: 0, noDeliverable: 0 };
  const pending = [];
  for (const claim of ownerSubmitted) {
    const skip = ownerReviewSkipReason(claim, externallyClosed);
    if (skip) hiddenReview[skip] += 1;
    else pending.push(claim);
  }
  pending.sort(compareByExpectedValue);
  const automatic = submitted.filter(claim => !ownerReview(claim));
  const payoutText = (memberId) => {
    const member = payoutFor(memberId);
    if (!member.payout) return "Payout wallet: none yet.";
    return (member.payoutSource === "privy" ? "Privy wallet: " : "Payout wallet: ") + member.payout;
  };
  const gradeText = (claim) => {
    const grade = claim.grade;
    if (!grade || !Number.isFinite(grade.score)) return "";
    const flags = (grade.flags || []).filter(Boolean).join(", ");
    const source = grade.source === "model" ? "Model grade." : grade.source === "verified" ? "Machine check. This score is not a model grade." : "Heuristic grade. The model did not grade this write-up.";
    return `<p class="meta">Grade ${esc(grade.score)} of 100. ${source} ${esc(grade.rationale || "")}${flags ? " Flags: " + esc(flags) + "." : ""} The owner still approves. This grade does not pay anyone.</p>`;
  };
  const regradeHistory = (claim) => {
    const history = Array.isArray(claim.gradeHistory) ? claim.gradeHistory : [];
    const current = claim.grade;
    if (!history.length || !current || !Number.isFinite(current.score)) return "";
    const lines = [];
    for (let index = 0; index < history.length; index += 1) {
      const row = history[index];
      const next = index + 1 < history.length ? history[index + 1] : current;
      const fromScore = row?.score;
      const toScore = next?.score;
      if (!Number.isFinite(fromScore) || !Number.isFinite(toScore)) continue;
      const fromSource = row?.source === "model" ? "model" : row?.source === "verified" ? "verified" : "heuristic";
      const toSource = next?.source === "model" ? "model" : next?.source === "verified" ? "verified" : "heuristic";
      const at = formatDue(row?.at);
      lines.push(fromScore + " " + fromSource + " to " + toScore + " " + toSource + (at ? ". " + at : ""));
    }
    if (!lines.length) return "";
    return `<p class="meta">${lines.map((line) => esc(line)).join("<br>")}</p>`;
  };
  const queue = pending.map((claim) => {
    if (isMarketDraft(claim)) return marketDraftCard(claim);
    const { currency, optional } = approvalDefaults(claim);
    return claim.prizeProject || isMaintenance(claim) ? `<article class="card">
<h3>${esc(claim.title || claim.jobId)}</h3>
<p class="meta">${esc(claim.handle)} · ${isMaintenance(claim) ? "Internal engineering plan" : "Volunteer prize research"}</p>
<p><a href="/guild/admin/claim?id=${esc(claim.id)}">Review this plan</a></p>
<pre style="white-space:pre-wrap">${esc(claim.workResult)}</pre>
${unpaidPlanActions(claim)}
</article>` : `<article class="card">
<h3><a href="${esc(claim.url)}">${esc(claim.title || claim.jobId)}</a></h3>
<p><a href="/guild/admin/claim?id=${esc(claim.id)}">Review this claim</a></p>
<p class="meta">${esc(claim.handle)} · ${optional ? "No stated amount" : "stated " + esc(claim.amount) + " " + esc(currency)}</p>
<p class="meta">Expected value ${esc(Number.isFinite(Number(claim.ev)) ? claim.ev : 0)} USD (${esc(claim.evBasis || "unpriced")}).${claim.evNote === "test_work" ? " Test or preview work excluded from forecasts." : claim.evNote === "no_deliverable" ? " No deliverable identified by review." : ""}</p>
<p class="meta">${esc(payoutText(claim.memberId))}</p>
${gradeText(claim)}
${regradeHistory(claim)}
<form method="post" action="/guild/admin/regrade">
<input type="hidden" name="claimId" value="${esc(claim.id)}">
<button class="btn" type="submit">Regrade</button>
</form>
${claim.workResult ? `<pre style="white-space:pre-wrap">${esc(claim.workResult)}</pre>` : `<p><a href="${esc(claim.deliverableUrl)}">${linkText(claim.deliverableUrl)}</a></p>`}
${revisionHistory(claim)}${draftReview(claim)}
<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="version" value="${claim.versions?.length || 0}">
<input type="hidden" name="decision" value="accept">
<label>Amount<input name="gross" inputmode="decimal" value="${esc(claim.amount)}"${optional ? "" : " required"}${claim.commissioned ? " readonly" : ""}></label>
<label>Currency<input name="currency" value="${esc(currency)}" maxlength="12"${optional ? "" : " required"}${claim.commissioned ? " readonly" : ""}></label>
<p class="meta">${optional ? "Leave amount and currency blank to approve with no payout, or fill both to record a member share at the current split." : "Approving records the member share at the current split."} Nothing here moves money.</p>
<label>Note<input name="note" maxlength="280"></label>
<button class="btn hot" type="submit">Approve</button>
</form>
<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="version" value="${claim.versions?.length || 0}">
<input type="hidden" name="decision" value="reject">
<label>Reason<input name="note" maxlength="280" placeholder="Optional"></label>
<button class="btn ghost" type="submit">Reject</button>
</form>
<form method="post" action="/guild/admin/rework">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<label>Note for the member<input name="note" maxlength="280" placeholder="What to add before resubmitting"></label>
<button class="btn" type="submit">Rework</button>
</form>
${claim.workResult && (!claim.revisionRequest || claim.revisionRequest.failure || claim.revisionExpired) && claim.workerId && claim.workerId !== "mcp" && claim.workAuthor !== "sat-trial" && !claim.sourceJobId?.startsWith("math-3sat-") && !isProofJobId(claim.sourceJobId) && (claim.versions?.length || 0) < 2 ? `<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}"><input type="hidden" name="version" value="${claim.versions?.length || 0}"><input type="hidden" name="decision" value="revise">
<label>Changes for Codex<textarea name="note" minlength="10" maxlength="3000" required></textarea></label><button class="btn" type="submit">Request revision</button></form>` : ""}
</article>`;
  }).join("") || `<p class="meta">No submissions waiting for your decision.</p>`;
  const ledger = (state.ledger || []).map((row) => {
    const needsReference = row.status === "paid" && !row.reference;
    const settlementForm = row.status === "owed" || needsReference
      ? `<form class="stack" method="post" action="/guild/admin/paid">
<input type="hidden" name="ledger_id" value="${esc(row.id)}">
<label>Payment reference<input name="reference" required maxlength="120" autocomplete="off" placeholder="Bank reference or transaction hash"></label>
<button class="btn" type="submit">${needsReference ? "Add reference" : "Mark paid"}</button>
</form>` : "";
    const paidDetails = row.status === "paid"
      ? `<p class="meta">Payment recorded ${esc(when(Date.parse(row.paidAt)) || row.paidAt || "")}${row.reference ? " · Reference " + esc(row.reference) : ""}</p>`
      : "";
    const notices = Object.entries(row.notifications || {}).map(([kind, status]) => {
      const event = kind === "paid" ? "Payment email" : "Approval email";
      const label = status === "sent" ? "sent" : status === "needs_attention" ? "needs attention" : "queued for delivery";
      return `<p class="meta">${event} ${label}.</p>`;
    }).join("");
    const title = row.title || (state.claims || []).find(claim => claim.id === row.claimId)?.title || row.jobId;
    const claimLink = row.claimId ? `<a href="/guild/admin/claim?id=${esc(encodeURIComponent(row.claimId))}">${esc(title)}</a>` : esc(title);
    return `<article class="card"><div class="row"><span><strong>${esc(row.handle)}</strong> ${esc(row.memberAmount)} ${esc(row.currency)}<br><span class="meta">${payoutLabel(row)} · Guild ${esc(row.guildAmount)} ${esc(row.currency)} · ${esc(row.memberBps / 100)}/${esc(row.guildBps / 100)}</span></span>${settlementForm}</div>
<p class="meta">${claimLink} · Gross ${esc(row.gross)} ${esc(row.currency)}</p>
${paidDetails}${notices}<p class="meta">${esc(payoutText(row.memberId))}</p></article>`;
  }).join("") || `<p class="meta">No payout rows yet.</p>`;
  const roster = Array.isArray(signups) ? signups : (state.members || []);
  const showAll = String(show || "").toLowerCase() === "all";
  const testIds = new Set();
  for (const row of roster) if (isTestSignup(row)) testIds.add(row.id);
  for (const row of state.members || []) if (isTestSignup(row)) testIds.add(row.id);
  const filtered = (() => {
    const allowed = new Set(["progress", "submitted", "accepted", "rejected", "rework"]);
    if (!allowed.has(view)) return "";
    const rows = (state.claims || []).filter((claim) => !isRoutineSatReceipt(claim) && claimView(claim) === view);
    if (view === "submitted") rows.sort(compareByExpectedValue);
    const shown = rows.slice(0, 40);
    const body = shown.map((claim) => `<div class="row"><span><a href="/guild/admin/claim?id=${esc(claim.id)}">${esc(claim.title || claim.jobId || "Claim")}</a> <span class="meta">${esc(claim.handle || "")} · ${esc(claim.status)}${claim.workerId ? " · worker " + esc(claim.workerId) : ""}</span></span></div>`).join("") || `<p class="meta">Nothing in this filter.</p>`;
    const more = rows.length > shown.length ? `<p class="meta">Showing 40 of ${esc(rows.length)}.</p>` : "";
    return `<section class="card" id="claims"><h2 class="d">Filtered claims</h2>${body}${more}<p class="meta">Actions stay in the review queue below.</p></section>`;
  })();
  const commissions = `<section class="card" id="commissions"><h2 class="d">Sponsor commissions</h2>
<p>Record a sponsor agreement for the exact deliverable below. The worker sees the brief and fee. The agreement link stays in this desk.</p>
<form method="post" action="/guild/admin/commission">
<label>Agreed deliverable<select name="brief">${commissionBriefs.map(b => `<option value="${esc(b.id)}">${esc(b.title)}. ${esc(b.workBrief)}</option>`).join("")}</select></label>
<label>Agreement link<input type="url" name="agreement" required></label>
<label>Agreed fee<input name="amount" inputmode="decimal" required></label><label>Currency<input name="currency" placeholder="CAD" required></label>
<label>Last day to start (UTC)<input type="date" name="deadline" required></label>
<label>Eligible member<select name="member_id"><option value="">Any opted-in member</option>${(state.members || []).filter(m => m.status === "active").map(m => `<option value="${esc(m.id)}">${esc(m.handle)}</option>`).join("")}</select></label>
<button class="btn" type="submit">Queue agreed work</button></form>
${(state.commissions || []).map(c => `<div class="row"><a href="${esc(c.agreement)}">${esc(c.briefId)}</a><span>${esc(c.amount)} ${esc(c.currency)} · ${esc(c.status)}</span></div>`).join("")}
</section>`;
  const settings = `<section class="card" id="split">
<h2 class="d">Cut</h2>
<p class="split"><span>Member <b>${esc(memberPercent)}%</b></span><span>Guild <b>${esc(guildPercent)}%</b></span></p>
<form method="post" action="/guild/admin/settings">
<label>Member percent<input name="member_percent" inputmode="numeric" required value="${esc(memberPercent)}"></label>
<button class="btn" type="submit">Save cut</button>
</form>
<p class="meta">Default is 80 for the member and 20 for the guild. Saving does not change rows already accepted.</p>
</section>`;
  const hiddenReviewCount = hiddenReview.closedUpstream + hiddenReview.noPayableFinding + hiddenReview.noDeliverable;
  const hiddenReviewNote = hiddenReviewCount ? `<p class="meta">${esc(hiddenReviewCount)} submitted ${hiddenReviewCount === 1 ? "claim is" : "claims are"} hidden from this queue: ${[
    hiddenReview.closedUpstream ? hiddenReview.closedUpstream + " closed upstream" : "",
    hiddenReview.noPayableFinding ? hiddenReview.noPayableFinding + " no payable finding" : "",
    hiddenReview.noDeliverable ? hiddenReview.noDeliverable + " no deliverable" : "",
  ].filter(Boolean).join(", ")}. They remain in the claims table and at their claim URLs.</p>` : "";
  const queueSection = `<section id="queue"><h2 class="d" style="margin-top:22px">Waiting for review</h2>${hiddenReviewNote}${submitted.some(claim => !claim.prizeProject && !isMarketDraft(claim)) ? `<form method="post" action="/guild/admin/regrade"><input type="hidden" name="all" value="true"><input type="hidden" name="status" value="submitted"><button class="btn" type="submit">Regrade all submitted</button></form><p class="meta">Regrade runs the current grader on stored write-ups and skips volunteer plans and private market drafts. It does not change claim status and it does not pay anyone. One call covers 25 submitted claims.</p>` : ""}${automatic.length ? `<h3>Automatic review</h3><ul>${automatic.map(claim => `<li><a href="/guild/admin/claim?id=${encodeURIComponent(claim.id)}">${esc(claim.title || claim.jobId || "Draft")}</a>${renderReviewStatus(claim)}</li>`).join("")}</ul>` : ""}${queue}</section>`;
  const closed = `<section class="card" id="closed"><h2 class="d">Closed board jobs</h2>
<p>Reopen a listing that was closed by mistake. Reopening does not pay anyone and does not change a claim that is already accepted.</p>
<form method="post" action="/guild/admin/reopen">
<label>Board job id<input name="job_id" maxlength="80" required placeholder="gh-expensify-106264" spellcheck="false"></label>
<button class="btn" type="submit">Reopen</button>
</form>
<form method="post" action="/guild/admin/grade-check">
<button class="btn" type="submit">Check model grade</button>
</form>
<p class="meta">The grade check sends one fixed note to the model. It does not submit board work and it does not show the key.</p>
${(state.closedJobs || []).map((job) => `<div class="row"><span>${esc(job.id)} <span class="meta">${esc(job.reason || "closed")}</span></span><form method="post" action="/guild/admin/reopen"><input type="hidden" name="job_id" value="${esc(job.id)}"><button class="btn" type="submit">Reopen</button></form></div>`).join("") || `<p class="meta">No closed jobs in this desk.</p>`}
</section>`;
  const sections = {
    overview: renderOverviewCards(state, now),
    members: `${renderGuildCapacity(roster, state, showAll)}<section class="card" id="members"><h2 class="d">Signups</h2><p class="meta">${esc(signupCountText(roster))}</p>${membersToggle(showAll, notice)}${renderSignupCards(roster, now, showAll)}<p class="meta">Waitlist emails already stored in KV are imported as invited members. The old export stays at /guild/signups.</p></section>${renderPeople(state.overview, showAll, testIds)}`,
    claims: `${state.overview ? renderOverview(state.overview, view) : ""}${filtered}${queueSection}`,
    leads: renderLeadsPage(state, jobs),
    ledger: `${renderMoney(state.overview)}<section id="ledger"><h2 class="d" style="margin-top:22px">Ledger</h2>${ledger}</section>${commissions}`,
    outcomes: `${deliveryLine(state.overview?.delivery)}${ownerDeliverySection(state)}${closed}`,
    settings,
  };
  const current = Object.hasOwn(sections, page) ? page : "overview";
  return adminShell(current, note, sections[current]);
}

function reviewOrder(claims, closedJobs) {
  const closed = externallyClosedJobIds(closedJobs);
  return (claims || [])
    .filter((claim) => claim.status === "submitted" && ownerReview(claim) && !isRoutineSatReceipt(claim) && !ownerReviewSkipReason(claim, closed))
    .slice()
    .sort(compareByExpectedValue);
}

function renderReviewQueue(queue) {
  if (!queue?.count) return "";
  const noun = queue.count === 1 ? "claim" : "claims";
  const items = (queue.top || []).map((item) => {
    const extras = [];
    if (item.payer) extras.push(esc(item.payer));
    extras.push(esc(item.ev) + " USD");
    if (Number.isFinite(Number(item.maxReward)) && Number(item.maxReward) > 0) {
      extras.push("stated $" + esc(item.maxReward) + (item.currency ? " " + esc(item.currency) : ""));
    }
    extras.push(item.grade == null ? "ungraded" : "grade " + esc(item.grade));
    return `<li><a href="/guild/admin/claim?id=${esc(item.id)}">${esc(item.title || item.id)}</a> ${extras.join(", ")}</li>`;
  }).join("");
  return `<p class="meta">Review queue expected value ${esc(queue.totalEv)} USD across ${esc(queue.count)} ${noun}.</p>${items ? `<ol>${items}</ol>` : ""}`;
}

function jobFor(claim, jobs) {
  const ids = [claim.sourceJobId, claim.jobId, String(claim.jobId || "").replace(/^draft-/, "")].filter(Boolean);
  return (jobs || []).find((job) => ids.includes(job.id)) || null;
}

function claimNotice(code, claim) {
  if (code === "supervised" && claim.supervisedReworkApproved === true) return "Approval saved for this rework attempt.";
  if (code === "accepted") return "Submission accepted.";
  if (code === "rejected") return "Submission rejected.";
  if (code === "rework") return "Returned for rework. The claim stays with the member.";
  if (code === "regraded") return "Regraded. The earlier score stays in the history. Nothing was paid.";
  if (code === "regrade-failed") return "Regrade did not save. The claim is unchanged.";
  if (code === "reopened") return "Board job reopened. It can be claimed again.";
  if (code === "kernel-recorded") return "Kernel result recorded. Nothing was sent to a public registry, and nothing was paid.";
  if (code === "kernel-failed") return "The kernel result was not saved. The claim is unchanged.";
  if (code === "publish-off") return "Public submission is off. Nothing was sent to Palomar, Hexagon, or GitHub.";
  if (code === "lookup-recorded") return "Registry lookup stored. This was a read, not a submission.";
  if (code === "lookup-failed") return "The registry lookup did not complete. Nothing was submitted.";
  if (code === "undone") return "Automatic decision undone. The claim is back in the review queue.";
  return "";
}

function renderProximityOverview(proximity) {
  const row = proximity || {};
  const kinds = row.byKind || {};
  const kindLine = ["upper-family-search", "lean-lemma", "lower-step", "cleanup"]
    .map((kind) => kind + " " + (kinds[kind] ?? 0))
    .join(". ");
  const locked = (row.locked || []).length;
  return `<div id="proximity-prize"><h3 class="d" style="margin-top:18px;font-size:1.8rem">Proximity Prize</h3>
<p>${row.seeded ? "Catalog on." : "Catalog off until the owner seeds it."} Knob ${esc(row.knobUsd ?? 0)} USD. Offer total ${esc(row.offerEv ?? 0)} USD. Claim total ${esc(row.claimEv ?? 0)} USD.</p>
<p class="meta">${esc(kindLine)}. Pending verification ${esc(row.pending ?? 0)}. Verified ${esc(row.verified ?? 0)}. Open ${esc(row.open ?? 0)}. Lower-step locked ${esc(locked)}.</p>
<p class="meta">These totals sit beside the review queue. A knob of 0 USD leaves the review queue unchanged. The owner box verifies receipts. The Guild does not submit them externally.</p>
</div>`;
}

function renderProofOverview(proof) {
  const row = proof || {};
  const recent = (row.recent || []).map((item) => `<div class="row"><span><a href="/guild/admin/claim?id=${esc(item.id)}">${esc(item.title)}</a> <span class="meta">${esc(item.handle)} · ${esc(item.verification || "Unchecked")}${item.score == null ? "" : " · score " + esc(item.score)} · ${esc(item.status)}</span></span></div>`).join("") || `<p class="meta">No proof receipts yet.</p>`;
  return `<div id="proof-research"><h3 class="d" style="margin-top:18px;font-size:1.8rem">Proof research</h3>
<p>Open ${esc(row.open ?? 0)}. Submitted ${esc(row.submitted ?? 0)}. Static pass ${esc(row.staticPass ?? 0)}. Kernel pending ${esc(row.kernelPending ?? 0)}. Kernel pass ${esc(row.kernelPass ?? 0)}. Counterexample checked ${esc(row.counterexample ?? 0)}.</p>
<p class="meta">Static pass is the locked statement, the hashes, and a sorry/axiom scan. It is not a Lean kernel check. Counterexample targets are decided in this desk. Kernel pass is an admin record of an external checker, or a hash match on a public record the Guild did not submit. ${esc(row.writeupPending ?? 0)} proof write-ups have no separate model grade yet. Nothing on this page is sent to Palomar.</p>
${recent}</div>`;
}

function renderProofReview(claim) {
  const proof = claim?.proof;
  if (!proof) return "";
  const label = verificationLabel(proof);
  const checks = (proof.checks || []).join(", ");
  const writeup = Number.isFinite(proof.writeupGrade?.score) ? proof.writeupGrade : null;
  const palomar = proof.palomar;
  const publish = proof.publish;
  return `<section class="card" id="verification"><h2 class="d">Verification</h2>
<p>${esc(label || "Unchecked")}. Theorem ${esc(proof.theorem || "")}. Polarity ${esc(proof.polarity || "")}.</p>
<p class="meta">Toolchain ${esc(proof.toolchain || "")}. Mathlib ${esc(proof.mathlib || "")}. Kernel ${esc(proof.kernel || "")}.</p>
<p class="meta">Challenge hash ${esc(proof.challengeSha256 || "")}.</p>
${proof.solutionSha256 ? `<p class="meta">Solution hash ${esc(proof.solutionSha256)}.</p>` : ""}
${proof.witness != null ? `<p class="meta">Counterexample n = ${esc(proof.witness)}.</p>` : ""}
${checks ? `<p class="meta">Checks: ${esc(checks)}.</p>` : ""}
${(proof.flags || []).length ? `<p class="meta">Flags: ${esc(proof.flags.join(", "))}.</p>` : ""}
${proof.kernelChecker ? `<p class="meta">Recorded checker: ${esc(proof.kernelChecker)}${proof.kernelNote ? ". " + esc(String(proof.kernelNote).replace(/[. ]+$/, "")) : ""}.</p>` : ""}
${writeup ? `<p>Write-up grade ${esc(writeup.score)} of 100. ${writeup.source === "model" ? "Model grade of the note only." : "Heuristic grade of the note only."} ${esc(writeup.rationale || "")}</p>` : `<p class="meta">The short write-up has no separate model grade yet. That grade does not replace the machine check.</p>`}
${palomar ? `<p class="meta">Palomar lookup ${esc(palomar.id || "")}: ${palomar.found ? "found" : "not found"}${palomar.title ? ", " + esc(palomar.title) : ""}. Hash match: ${palomar.hashMatch ? "yes" : "no"}. This was a read.</p>` : ""}
${publish ? `<p class="meta">Public submission is off. Last click did not send anything.</p>` : `<p class="meta">Public submission is off. Approving a proof does not contact Palomar, Hexagon, or GitHub.</p>`}
</section>`;
}

function renderSupervisedRework(claim, here) {
  const approved = claim.supervisedReworkApproved === true;
  if (!approved && claim.canSuperviseRework !== true) return "";
  const underway = claim.servedAt || Number(claim.progressAt) > 0;
  return `<h3>${approved ? "Supervised rework authorized" : "Worker quality pause"}</h3>
<p role="status">${approved
    ? (underway ? "The worker picked up this rework. The attempt is underway." : "Queued for the worker’s next check-in.")
    : "Recent draft failures put this rework on hold."}</p>
<p class="meta">Approval lets the worker run only this private attempt during the pause. Nothing goes to the sponsor. Other jobs, work limits and payments stay unchanged.</p>
${approved ? "" : `<form method="post" action="/guild/admin/rework">
<input type="hidden" name="action" value="supervise">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="worker_id" value="${esc(claim.workerId)}">
<input type="hidden" name="attempt_id" value="${esc(claim.attemptId)}">
<input type="hidden" name="submission_revision" value="${esc(claim.submissionRevision)}">
<input type="hidden" name="next" value="${esc(here)}">
<button class="btn" type="submit">Allow this rework once</button>
</form>`}`;
}

export function renderClaimReview({ state, claim, jobs = [], notice = "" }) {
  const queue = reviewOrder(state.claims || [], state.closedJobs);
  const index = queue.findIndex((row) => row.id === claim.id);
  const prev = index > 0 ? queue[index - 1] : null;
  const next = index >= 0 && index < queue.length - 1 ? queue[index + 1] : (index < 0 ? queue[0] : null);
  const here = "/guild/admin/claim?id=" + encodeURIComponent(claim.id);
  const after = next ? "/guild/admin/claim?id=" + encodeURIComponent(next.id) : "/guild/admin/claims";
  if (isMarketDraft(claim)) {
    const message = claimNotice(notice, claim);
    return shell({
      title: "Review market draft", heading: "Market draft", current: "admin", admin: "claims",
      main: `${message ? `<p class="notice" role="status">${esc(message)}</p>` : ""}
<p class="navrow"><a href="/guild/admin/workers#market-queue">Market queue</a><a href="/guild/admin/claims">All claims</a>
${prev ? `<a href="/guild/admin/claim?id=${esc(encodeURIComponent(prev.id))}">Previous</a>` : ""}${next ? `<a href="${esc(after)}">Next</a>` : ""}</p>
${marketDraftCard(claim, after)}`,
    });
  }
  const member = (state.members || []).find((row) => row.id === claim.memberId) || {};
  const mine = (state.claims || []).filter((row) => row.memberId === claim.memberId && !isRoutineSatReceipt(row));
  const accepted = mine.filter((row) => row.status === "accepted").length;
  const rejected = mine.filter((row) => row.status === "rejected").length;
  const scores = mine.map((row) => row.grade?.score).filter((score) => Number.isFinite(score));
  const average = scores.length ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length) : null;
  const listing = jobFor(claim, jobs);
  const savedBrief = typeof claim.reviewBrief === "string" && claim.reviewBrief.trim();
  const brief = savedBrief ? claim.reviewBrief : listing?.workBrief || "";
  const program = listing?.programUrl || "";
  const source = listing?.sourceUrl || "";
  const repo = listing?.repo || "";
  const { currency, optional: optionalPay } = approvalDefaults(claim);
  const reward = [claim.amount || listing?.amount || "", currency || listing?.currency || ""].filter(Boolean).join(" ");
  const payLine = claim.payLine || listing?.payLine || "";
  const bps = state.settings?.memberBps ?? 8000;
  const gross = String(claim.amount || "").trim();
  const parts = gross ? splitAmount(gross, bps) : null;
  const ledgerRow = (state.ledger || []).find((row) => row.claimId === claim.id);
  const writeup = String(claim.workResult || "");
  const gate = writeup ? submissionQuality(writeup, { planRequested: planRequested(claim) }) : null;
  const versions = Array.isArray(claim.versions) ? claim.versions : [];
  const history = Array.isArray(claim.gradeHistory) ? claim.gradeHistory.filter(row => Number.isFinite(row?.score)) : [];
  const evidence = httpsLinks([
    writeup,
    claim.deliverableUrl,
    claim.url,
    program,
    source,
    repo,
    ...versions.map((row) => row?.result || ""),
  ].join("\n"));
  const timeline = [
    claim.claimedAt ? { at: claim.claimedAt, label: "Claimed" + (claim.workerId ? " by worker " + claim.workerId : "") } : null,
    claim.submittedAt ? { at: claim.submittedAt, label: "Submitted" } : null,
    claim.reviewedAt ? { at: claim.reviewedAt, label: "Reviewed. Status " + claim.status } : null,
    ...history.map((row) => ({ at: row.at, label: "Earlier grade " + row.score + " " + (row.source || "") })),
    ...(Array.isArray(claim.events) ? claim.events.map((row) => ({ at: row.at, label: row.label })) : []),
  ].filter((row) => row && row.at);
  timeline.sort((a, b) => Number(a.at) - Number(b.at));
  const grade = claim.grade;
  const version = versions.length || 0;
  const message = claimNotice(notice, claim);
  return shell({
    title: "Review " + (claim.title || "claim"),
    heading: claim.title || "Claim",
    lede: (claim.handle || "Member") + " · " + (claim.status || "unknown") + ". Nothing on this page moves money.",
    current: "admin",
    admin: "claims",
    main: `${message ? `<p class="notice" role="status">${esc(message)}</p>` : ""}<p class="navrow"><a href="/guild/admin">Back to overview</a>${prev ? `<a href="/guild/admin/claim?id=${esc(prev.id)}">Previous</a>` : ""}${next ? `<a href="/guild/admin/claim?id=${esc(next.id)}">Next</a>` : ""}<span class="meta">${index >= 0 ? esc(index + 1) + " of " + esc(queue.length) + " in the review queue" : "Not in the review queue"}</span></p>
<section class="card" id="job"><h2 class="d">Job</h2>
<p>${esc(claim.title || claim.jobId || "Claim")}</p>
<p class="meta">${esc(payLine || reward || "No reward recorded")}</p>
${program ? `<p><a href="${esc(program)}">Program page</a></p>` : ""}
${source ? `<p><a href="${esc(source)}">Source</a></p>` : ""}
${repo ? `<p><a href="${esc(repo)}">Repository</a></p>` : ""}
${claim.url ? `<p><a href="${esc(claim.url)}">Listing</a></p>` : ""}
${brief ? `<h3>${savedBrief ? "Saved assignment brief" : "Current listing brief"}</h3><div class="prose">${renderMarkdown(brief)}</div>` : `<p class="meta">No work brief is stored on this claim. The assignment may predate briefs.</p>`}
</section>
<section class="card" id="writeup"><h2 class="d">Write-up</h2>
${writeup ? `<div class="prose">${renderMarkdown(writeup)}</div>` : `<p class="meta">No write-up is stored yet.</p>`}
${claim.deliverableUrl ? `<p><a href="${esc(claim.deliverableUrl)}">Deliverable link</a></p>` : ""}
${versions.length ? `<h3>Earlier drafts</h3>${versions.map((row, i) => `<h3>Version ${i + 1}</h3>${row.feedback ? `<p class="meta">Asked for: ${esc(row.feedback)}</p>` : ""}${row.source ? `<p class="meta">From ${esc(row.source)}</p>` : ""}<div class="prose">${renderMarkdown(row.result || "")}</div>`).join("")}` : `<p class="meta">No earlier draft is stored.</p>`}
${evidence.length ? `<h3>Links in the record</h3><ul>${evidence.map((url) => `<li><a href="${esc(url)}">${esc(url)}</a></li>`).join("")}</ul>` : ""}
</section>
${renderProofReview(claim)}
<section class="card" id="grade"><h2 class="d">${claim.prizeProject ? "Owner review" : "Grade"}</h2>
${claim.prizeProject ? "" : grade && Number.isFinite(grade.score) ? `<p>Score ${esc(grade.score)} of 100. ${grade.source === "model" ? "Model grade." : grade.source === "verified" ? "Machine check. This score is not a model grade." : "Heuristic grade."}</p><p>${esc(grade.rationale || "No rationale is stored.")}</p>${grade.source === "model" && grade.model ? `<p class="meta">Model: ${esc(grade.model)}</p>` : `<p class="meta">${grade.source === "model" ? "The grader model was not stored for this score. New grades keep the model name." : "No model produced this score."}</p>`}${(grade.flags || []).length ? `<p class="meta">Flags: ${esc(grade.flags.join(", "))}</p>` : ""}` : `<p class="meta">No grade is stored yet.</p>`}
${claim.nexus ? scoreLine(reviewScores(claim)) : ""}${scoreDetail(claim, reviewScores(claim), true)}
${history.length ? `<h3>Regrades</h3>${history.map((row, i) => {
  const nextGrade = history[i + 1] || grade || {};
  return `<p class="meta">${esc(row.score)} ${esc(row.source || "")} to ${esc(nextGrade.score ?? "")} ${esc(nextGrade.source || "")}${row.at ? ". " + esc(formatDue(row.at)) : ""}${row.rationale ? ". " + esc(row.rationale) : ""}</p>`;
}).join("")}` : ""}
<p class="meta">${gate ? (gate.ok ? "Current quality gate: pass." : "Current quality gate: " + gate.reason) : "No write-up to check."} The gate is evaluated now. A stored pass or fail from the original submission is not kept.</p>
</section>
<section class="card" id="timeline"><h2 class="d">Timeline</h2>
${renderReviewStatus(claim)}
${timeline.length ? timeline.map((row) => `<div class="row"><span>${esc(row.label)}</span><span class="meta">${esc(formatDue(row.at))}</span></div>`).join("") : `<p class="meta">No timestamps are stored.</p>`}
${(claim.autoReviewHistory || []).map(review => `<p class="meta">${review.supersededBy ? "Superseded review" : "Earlier submission"} · ${review.dryRun ? "Dry run" : "Automatic"} ${esc(review.action)}${review.undone ? " (undone)" : ""} · ${esc(formatDue(review.at))}</p>`).join("")}
${claim.autoReview ? `<div class="row"><span>${claim.autoReview.dryRun ? "Dry run" : "Automatic"} ${esc(claim.autoReview.action)}${claim.autoReview.undone ? " undone" : ""}</span><span class="meta">${esc(formatDue(claim.autoReview.at))}</span></div><p class="meta">${esc((claim.autoReview.reasons || []).join(". "))}</p>` : ""}
${claim.note ? `<p>Note: ${esc(claim.note)}</p>` : ""}
${claim.failReason ? `<p>Failure reason: ${esc(claim.failReason)}</p>` : ""}
${claim.revisionRequest ? `<p>Revision requested${claim.revisionExpired ? " and it expired" : claim.revisionRequest.failure ? " and it failed" : ""}: ${esc(claim.revisionRequest.feedback || "")}</p>` : ""}
<p class="meta">The desk stores these timestamps and notes. It does not keep a separate log of every status change.</p>
</section>
<section class="card" id="member"><h2 class="d">Member</h2>
<p>${esc(member.handle || claim.handle || "Member")}</p>
<p class="meta">${esc(accepted)} accepted. ${esc(rejected)} rejected. ${average == null ? "No average score yet." : "Average score " + average + "."}</p>
</section>
<section class="card" id="pay"><h2 class="d">Ledger</h2>
${isMaintenance(claim) ? "<p>Internal plans are unpaid and have no ledger entry.</p>" : claim.prizeProject ? "<p>Volunteer plans are unpaid and have no ledger entry.</p>" : ledgerRow ? `<p>Recorded ${esc(ledgerRow.memberAmount)} ${esc(ledgerRow.currency)} for the member, ${esc(payoutLabel(ledgerRow))}. Guild share ${esc(ledgerRow.guildAmount)} ${esc(ledgerRow.currency)}.</p>` : parts ? `<p>If accepted at ${esc(gross)} ${esc(claim.currency || "")}, the member share would be ${esc(parts.memberAmount)} and the guild share ${esc(parts.guildAmount)}, at ${esc(Math.round(bps / 100))} percent for the member.</p>` : `<p>No amount is on this claim, so accepting it would not add a ledger row unless you enter one below.</p>`}
<p class="meta">Read only until you use an action below. Nothing is paid from this page.</p>
</section>
<section class="card" id="actions"><h2 class="d">Actions</h2>
${renderSupervisedRework(claim, here)}
${claim.autoReview && !claim.autoReview.undone ? `<form method="post" action="/guild/admin/auto-review/undo">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<button class="btn" type="submit">Undo automatic decision</button>
</form>` : ""}
${claim.prizeProject || isMaintenance(claim) ? unpaidPlanActions(claim, after) : claim.status === "submitted" ? `<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="version" value="${version}">
<input type="hidden" name="decision" value="accept">
<input type="hidden" name="next" value="${esc(after)}">
<label>Amount<input name="gross" inputmode="decimal" value="${esc(claim.amount)}"${optionalPay ? "" : " required"}${claim.commissioned ? " readonly" : ""}></label>
<label>Currency<input name="currency" value="${esc(currency)}" maxlength="12"${optionalPay ? "" : " required"}${claim.commissioned ? " readonly" : ""}></label>
<label>Note to the record<input name="note" maxlength="280"></label>
<button class="btn hot" type="submit">Accept</button>
</form>
<form method="post" action="/guild/admin/review">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="version" value="${version}">
<input type="hidden" name="decision" value="reject">
<input type="hidden" name="next" value="${esc(after)}">
<label>Note to the worker<input name="note" maxlength="280" placeholder="What to change"></label>
<button class="btn ghost" type="submit">Reject</button>
</form>
<form method="post" action="/guild/admin/rework">
<input type="hidden" name="submission_revision" value="${claim.submissionRevision || 0}">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<label>Note for the member<input name="note" maxlength="280" placeholder="What to add before resubmitting"></label>
<button class="btn" type="submit">Return for rework</button>
</form>
<form method="post" action="/guild/admin/regrade">
<input type="hidden" name="claimId" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<button class="btn" type="submit">Regrade</button>
</form>
${claim.proof ? `<form method="post" action="/guild/admin/proof-kernel">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<label>External checker<input name="checker" maxlength="80" required placeholder="lake build"></label>
<label>Verdict<select name="verdict"><option value="pass">Pass</option><option value="fail">Fail</option></select></label>
<label>Note<input name="note" maxlength="280" placeholder="What you ran, on which machine"></label>
<button class="btn" type="submit">Record kernel result</button>
</form>
<p class="meta">Recording a kernel result stores your note. It does not run Lean here and it does not contact a registry.</p>
<form method="post" action="/guild/admin/proof-lookup">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<label>Palomar id<input name="palomar_id" maxlength="40" placeholder="PALOMAR-YYYY-MM-DD-NNNNNN" spellcheck="false"></label>
<button class="btn" type="submit">Look up public record</button>
</form>
<p class="meta">Lookup is a read of the public registry. It submits nothing. A kernel pass is recorded only when the response contains this challenge hash.</p>
<form method="post" action="/guild/admin/proof-publish">
<input type="hidden" name="claim_id" value="${esc(claim.id)}">
<input type="hidden" name="next" value="${esc(here)}">
<button class="btn ghost" type="submit">Public submission (off)</button>
</form>
<p class="meta">This button does not send the proof anywhere. Public submission stays off until a later change adds a publisher Vaughn approves.</p>` : ""}` : `<p class="meta">Accept, reject, and regrade apply to a submitted claim. This one is ${esc(claim.status || "not submitted")}.</p>`}
${claim.prizeProject || isMaintenance(claim) ? "" : `<form method="post" action="/guild/admin/reopen">
<input type="hidden" name="job_id" value="${esc(claim.sourceJobId || String(claim.jobId || "").replace(/^draft-/, ""))}">
<input type="hidden" name="next" value="${esc(here)}">
<button class="btn" type="submit">Reopen board job</button>
</form>`}
${member.id && member.status !== "removed" ? `<form method="post" action="/guild/admin/remove">
<input type="hidden" name="member_id" value="${esc(member.id)}">
<input type="hidden" name="next" value="/guild/admin/members">
<label><input type="checkbox" name="confirm" value="yes" required> Confirm removal</label>
<button class="btn ghost" type="submit">Remove member</button>
</form>` : ""}
</section>`,
  });
}

export function renderLogin(error) {
  return shell({
    title: "Clanksmith guild review",
    heading: "Guild review",
    lede: "Paste the review token. It is the same bearer used for job review.",
    // Signed out, so no admin navigation.
    current: "signin",
    main: `<form class="card" method="post" action="/guild/admin/login">
${error ? `<p class="notice">${esc(error)}</p>` : ""}
<label>Review token<input name="token" type="password" autocomplete="current-password" required></label>
<button class="btn" type="submit">Open review</button>
</form>`,
  });
}

export function renderHoldPage({ title, message, action, token, button }) {
  const form = action && token && button
    ? `<form method="post" action="/guild/hold"><input type="hidden" name="action" value="${esc(action)}"><input type="hidden" name="token" value="${esc(token)}"><button class="btn hot" type="submit">${esc(button)}</button></form>`
    : "";
  return shell({
    title,
    heading: title,
    lede: "Nothing on this page moves money or sends work outside the Guild.",
    current: "guild",
    main: `<div class="ticket" id="hold-link"><p>${esc(message)}</p>${form}</div>`,
  });
}

export function renderMessage({ title, message, link, linkLabel }) {
  return shell({
    title,
    heading: title,
    current: "guild",
    main: `<div class="ticket"><p>${esc(message)}</p>${link ? `<p><a class="btn" href="${esc(link)}">${esc(linkLabel || "Continue")}</a></p>` : `<p><a class="btn" href="/guild">Back to the guild</a></p>`}</div>`,
  });
}

export function renderSigninConfirmation(desktop = false) {
  return shell({
    title: "Sign in to the Guild",
    heading: "Sign in to the Guild",
    current: "guild",
    main: desktop ? '<form class="card" method="post"><h2>Continue setup on your computer</h2><p>On your phone? Leave this page and open the same email on your computer. Only confirm there. This link works once.</p><button class="btn hot" type="submit">Confirm and continue setup</button><p><a href="/guild">Request a new link</a></p></form>' :
      '<form class="card" method="post"><p>Confirm to use this one-time link.</p><button class="btn hot" type="submit">Confirm sign-in</button><p><a href="/guild">Request a new link</a></p></form>',
  });
}

export function renderCheckEmail({ devLink }) {
  return shell({
    title: "Check your email",
    heading: "Check your email.",
    current: "guild",
    main: `<div class="ticket" id="guild-check"><p>We sent a sign-in link. It expires in 30 minutes and works once. Joining does not promise work, earnings, or income.</p>${devLink ? `<p><a href="${esc(devLink)}">Open the sign-in link</a></p>` : ""}</div>`,
  });
}
