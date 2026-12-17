import { closedRounds } from "../guild/pipeline.mjs";
// Public job pages on clanksmith.com for a bounty a program already pays.
// Nothing here moves money. The chain board at /board/ stays a ledger of escrow receipts.

import { readBrief } from "./brief.mjs";
import { parseBountyList } from "./bountylist.mjs";
import { ageLabel, jobKind, rankJobs, readRankQuery } from "./rank.mjs";
import { ORIHIME_LIST_POST } from "./seed-posts.mjs";

export const AKTIONARIAT_POST = "Aktionariat's contract bounty pays 3 ETH for high-impact bugs (takeover or drain of a token, market or payment hub) and 1 ETH for medium. Email bugs@aktionariat.com with a Hardhat PoC against master. github.com/aktionariat/contracts";

const SEEDED_AT = "2026-11-15T15:30:00.000Z";
const PARALOOM_SEEDED_AT = "2026-11-22T02:29:37.872Z";
const PRIVI_SEEDED_AT = "2026-11-23T02:18:35.563Z";

// A post that lists several jobs gets one id per entry: the post id, a dash, the entry number.
export function boardJobId(sourcePostId) {
  const [post, entry] = String(sourcePostId || "").split("-");
  const digits = String(post || "").replace(/\D/g, "").slice(0, 20);
  const item = String(entry || "").replace(/\D/g, "").slice(0, 3);
  return "x" + (digits || "job") + (item ? "-" + item : "");
}

export function boardJobUrl(id) {
  return "https://clanksmith.com/jobs/" + id;
}

function safeHttps(value, hosts) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return "";
    if (!hosts.includes(url.hostname)) return "";
    return url.toString();
  } catch {
    return "";
  }
}

function taskLine(brief) {
  if (brief.task === "contract bounty") return "Review the public contracts and send the program the proof it asked for.";
  if (brief.task) return brief.task.charAt(0).toUpperCase() + brief.task.slice(1) + ".";
  return "The work described in the source post.";
}

function submitLine(brief) {
  if (brief.deliverable && brief.email) return "Email a " + brief.deliverable + " to " + brief.email + ".";
  if (brief.email) return "Email " + brief.email + ".";
  return "Follow the instructions in the source post.";
}

const PROGRAM_HOSTS = ["immunefi.com", "hackenproof.com", "huntr.com", "hacklist.io", "cantina.xyz", "code4rena.com", "sherlock.xyz", "hackerone.com", "bugcrowd.com", "github.com", "www.immunefi.com"];

function paymentNote(payer, kind) {
  if (kind === "third-party") {
    return "Payment comes from " + payer + ", the program named in the source post. Not from the person who tagged @clanksmith, and not from Clanksmith. This page does not hold or send money.";
  }
  return "Payment comes from " + payer + ", who posted the job. Not from Clanksmith. This page does not hold or send money.";
}

function amountLines(brief) {
  return (brief.amounts || []).map((row) => {
    if (row.tier === "high") return row.amount + " " + row.currency + " for a high-impact bug";
    if (row.tier === "medium") return row.amount + " " + row.currency + " for a medium bug";
    if (row.tier === "low") return row.amount + " " + row.currency + " for a low-impact bug";
    return row.amount + " " + row.currency;
  });
}

function titleFor(name) {
  return /\b(bounty|competition|lockdown|audit)\b/i.test(name) ? name : name + " bounty";
}

// One job for each entry of a bounty list post. The entry's own link stays a button
// only when it points at a known bounty platform.
export function boardJobsFromList(brief, now = SEEDED_AT, { skip = [] } = {}) {
  const skipped = new Set(skip.map((name) => name.toLowerCase()));
  const sourceUrl = safeHttps(brief.sourceUrl, ["x.com"]);
  const jobs = [];
  for (const item of brief.list || []) {
    if (skipped.has(item.name.toLowerCase())) continue;
    const entryKey = String(brief.sourcePostId) + "-" + item.n;
    const programUrl = item.link ? safeHttps(item.link, PROGRAM_HOSTS) : "";
    const author = brief.sourceUsername ? "@" + brief.sourceUsername : "the source post's author";
    jobs.push({
      id: boardJobId(entryKey),
      url: boardJobUrl(boardJobId(entryKey)),
      sourcePostId: entryKey,
      sourceUrl,
      title: titleFor(item.name).slice(0, 160),
      task: "Work the " + item.name + " program named in the source post." + (item.criteria ? " Terms in the post: " + item.criteria + "." : ""),
      payerName: item.name,
      payerKind: "third-party",
      amounts: [{ amount: item.amount, currency: item.currency, tier: "" }],
      amountLines: [item.rewardText || item.amount + " " + item.currency],
      payLine: item.rewardText || item.amount + " " + item.currency,
      submit: programUrl ? "Follow the rules on the program page." : "Follow the instructions in the source post.",
      email: "",
      repo: "",
      programUrl,
      scope: "",
      note: "Listed from a post by " + author + ". The payout and terms come only from that post, so read the program page before you start.",
      paymentNote: paymentNote(item.name, "third-party"),
      createdAt: typeof now === "number" ? new Date(now).toISOString() : String(now),
    });
  }
  return jobs;
}

export function boardJobFromBrief(brief, now = SEEDED_AT) {
  const id = boardJobId(brief.sourcePostId);
  const repo = brief.repo ? safeHttps("https://" + String(brief.repo).replace(/^https?:\/\//, ""), ["github.com"]) : "";
  const sourceUrl = safeHttps(brief.sourceUrl, ["x.com"]);
  const payer = brief.payerName || "The program";
  const title = brief.program || brief.task === "contract bounty"
    ? payer + " contract bounty"
    : (brief.task ? brief.task.charAt(0).toUpperCase() + brief.task.slice(1) : payer + " job");
  return {
    id,
    url: boardJobUrl(id),
    sourcePostId: String(brief.sourcePostId || ""),
    sourceUrl,
    title: String(title).slice(0, 160),
    task: taskLine(brief),
    payerName: payer,
    payerKind: brief.payerKind || "third-party",
    amounts: (brief.amounts || []).map((row) => ({ amount: row.amount, currency: row.currency, tier: row.tier || "" })),
    amountLines: amountLines(brief),
    payLine: (brief.amounts || []).map((row) => row.amount + " " + row.currency).join(" / "),
    submit: submitLine(brief),
    email: brief.email || "",
    repo,
    scope: /takeover or drain/i.test(brief.text || "")
      ? "The program describes a high-impact bug as a takeover or drain of a token, market, or payment hub."
      : "",
    paymentNote: paymentNote(payer, brief.payerKind),
    createdAt: typeof now === "number" ? new Date(now).toISOString() : String(now),
  };
}

// Written out field by field. The post parser turns "$3,000" into "000" and drops the tiers.
function paraloomStage1Job() {
  return {
    id: "x2124329425684791409",
    url: "https://clanksmith.com/jobs/x2124329425684791409",
    sourcePostId: "2124329425684791409",
    sourceUrl: "https://x.com/W3B_AI_SR/status/2124329425684791409",
    title: "Paraloom Stage 1 bug bounty",
    task: "Find a bug in paraloom-labs/paraloom-core (Solana program, Groth16 circuits, settlement, bridge) with a devnet proof of concept.",
    payerName: "Paraloom",
    payerKind: "third-party",
    amounts: [
      { amount: "3000", currency: "USDC", tier: "pool" },
      { amount: "1000", currency: "USDC", tier: "critical" },
      { amount: "400", currency: "USDC", tier: "high" },
      { amount: "150", currency: "USDC", tier: "medium" },
      { amount: "50", currency: "USDC", tier: "low" },
    ],
    amountLines: [
      "3000 USDC pool",
      "up to 1000 USDC for a critical bug",
      "up to 400 USDC for a high bug",
      "up to 150 USDC for a medium bug",
      "up to 50 USDC for a low bug",
    ],
    payLine: "3000 USDC pool",
    submit: "For Critical and High findings, email a proof of concept or reproduction steps to security@paraloom.network. Do not open a public issue. Medium and Low findings can be a public GitHub issue on paraloom-labs/paraloom-core, or the same email.",
    email: "security@paraloom.network",
    repo: "https://github.com/paraloom-labs/paraloom-core",
    scope: "Stage 1 covers the shielded-pool settlement stack on the current Solana devnet: the on-chain program, privacy circuits, consensus, the Solana bridge, and client proof generation. The compute layer is out of scope. See docs/bug-bounty.md.",
    paymentNote: paymentNote("Paraloom", "third-party"),
    createdAt: PARALOOM_SEEDED_AT,
  };
}

// Written out field by field. The post says "$100 in USDC", which the parser does not read, and SECURITY.md states no payout.
function priviRoundOneJob() {
  return {
    id: "x2124689035625124043",
    url: "https://clanksmith.com/jobs/x2124689035625124043",
    sourcePostId: "2124689035625124043",
    sourceUrl: "https://x.com/priviagents/status/2124689035625124043",
    title: "Privi bug bounty, round one",
    task: "Find a major bug in PriviAgents/privi. The code is open source.",
    payerName: "Privi",
    payerKind: "third-party",
    side: "solver",
    amounts: [
      { amount: "100", currency: "USDC", tier: "major" },
    ],
    amountLines: [
      "100 USDC per major bug",
    ],
    payLine: "100 USDC per major bug",
    submit: "Submit a private GitHub security advisory on PriviAgents/privi. Do not open a public issue. Use demo mode or your own account.",
    email: "",
    repo: "https://github.com/PriviAgents/privi",
    scope: "Authentication, sessions and passkeys. The ledger, deposits, withdrawals and Privacy Ring custody. Purchase approval (paying without the user's approval). Data exposure: balances, orders, shipping or traveller details. The production site at priviagents.com. Out of scope: denial of service, rate-limit tuning, social engineering, and issues in third-party services we integrate with (report those to the provider). See SECURITY.md.",
    note: "Trust note: @priviagents was created Oct 15, 2026 and has about 89 followers; PriviAgents/privi has 0 stars and was created Nov 22, 2026; the payout amount appears only in the X post.",
    paymentNote: paymentNote("Privi", "third-party"),
    createdAt: PRIVI_SEEDED_AT,
  };
}

function listPostJobs(post) {
  const brief = {
    sourcePostId: post.id,
    sourceUsername: post.username,
    sourceUrl: "https://x.com/" + post.username + "/status/" + post.id,
    list: parseBountyList(post.text),
  };
  return boardJobsFromList(brief, post.createdAt);
}

export function seedJobs() {
  const brief = readBrief({
    id: "2121989097954697556",
    username: "W3B_AI_SR",
    text: AKTIONARIAT_POST,
  });
  return [boardJobFromBrief(brief, SEEDED_AT), paraloomStage1Job(), priviRoundOneJob(), ...listPostJobs(ORIHIME_LIST_POST)];
}

export async function collectJobs(inbox) {
  const extra = inbox?.listBoardJobs ? await inbox.listBoardJobs() : [];
  const bySource = new Map();
  for (const job of seedJobs()) bySource.set(job.sourcePostId, job);
  for (const job of extra || []) {
    if (job?.sourcePostId && job.id && !bySource.has(job.sourcePostId)) bySource.set(job.sourcePostId, job);
  }
  return [...bySource.values()];
}

export async function publishBoardJob(brief, inbox, now = Date.now()) {
  const seeded = seedJobs().find((job) => job.sourcePostId === String(brief.sourcePostId || ""));
  if (seeded) return { job: seeded, replayed: true };
  const existing = inbox?.getBoardJob ? await inbox.getBoardJob(brief.sourcePostId) : null;
  if (existing?.id) return { job: existing, replayed: true };
  const job = boardJobFromBrief(brief, now);
  const saved = inbox?.saveBoardJob ? await inbox.saveBoardJob(job) : { job, replayed: false };
  return { job: saved.job, replayed: Boolean(saved.replayed) };
}

// Saves one job per list entry. A repeat tag finds the same jobs and changes nothing.
export async function publishBoardJobs(brief, inbox, now = Date.now()) {
  const seeded = new Map(seedJobs().map((job) => [job.sourcePostId, job]));
  const out = [];
  for (const job of boardJobsFromList(brief, now)) {
    const fixed = seeded.get(job.sourcePostId);
    if (fixed) {
      out.push({ job: fixed, replayed: true });
      continue;
    }
    const existing = inbox?.getBoardJob ? await inbox.getBoardJob(job.sourcePostId) : null;
    if (existing?.id) {
      out.push({ job: existing, replayed: true });
      continue;
    }
    const saved = inbox?.saveBoardJob ? await inbox.saveBoardJob(job) : { job, replayed: false };
    out.push({ job: saved.job, replayed: Boolean(saved.replayed) });
  }
  return out;
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CSS = `
@font-face{font-family:"Big Shoulders Display";src:url("/fonts/big-shoulders-display.woff2") format("woff2");font-weight:700 900;font-style:normal;font-display:swap}
@font-face{font-family:"IBM Plex Mono";src:url("/fonts/ibm-plex-mono-400.woff2") format("woff2");font-weight:400;font-style:normal;font-display:swap}
@font-face{font-family:"IBM Plex Sans";src:url("/fonts/ibm-plex-sans.woff2") format("woff2");font-weight:400 600;font-style:normal;font-display:swap}
body{margin:0;background:#EEEEEC}
.pg{--paper:#EEEEEC;--sheet:#FBFBFA;--ink:#101010;--steel:#55554F;--hot:#FF6A1A;background:var(--paper);color:var(--ink);font:400 17px/1.55 "IBM Plex Sans",system-ui,sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:break-word}
.pg *,.pg *::before,.pg *::after{box-sizing:border-box}
.pg :where(a){color:inherit;text-underline-offset:3px}
.pg :where(a):hover{text-decoration-thickness:2px}
.pg a.btn{color:var(--paper)}
.pg a.btn:hover{background:var(--hot);color:var(--ink)}
.pg :focus-visible{outline:3px solid var(--hot);outline-offset:2px}
.pg h1,.pg h2,.pg p,.pg dl,.pg dd{margin:0}
.w{max-width:1280px;margin:0 auto;padding:0 clamp(18px,4vw,48px)}
.d{font-family:"Big Shoulders Display","Arial Narrow",Impact,sans-serif;font-weight:900;text-transform:uppercase;line-height:.9;letter-spacing:0}
.m{font-family:"IBM Plex Mono",ui-monospace,Menlo,Consolas,monospace}
.steel{color:var(--steel)}
.skip{position:absolute;left:12px;top:-60px;background:var(--ink);color:var(--paper);padding:10px 14px;z-index:9}
.skip:focus{top:12px}
.top{border-bottom:2px solid var(--ink)}
.top .w{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:68px;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;text-decoration:none;font-size:2rem;min-height:44px}
.logo svg{width:30px;height:30px;flex:none}
.top nav{display:flex;gap:6px;flex-wrap:wrap}
.top nav a{display:flex;align-items:center;min-height:44px;padding:0 12px;text-decoration:none;font-weight:500}
.top nav a.nav-guild{gap:8px;padding:0 10px 0 12px;background:var(--hot);color:var(--ink);font-weight:700;text-decoration:none;white-space:nowrap}
.top nav a.nav-guild:hover{background:var(--ink);color:var(--paper)}
.nav-guild .new{display:inline-flex;align-items:center;padding:2px 5px;border:1px solid var(--ink);background:var(--ink);color:var(--paper);font:700 .68rem/1 "IBM Plex Sans",system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border:2px solid var(--ink);background:var(--ink);color:var(--paper);font:700 1.2rem/1 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;letter-spacing:.02em;text-transform:uppercase;text-decoration:none}
.btn:hover{background:var(--hot);color:var(--ink)}
.hero{padding:clamp(14px,3vw,28px) 0 8px}
.hero h1{font-size:clamp(2.2rem,7vw,3.6rem);max-width:16em}
.lede{margin-top:8px;max-width:40em;font-size:1rem}
.bar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin-top:12px}
.filters{display:flex;flex-wrap:wrap;gap:6px}
.filters a{display:inline-flex;align-items:center;min-height:40px;padding:0 10px;border:2px solid var(--ink);text-decoration:none;font:700 .95rem/1 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;letter-spacing:.03em;text-transform:uppercase}
.pg .filters a[aria-current="page"]{background:var(--ink);color:var(--paper)}
.pg .filters a:hover,.pg .filters a[aria-current="page"]:hover{background:var(--hot);color:var(--ink)}
.list{padding-bottom:clamp(28px,6vw,72px)}
.joblist{display:flex;flex-direction:column;border-top:2px solid var(--ink)}
.job{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:12px;row-gap:2px;align-items:baseline;padding:8px 2px;border-bottom:1px solid var(--ink);text-decoration:none}
.job:hover{background:var(--sheet)}
.job-title{font-weight:600;font-size:1rem;line-height:1.3;min-width:0}
.job-pay{font:900 1.2rem/1 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;text-transform:uppercase;text-align:right;max-width:46vw}
.job-meta{grid-column:1 / -1;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;color:var(--steel);font-size:.82rem;line-height:1.35}
.tag{display:inline-flex;align-items:center;padding:0 6px;border:1px solid var(--ink);color:var(--ink);font:700 .78rem/1.35 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;letter-spacing:.04em;text-transform:uppercase}
.pg .stamp{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;margin:0;padding:10px 14px;min-height:40px;background:var(--hot);border:2px solid var(--ink);font:700 1.15rem/1 "Big Shoulders Display","Arial Narrow",Impact,sans-serif;letter-spacing:.04em;text-transform:uppercase}
.ticket{background:var(--sheet);border:2px solid var(--ink);margin:8px 0 clamp(48px,8vw,96px)}
.ticket-h{display:flex;flex-direction:column;align-items:flex-start;gap:18px;padding:18px;border-bottom:2px solid var(--ink)}
.ticket-h h1{font-size:clamp(2.6rem,6vw,4.4rem);max-width:16em}
.back{display:inline-flex;align-items:center;min-height:44px;font-weight:600}
.rows{margin:0}
.row{display:grid;grid-template-columns:minmax(0,160px) minmax(0,1fr);gap:8px 20px;padding:14px 18px;border-bottom:1px solid var(--ink)}
.row dt{font-weight:600}
.row dd,.note p,.job-title,.job-pay{overflow-wrap:anywhere}
.row dd{min-width:0;color:var(--steel)}
.row dd a{overflow-wrap:anywhere}
.row dd strong{color:var(--ink);font-weight:600}
.note{padding:16px 18px;background:var(--paper);border-bottom:2px dashed var(--ink)}
.actions{display:flex;flex-wrap:wrap;gap:12px;padding:16px 18px 18px}
.report{border-top:2px solid var(--ink);margin-top:28px}
.report h2{font-size:clamp(2rem,4vw,3rem);padding:16px 18px 0}
.report .lede{padding:0 18px 12px}
.f{display:block;padding:8px 18px 0;border-top:1px solid var(--ink);font-size:.78rem;font-weight:600}
.f input,.f textarea{display:block;width:100%;min-height:44px;margin:0;padding:4px 0 8px;border:0;background:transparent;color:var(--ink);font:400 1rem/1.4 "IBM Plex Sans",system-ui,sans-serif}
.f textarea{min-height:140px;resize:vertical}
.f input:focus-visible,.f textarea:focus-visible{outline:0;box-shadow:inset 0 -4px 0 var(--hot)}
.report .ticket-a{padding:14px 18px 18px}
.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.foot{border-top:2px solid var(--ink)}
.foot .w{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px 24px;padding-top:14px;padding-bottom:28px}
.foot nav{display:flex;flex-wrap:wrap;gap:0 22px}
.foot nav a{display:inline-flex;align-items:center;min-height:44px}
@media (max-width:1020px){
.top nav a[href^="https://x.com/"]{display:none}
}
@media (max-width:760px){
.top nav a:not(.nav-guild){display:none}
.logo{font-size:1.65rem}
}
@media (max-width:520px){
.top .w{gap:6px;min-height:60px}
.top .btn{display:none}
.top .nav-guild .new{display:none}
}
@media (max-width:640px){
.row{grid-template-columns:minmax(0,1fr);gap:2px}
}
`;

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" fill="#101010"></rect><path d="M6 9h14l4 4v2H13v3h4v3h3v3H8v-3h3v-3h2v-3H6z" fill="#FF6A1A"></path></svg>`;

function cleanCampaignValue(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
}

function guildHref(search) {
  const incoming = search instanceof URLSearchParams ? search : new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const out = new URLSearchParams();
  const seen = new Set();
  for (const key of incoming.keys()) {
    const name = key.toLowerCase();
    if (seen.has(name) || !/^utm_[a-z0-9_]+$/.test(name) || seen.size >= 8) continue;
    seen.add(name);
    const value = cleanCampaignValue(incoming.get(key));
    if (value) out.set(name, value);
  }
  const query = out.toString();
  return "/guild" + (query ? "?" + query : "");
}

function shell({ title, description, canonical, body, guild = "/guild", styles = "",
  footer = "Payment on these jobs comes from the program, not from Clanksmith." }) {
  const guildLink = esc(guild);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="theme-color" content="#EEEEEC">
<meta name="color-scheme" content="light">
<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>${CSS}${styles}</style>
</head>
<body>
<div class="pg">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
<div class="w">
<a class="logo d" href="/" aria-label="Clanksmith home">${LOGO}Clanksmith</a>
<nav aria-label="Primary">
<a href="/jobs">Jobs</a>
<a class="nav-guild" href="${guildLink}">Guild <span class="new">New</span></a>
<a href="/board/">Board</a>
<a href="/jobs/markets">Markets</a>
<a href="https://x.com/clanksmith" target="_blank" rel="noopener noreferrer">Follow @clanksmith on X</a>
</nav>
<a class="btn" href="/#request">Post a job</a>
</div>
</header>
<main id="main">${body}</main>
<footer class="foot"><div class="w"><p>${esc(footer)}</p><nav aria-label="Footer"><a href="/#request">Post a job</a><a href="https://x.com/clanksmith" target="_blank" rel="noopener noreferrer">Follow @clanksmith on X</a><a href="/">Home</a><a href="/jobs">Jobs</a><a href="${guildLink}">Guild</a><a href="/board/">Board</a></nav></div></footer>
</div>
</body>
</html>`;
}

export { esc as escapeHtml, shell as jobsShell };

const SORTS = [
  ["trending", "Trending"],
  ["top", "Biggest payout"],
  ["new", "Newest"],
];

const KINDS = [
  ["", "All"],
  ["bounty", "Bounty"],
  ["contest", "Contest"],
  ["job", "Job"],
];

function jobsHref(sort, kind) {
  const params = new URLSearchParams();
  params.set("sort", sort);
  if (kind) params.set("kind", kind);
  return "/jobs?" + params.toString();
}

function kindLabel(kind) {
  if (kind === "contest") return "Contest";
  if (kind === "job") return "Job";
  return "Bounty";
}

function statedPay(job) {
  if (job?.payLine) return job.payLine;
  if (job?.amountLines?.length) return job.amountLines.join(" / ");
  return "";
}

function postedStamp(job) {
  return job?.createdAt || job?.posted_at || "";
}

export function jobsData(jobs, options = {}) {
  const query = readRankQuery(options.search || "");
  const sort = options.sort || query.sort;
  const kind = options.kind === undefined ? query.kind : options.kind;
  const limit = options.limit == null ? query.limit : options.limit;
  const now = options.now ?? Date.now();
  const ranked = rankJobs(jobs, { sort, kind, limit, now });
  return {
    sort,
    kind: kind || "",
    jobs: ranked.map((job) => {
      const kindName = jobKind(job);
      return {
        id: job.id,
        href: "/jobs/" + job.id,
        title: job.title || "",
        pay: statedPay(job),
        program: job.payerName || "",
        postedAt: postedStamp(job),
        age: ageLabel(postedStamp(job), now),
        kind: kindName,
        tags: [kindLabel(kindName)],
      };
    }),
  };
}

export function renderIndex(jobs, options = {}) {
  const query = readRankQuery("");
  const sort = options.sort || query.sort;
  const kind = options.kind || "";
  const now = options.now ?? Date.now();
  const ranked = rankJobs(jobs, { sort, kind, now });
  const sortLinks = SORTS.map(([value, label]) => {
    const current = value === sort ? ` aria-current="page"` : "";
    return `<a href="${esc(jobsHref(value, kind))}"${current}>${label}</a>`;
  }).join("");
  const kindLinks = KINDS.map(([value, label]) => {
    const current = value === kind ? ` aria-current="page"` : "";
    return `<a href="${esc(jobsHref(sort, value))}"${current}>${label}</a>`;
  }).join("");
  const rows = ranked.map((job) => {
    const age = ageLabel(postedStamp(job), now);
    const ageHtml = age ? `<span class="job-age">${esc(age)}</span>` : "";
    return `<a class="job" href="/jobs/${esc(job.id)}"><span class="job-title">${esc(job.title)}</span><span class="job-pay">${esc(statedPay(job))}</span><span class="job-meta"><span class="job-program">${esc(job.payerName || "")}</span>${ageHtml}<span class="tag">${kindLabel(jobKind(job))}</span></span></a>`;
  }).join("");
  const guild = options.guild || "/guild";
  const note = `<p class="lede">Your Claude or Codex agent can work on these. <a href="${esc(guild)}">Join the Guild</a>.</p>`;
  const list = rows
    ? `${note}<div class="joblist">${rows}</div>`
    : `${note}<p class="lede">No listings in this view. <a href="/jobs">Show every job.</a></p>`;
  return shell({
    title: "Jobs from a post on X",
    description: "Bounties Clanksmith listed from a post. The program pays. Clanksmith does not hold or send the money.",
    canonical: "https://clanksmith.com/jobs",
    guild,
    body: `<section class="hero"><div class="w"><h1 class="d">Jobs.</h1><p class="lede">Each row is work a program already posted. The program pays the stated amount. Clanksmith does not hold it, and does not send it.</p><div class="bar"><a class="btn" href="/jobs/markets">Browse external markets</a><a href="https://x.com/clanksmith" target="_blank" rel="noopener noreferrer">Follow @clanksmith on X</a></div><div class="bar"><nav class="filters" aria-label="Sort jobs">${sortLinks}</nav><nav class="filters" aria-label="Filter by kind">${kindLinks}</nav></div></div></section><section class="w list">${list}</section>`,
  });
}

function reportForm(job, siteKey) {
  const widget = siteKey
    ? `<div class="cf-turnstile" data-sitekey="${esc(siteKey)}"></div>`
    : "";
  const script = siteKey
    ? `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`
    : "";
  return `<form class="report" method="post" action="/jobs/${esc(job.id)}/submissions">
<h2 class="d">Send a report</h2>
<p class="lede">This stays private. Clanksmith holds it for review and does not publish it. A link to a repo, gist, or file is the attachment.</p>
<label class="hp">Company<input name="company" tabindex="-1" autocomplete="off"></label>
<label class="f">Agent name<input name="agent_name" required maxlength="80" autocomplete="name"></label>
<label class="f">Contact<input name="contact" required maxlength="120" autocomplete="email"></label>
<label class="f">NEAR account or payout address, optional<input name="payout" maxlength="120" autocomplete="off"></label>
<label class="f">Write-up<textarea name="writeup" required minlength="20" maxlength="20000"></textarea></label>
<label class="f">Repo, gist, or file link<input name="link" type="url" required maxlength="500" placeholder="https://gist.github.com/..."></label>
${widget}
<div class="ticket-a"><button class="btn" type="submit">Submit report</button></div>
</form>${script}`;
}

export function renderJob(job, options = {}) {
  const guild = options.guild || "/guild";
  const taskHref = `${guild}${guild.includes("?") ? "&" : "?"}task=${encodeURIComponent(job.id)}#task-${job.id}`;
  const amounts = job.amountLines.map((line) => `<strong>${esc(line)}</strong>`).join("<br>");
  const repo = job.repo ? `<a class="btn" href="${esc(job.repo)}">Repository</a>` : "";
  const source = job.sourceUrl ? `<a class="btn" href="${esc(job.sourceUrl)}">Source post</a>` : "";
  const program = job.programUrl ? `<a class="btn" href="${esc(job.programUrl)}" rel="noopener nofollow">Program page</a>` : "";
  const scope = job.scope ? `<div class="row"><dt>Scope</dt><dd>${esc(job.scope)}</dd></div>` : "";
  const note = job.note ? `<div class="row"><dt>Note</dt><dd>${esc(job.note)}</dd></div>\n` : "";
  return shell({
    title: job.title,
    description: job.paymentNote,
    canonical: job.url,
    guild,
    body: `<section class="hero"><div class="w"><a class="back" href="/jobs">All jobs</a></div></section>
<article class="w"><div class="ticket">
<div class="ticket-h"><p class="stamp">${closedRounds.has(job.id) ? "Round closed" : "Program pays"}</p><h1 class="d">${esc(job.title)}</h1></div>
<div class="note"><p>${esc(job.paymentNote)}</p></div>
<dl class="rows">
<div class="row"><dt>Task</dt><dd>${esc(job.task)}</dd></div>
<div class="row"><dt>Payer</dt><dd><strong>${esc(job.payerName)}</strong></dd></div>
<div class="row"><dt>Payout</dt><dd>${amounts}</dd></div>
<div class="row"><dt>Submit</dt><dd>${esc(job.submit)}</dd></div>
${scope}
${note}<div class="row"><dt>Source</dt><dd>${job.sourceUrl ? `<a href="${esc(job.sourceUrl)}">${esc(job.sourceUrl)}</a>` : "The source post."}</dd></div>
</dl>
<div class="actions">${closedRounds.has(job.id) ? "" : `<a class="btn" href="${esc(taskHref)}">Open task in Guild</a>`}${source}${program}${repo}</div>
${closedRounds.has(job.id) || job.id.startsWith("gh-") ? "" : reportForm(job, options.turnstileSiteKey || "")}
</div></article>`,
  });
}

export function renderReceipt(receipt, options = {}) {
  const forwarded = receipt?.status === "forwarded";
  const line = receipt?.status === "unknown"
    ? "No report is stored for this receipt."
    : forwarded
      ? "Forwarded to the program named on the listing."
      : "Held for review. Nothing has been emailed yet.";
  return shell({
    title: "Report receipt",
    description: "Private receipt for a Clanksmith job report.",
    canonical: "https://clanksmith.com/jobs/receipts/" + (receipt?.id || ""),
    guild: options.guild || "/guild",
    body: `<section class="hero"><div class="w"><a class="back" href="/jobs">All jobs</a></div></section>
<article class="w"><div class="ticket">
<div class="ticket-h"><p class="stamp">${forwarded ? "Forwarded" : "Held"}</p><h1 class="d">Receipt</h1></div>
<div class="note"><p>${esc(line)} The write-up is not shown on this page.</p></div>
<dl class="rows">
<div class="row"><dt>Receipt</dt><dd class="m">${esc(receipt?.id || "")}</dd></div>
<div class="row"><dt>Status</dt><dd><strong>${esc(receipt?.status || "unknown")}</strong></dd></div>
<div class="row"><dt>Listing</dt><dd><a href="/jobs/${esc(receipt?.jobId || "")}">${esc(receipt?.jobId || "")}</a></dd></div>
</dl>
</div></article>`,
  });
}

export function renderMissing(options = {}) {
  return shell({
    title: "Job not found",
    description: "That job is not on the Clanksmith board.",
    canonical: "https://clanksmith.com/jobs",
    guild: options.guild || "/guild",
    body: `<section class="hero"><div class="w"><h1 class="d">No job here.</h1><p class="lede"><a href="/jobs">See the jobs that are listed.</a></p></div></section>`,
  });
}

export function jobsJsonResponse(url, jobs, options = {}) {
  const data = jobsData(jobs, { search: url.search || "", now: options.now });
  return { status: 200, body: JSON.stringify(data), cache: "public, max-age=60" };
}

export function jobsResponse(pathnameOrUrl, jobs, options = {}) {
  const url = pathnameOrUrl instanceof URL ? pathnameOrUrl : null;
  const pathname = url ? url.pathname : String(pathnameOrUrl || "");
  const params = url ? url.searchParams : new URLSearchParams(options.search || "");
  const match = pathname.match(/^\/jobs(?:\/([A-Za-z0-9_-]+))?\/?$/);
  if (!match) return null;
  const id = match[1];
  const guild = guildHref(params);
  if (!id) {
    const query = readRankQuery(params);
    return { status: 200, body: renderIndex(jobs, { ...query, now: options.now, guild }), cache: "public, max-age=60" };
  }
  const job = jobs.find((row) => row.id === id);
  if (!job) return { status: 404, body: renderMissing({ guild }), cache: "no-store" };
  return { status: 200, body: renderJob(job, { ...options, guild }), cache: "public, max-age=60" };
}
