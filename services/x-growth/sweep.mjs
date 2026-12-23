// Hourly bounty sweep ported from the box sweep.py. Read-only against sources.
// Importing surviving leads is the caller's job.
import { fetchJson, fetchText, ghHeaders } from "./http.mjs";

const CUR_WORDS = "(USDC|USDT|USD|ETH|NEAR|SOL|DAI|BTC|EUR|GBP|CAD|CAKE|RTC|LINK|OP|ARB|MATIC|XDC|TON)";
const NOISE_TITLE = /^(?:dependency dashboard|bounty board|possible fix)$|attribution and claim discussion/i;
const MILLS = [
  [/misakanet/i, "MisakaNet answer-farm issues"],
  [/unsafelabs/i, "UnsafeLabs: symbolic payouts, asks for system prompt"],
  [/lateralus-lang/i, "lateralus-lang tutorial issues, unverified payer"],
  [/agent402/i, "agent402 example issues"],
  [/infermatrixlab|inferrsi/i, "automated RFC/issue mill"],
  [/sn-monetization-runtime/i, "automated radar posts"],
  [/rodrigompy\/bugb/i, "test repo"],
  [/securebananalabs/i, "SecureBananaLabs promo-task bounties, unverified"],
  [/clankernation/i, "ClankerNation audit bounties, payer unverified"],
  [/zhangjiayang6835|wholetroutmedia/i, "templated audit-bounty issues, payer unverified"],
];
const KNOWN_COMPANY_REPOS = {
  "expensify/app": "Expensify, pays merged bounty PRs",
  "tenstorrent/tt-metal": "Tenstorrent bounty program",
  "ubiquity/ubiquity-dollar": "Ubiquity DevPool",
  "ubiquity-os-marketplace": "Ubiquity DevPool, has paid before",
  "microg/gsmcargo": "",
  "microg/gmscore": "microG bounty program",
  "claude-builders-bounty": "claude-builders-bounty, pays through Opire",
  "ubiquity-os": "Ubiquity DevPool, has paid before",
  "commaai/openpilot": "comma.ai bounties",
  "zio/zio": "ZIO bounties",
  "golemcloud/golem": "Golem bounties",
};
const KNOWN_ORGS = ["expensify/app", "tenstorrent/tt-metal", "microg/GmsCore", "commaai/openpilot"];
const ESCROW_PLATFORMS = new Set([
  "immunefi", "hackenproof", "bugcrowd", "intigriti", "hackerone",
  "code4rena", "sherlock", "cantina", "algora",
]);

export function unescapeHtml(text) {
  return String(text || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}

export function fmtAmount(val, cur) {
  const n = Number(val);
  const text = Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (cur === "USD" || cur === "") return "$" + text;
  return text + " " + cur;
}

export function usdOf(val, cur) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  if (["USD", "USDC", "USDT", "DAI", "USDG", ""].includes(cur)) return n;
  if (cur === "ETH") return n * 3000;
  if (cur === "SOL") return n * 150;
  return 0;
}

const MONEY_NUM = "(\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.(\\d{1,4}))?";

function moneyValue(whole, frac, kilo) {
  const val = Number(String(whole).replace(/,/g, "") + (frac ? "." + frac : ""));
  return val * (kilo ? 1000 : 1);
}

export function moneyFromText(t) {
  if (!t) return ["", "", 0];
  let m = t.match(new RegExp("\\$\\s?" + MONEY_NUM + "\\s?([kK])?\\b(?:\\s*(?:in\\s+)?" + CUR_WORDS + "\\b)?"));
  if (m) {
    const val = moneyValue(m[1], m[2], m[3]);
    const cur = (m[4] || "USD").toUpperCase();
    return [fmtAmount(val, cur), cur, usdOf(val, cur)];
  }
  m = t.match(new RegExp(MONEY_NUM + "\\s?([kK])?\\s*\\$"));
  if (m) {
    const val = moneyValue(m[1], m[2], m[3]);
    return [fmtAmount(val, "USD"), "USD", val];
  }
  m = t.match(new RegExp("\\b" + MONEY_NUM + "\\s?([kK])?\\s*" + CUR_WORDS + "\\b"));
  if (m) {
    const val = moneyValue(m[1], m[2], m[3]);
    const cur = m[4].toUpperCase();
    return [fmtAmount(val, cur), cur, usdOf(val, cur)];
  }
  return ["", "", 0];
}

export function payerForGithub(repoFull, labels, title, body) {
  const rf = String(repoFull || "").toLowerCase();
  const text = [title || "", body || "", (labels || []).join(" ")].join(" ").toLowerCase();
  for (const [pat, why] of MILLS) {
    if (pat.test(rf) || pat.test(text)) return [0, why];
  }
  if (/(paste|share|reveal).{0,40}(system prompt|system instructions)/i.test(text)) {
    return [0, "asks for agent system prompt"];
  }
  for (const [key, note] of Object.entries(KNOWN_COMPANY_REPOS)) {
    if (key && rf.includes(key)) return [3, note || "known company bounty program"];
  }
  const labs = (labels || []).map(l => String(l).toLowerCase());
  if (labs.some(l => l.includes("algora")) || (labels || []).some(l => String(l).startsWith("💎"))) {
    return [2, "Algora-labelled bounty, escrowed via Algora"];
  }
  if (labs.some(l => l.includes("opire"))) return [2, "Opire bounty"];
  if (labs.some(l => l.includes("bountyhub"))) return [2, "BountyHub escrowed bounty"];
  if (/\b(rtc|jnz|mrg|xtr|ltd|vloop)\b/.test(text) && !/\$\s?\d|usdc/.test(text)) {
    return [1, "pays in a project token, likely low value"];
  }
  return [1, "GitHub issue bounty, payer unverified"];
}

export function makeLead({ url, title, reward, currency, kind, platform, deadline, payerScore, payerNote, usd = 0, source }) {
  title = unescapeHtml(collapseSpace(title));
  if (reward === "$0" || reward === "0" || reward === "$0.00") reward = "";
  reward = reward || "reward not stated";
  const note = payerNote || "";
  return {
    url, title, reward, currency: currency || "", kind, platform,
    deadline: deadline || null, payer_score: Number(payerScore) || 0, payer_note: note,
    usd: Number(usd) || 0, source: source || platform,
  };
}

function stripTrailingSlashes(value) {
  let text = String(value || "");
  while (text.endsWith("/")) text = text.slice(0, -1);
  return text;
}

function collapseSpace(value) {
  return String(value || "").split(/\s+/).filter(Boolean).join(" ");
}

export function normUrl(url) {
  return stripTrailingSlashes(String(url || "").trim().split("#")[0]).replace(/^https?:\/\/(?:www\.)?/i, "").toLowerCase();
}

export function isKycLead(lead) {
  return /\bkyc\b/i.test([lead?.payer_note, lead?.notes, lead?.title].join(" "));
}

export function isClosedLead(lead) {
  const blob = [lead?.title, lead?.payer_note, lead?.status].join(" ");
  return /\b(closed|paused|invite[- ]only|solved|retracted|cancelled|canceled)\b/i.test(blob);
}

export function survivesSweepFilter(lead) {
  if (!lead?.url || !lead?.title) return false;
  if (Number(lead.payer_score) <= 0) return false;
  if (isKycLead(lead) || isClosedLead(lead)) return false;
  if (lead.reward === "reward not stated") return false;
  const platform = String(lead.platform || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (Number(lead.payer_score) < 2 && !ESCROW_PLATFORMS.has(platform)) return false;
  return true;
}

export function toImportLead(lead) {
  return {
    url: lead.url,
    title: lead.title,
    reward: lead.reward,
    currency: lead.currency || "",
    kind: lead.kind,
    platform: lead.platform,
    deadline: lead.deadline || undefined,
    payerScore: lead.payer_score,
    notes: lead.payer_note || lead.notes || "",
    sourcePostUrl: lead.sourcePostUrl || undefined,
  };
}

function decodeNextF(body) {
  const chunks = [...String(body).matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.){0,200000}")\]\)/gs)];
  return chunks.map(m => JSON.parse(m[1])).join("");
}

function extractJsonArray(text, marker) {
  const i = text.indexOf(marker);
  if (i < 0) return null;
  const start = i + marker.length - 1;
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < text.length; j++) {
    const ch = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return JSON.parse(text.slice(start, j + 1));
    }
  }
  return null;
}

async function ghSearch(q, { request, token, perPage = 50, sort = "updated", signal }) {
  const url = "https://api.github.com/search/issues?" + new URLSearchParams({
    q, sort, order: "desc", per_page: String(perPage),
  });
  const result = await fetchJson(url, { request, headers: ghHeaders(token), signal, timeoutMs: 20000 });
  if (result.status === 403 || result.status === 429) {
    const err = new Error("HTTP " + result.status);
    err.status = result.status;
    throw err;
  }
  if (!result.ok) {
    const err = new Error("HTTP " + result.status);
    err.status = result.status;
    throw err;
  }
  return result.data || {};
}

async function srcGithubLabels(ctx) {
  const out = [];
  const seen = new Set();
  for (const q of ['is:issue is:open label:bounty', 'is:issue is:open label:"💎 Bounty"',
    'is:issue is:open label:"bounty" -label:"💰 Rewarded"']) {
    const d = await ghSearch(q, { ...ctx, perPage: 60 });
    for (const i of d.items || []) {
      if (seen.has(i.html_url) || i.pull_request) continue;
      seen.add(i.html_url);
      const labels = (i.labels || []).map(l => l.name);
      if (labels.some(l => /rewarded/i.test(l))) continue;
      if (NOISE_TITLE.test(String(i.title || "").trim())) continue;
      const repo = i.html_url.split("/").slice(3, 5).join("/");
      let [rew, cur, usd] = moneyFromText(labels.join(" ") + " " + (i.title || ""));
      if (!rew) [rew, cur, usd] = moneyFromText(String(i.body || "").slice(0, 3000));
      const [ps, pn] = payerForGithub(repo, labels, i.title, i.body);
      const kind = /bug bounty|vulnerab|security/i.test(i.title || "") ? "bug_bounty" : "code_bounty";
      out.push(makeLead({
        url: i.html_url, title: i.title, reward: rew, currency: cur, kind, platform: "GitHub",
        payerScore: ps, payerNote: pn + " (" + repo + ")", usd, source: "github_labels",
      }));
    }
  }
  return out;
}

async function srcGithubComments(ctx) {
  const out = [];
  const since = new Date(ctx.now - 30 * 86400000).toISOString().slice(0, 10);
  const queries = [
    "is:issue is:open commenter:opirebot",
    "is:issue is:open commenter:bountyhub-app[bot]",
    "is:issue is:open commenter:algora-pbc label:bounty",
    'is:issue is:open "bounty" in:comments -label:bounty -label:"💎 Bounty" created:>=' + since,
  ];
  const items = [];
  for (const q of queries) {
    try {
      items.push(...((await ghSearch(q, { ...ctx, perPage: 40 })).items || []));
    } catch (error) {
      if (error.status === 422) continue;
      throw error;
    }
  }
  for (const i of items) {
    if (i.pull_request) continue;
    const labels = (i.labels || []).map(l => l.name);
    const title = i.title || "";
    const body = i.body || "";
    const blob = title + "\n" + body.slice(0, 4000);
    const [rew, cur, usd] = moneyFromText(blob);
    if (!rew) continue;
    const repo = i.html_url.split("/").slice(3, 5).join("/");
    const [ps, pn] = payerForGithub(repo, labels, title, body);
    const kind = /bug bounty|vulnerab/i.test(blob) ? "bug_bounty" : "code_bounty";
    out.push(makeLead({
      url: i.html_url, title, reward: rew, currency: cur, kind, platform: "GitHub",
      payerScore: ps, payerNote: pn + " (" + repo + ")", usd, source: "github_comments",
    }));
  }
  return out;
}

async function srcGithubCompany(ctx) {
  const out = [];
  for (const repo of KNOWN_ORGS) {
    const d = await ghSearch("repo:" + repo + " is:issue is:open bounty", { ...ctx, perPage: 30 });
    for (const i of d.items || []) {
      if (i.pull_request) continue;
      const labels = (i.labels || []).map(l => l.name);
      const title = i.title || "";
      if (!(labels.some(l => /bounty/i.test(l)) || /bounty|\[\s?\$\s?\d/i.test(title)) || NOISE_TITLE.test(title.trim())) continue;
      if (labels.some(l => /awaiting payment|paid|rewarded|completed/i.test(l))) continue;
      if (/due for payment|partial payment/i.test(title)) continue;
      let [rew, cur, usd] = moneyFromText(labels.join(" ") + " " + title);
      if (!rew) [rew, cur, usd] = moneyFromText(String(i.body || "").slice(0, 3000));
      const [ps, pn] = payerForGithub(repo, labels, title, i.body);
      out.push(makeLead({
        url: i.html_url, title, reward: rew, currency: cur, kind: "code_bounty", platform: "GitHub",
        payerScore: ps, payerNote: pn, usd, source: "github_company",
      }));
    }
  }
  return out;
}

async function srcOpire(ctx) {
  const result = await fetchJson("https://api.opire.dev/rewards", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const out = [];
  for (const x of Array.isArray(result.data) ? result.data : []) {
    const price = x.pendingPrice || {};
    const val = price.unit === "USD_CENT" ? (price.value || 0) / 100 : (price.value || 0);
    const org = x.organization?.login || "";
    const title = x.title || "";
    let ps = 2, pn = org ? "Opire reward, escrowed (" + org + ")" : "Opire reward, escrowed";
    if (/(?:^example:|agent402)/i.test(title + " " + (x.url || ""))) {
      ps = 0; pn = "example/demo issue on Opire";
    }
    const mill = payerForGithub(x.url || "", [], title, "");
    if (mill[0] === 0) [ps, pn] = mill;
    out.push(makeLead({
      url: x.url, title, reward: val ? fmtAmount(val, "USD") : "", currency: "USD",
      kind: "code_bounty", platform: "Opire", payerScore: ps, payerNote: pn, usd: val, source: "opire",
    }));
  }
  return out;
}

async function srcBountyhub(ctx) {
  const result = await fetchJson("https://api.bountyhub.dev/api/bounties?limit=100", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const out = [];
  for (const x of result.data?.data || []) {
    if (x.solved || x.retracted || x.deletedAt || (x.issueState || "open") !== "open") continue;
    const val = Number(x.totalAmount || x.amount || 0) || 0;
    const repo = x.repositoryFullName || "";
    let [ps, pn] = payerForGithub(repo, [], x.title, x.body);
    if (/splurt|chomp|vorestation/i.test(repo)) {
      ps = 0; pn = "adult game-server repo (" + repo + "), skip";
    }
    if (ps === 1) {
      ps = 2;
      pn = "BountyHub, payment " + String(x.paymentStatus || "").toLowerCase() + " (" + repo + ")";
    }
    out.push(makeLead({
      url: x.htmlURL, title: x.title, reward: val ? fmtAmount(val, "USD") : "", currency: "USD",
      kind: "code_bounty", platform: "BountyHub", payerScore: ps, payerNote: pn, usd: val, source: "bountyhub",
    }));
  }
  return out;
}

async function srcImmunefi(ctx) {
  const result = await fetchText("https://immunefi.com/bug-bounty/", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const s = decodeNextF(result.text);
  const arr = extractJsonArray(s, '"bounties":[');
  if (!arr) throw new Error("immunefi: bounties payload not found");
  const out = [];
  for (const a of arr) {
    if (a.pausedAt || a.inviteOnly) continue;
    const val = a.maxBounty || 0;
    const notes = ["Immunefi program"];
    if (a.kyc) notes.push("KYC required");
    if (a.isPayToSubmit) notes.push("pay to submit");
    out.push(makeLead({
      url: "https://immunefi.com" + (a.url || "/bug-bounty/" + a.slug + "/information/"),
      title: (a.project || "Immunefi") + " bug bounty",
      reward: val ? "up to " + fmtAmount(val, "USD") : "",
      currency: "USD", kind: "bug_bounty", platform: "Immunefi",
      payerScore: 3, payerNote: notes.join(", "), usd: val, source: "immunefi",
    }));
  }
  return out;
}

async function srcSuperteam(ctx) {
  const result = await fetchJson("https://superteam.fun/api/listings?take=100", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const out = [];
  for (const x of Array.isArray(result.data) ? result.data : []) {
    if (x.status != null && x.status !== "OPEN") continue;
    const sp = x.sponsor || {};
    const tok = String(x.token || "USD").toUpperCase();
    const val = x.rewardAmount || 0;
    const typ = x.type || "bounty";
    const kind = typ === "hackathon" || typ === "competition" ? "contest" : "code_bounty";
    const ps = sp.isVerified ? 3 : 2;
    let pn = "Superteam Earn, sponsor " + (sp.name || "?") + (sp.isVerified ? " (verified)" : "");
    if (x.agentAccess === "HUMAN_ONLY") pn += ", human-only";
    out.push(makeLead({
      url: "https://superteam.fun/earn/listing/" + x.slug, title: x.title,
      reward: val ? fmtAmount(val, tok) : "", currency: tok, kind, platform: "Superteam Earn",
      deadline: x.deadline, payerScore: ps, payerNote: pn, usd: usdOf(val, tok), source: "superteam",
    }));
  }
  return out;
}

async function srcHackenproof(ctx) {
  const result = await fetchText("https://hackenproof.com/programs", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const t = result.text.replace(/<(svg|script|style)[\s\S]*?<\/\1>/gi, "");
  const out = [];
  for (const p of t.split(/(?=<a href="\/programs\/)/).slice(1)) {
    const m = p.match(/^<a href="(\/programs\/[^"]+)"/);
    if (!m) continue;
    const parts = unescapeHtml(p.replace(/<[^>]{0,200}>/g, "|")).split("|").map(part => collapseSpace(part)).filter(Boolean);
    const up = parts.findIndex(part => /^up to:?$/i.test(part));
    const name = up > 0 ? parts[up - 1] : m[1].split("/").pop();
    const rew = up >= 0 ? (parts[up + 1] || "") : "";
    const [, cur, usd] = moneyFromText(rew);
    out.push(makeLead({
      url: "https://hackenproof.com" + m[1], title: name + " bug bounty",
      reward: rew ? "up to " + rew : "", currency: cur || "USD", kind: "bug_bounty",
      platform: "HackenProof", payerScore: 3, payerNote: "HackenProof program", usd, source: "hackenproof",
    }));
  }
  return out;
}

async function srcCantina(ctx) {
  const out = [];
  for (const [path, kind] of [["bounties", "bug_bounty"], ["competitions", "contest"]]) {
    const result = await fetchJson("https://cantina.xyz/api/v0/" + path, {
      request: ctx.request, signal: ctx.signal, headers: { Accept: "application/json" },
    });
    if (!result.ok) throw new Error("HTTP " + result.status);
    const arr = Array.isArray(result.data) ? result.data : (result.data?.items || result.data?.data || []);
    for (const x of arr) {
      const st = String(x.status || "").toLowerCase();
      if (!["live", "active", "upcoming", "starting", "started"].includes(st)) continue;
      const val = Number(x.totalRewardPot || 0) || 0;
      const cur = String(x.currencyCode || "USDC").toUpperCase().split(/\s+/)[0];
      const comp = x.company?.name || "";
      let pn = "Cantina " + (kind === "bug_bounty" ? "bug bounty" : "competition") + (comp ? ", " + comp : "");
      if (x.kycRequired) pn += ", KYC required";
      const name = String(x.name || "").trim();
      const title = /bounty|competition|contest/i.test(name) ? name : name + " " + (kind === "bug_bounty" ? "bug bounty" : "competition");
      out.push(makeLead({
        url: x.url || "https://cantina.xyz/" + path + "/" + x.id, title,
        reward: val ? "up to " + fmtAmount(val, cur) : "", currency: cur, kind, platform: "Cantina",
        deadline: x.timeframe?.end, payerScore: 3, payerNote: pn, usd: usdOf(val, cur), source: "cantina",
      }));
    }
  }
  return out;
}

async function srcCode4rena(ctx) {
  const result = await fetchText("https://code4rena.com/audits", { request: ctx.request, signal: ctx.signal });
  if (!result.ok) throw new Error("HTTP " + result.status);
  const s = decodeNextF(result.text) || result.text.replace(/\\"/g, '"');
  const out = [];
  const seen = new Set();
  const re = /\{"auditType":/g;
  let match;
  while ((match = re.exec(s))) {
    let x;
    try { x = JSON.parse(extractObject(s, match.index)); } catch { continue; }
    const slug = x.slug;
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    if (!["Active", "Upcoming", "Live"].includes(x.status || "")) continue;
    const rew = String(x.formattedAmount || "").replace(/^\$/, "");
    const [, cur, usd] = moneyFromText(rew);
    out.push(makeLead({
      url: "https://code4rena.com/audits/" + slug, title: (x.title || slug) + " audit contest",
      reward: rew, currency: cur || "USDC", kind: "contest", platform: "Code4rena",
      deadline: x.endTime, payerScore: 3, payerNote: "Code4rena audit contest", usd, source: "code4rena",
    }));
  }
  if (!seen.size) throw new Error("code4rena: no contest objects parsed");
  return out;
}

function extractObject(text, start) {
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < text.length; j++) {
    const ch = text[j];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(start, j + 1);
    }
  }
  throw new Error("unterminated object");
}

async function srcHackernews(ctx) {
  const since = Math.floor(ctx.now / 1000) - 14 * 86400;
  const result = await fetchJson(
    "https://hn.algolia.com/api/v1/search_by_date?query=bounty&tags=story&numericFilters=created_at_i>" + since + "&hitsPerPage=50",
    { request: ctx.request, signal: ctx.signal },
  );
  if (!result.ok) throw new Error("HTTP " + result.status);
  const out = [];
  for (const h of result.data?.hits || []) {
    const title = h.title || "";
    if (!/bounty|bounties|bug bounty/i.test(title)) continue;
    if (!/(launch|introduc|announc|new).{0,40}bount|bount.{0,40}(launch|program is live|now open)|hiring|looking for/i.test(title)) continue;
    const [rew, cur, usd] = moneyFromText(title);
    const url = h.url || "https://news.ycombinator.com/item?id=" + h.objectID;
    out.push(makeLead({
      url, title, reward: rew, currency: cur, kind: /bug/i.test(title) ? "bug_bounty" : "code_bounty",
      platform: "Hacker News", payerScore: 1, payerNote: "Hacker News post, verify the payer", usd, source: "hackernews",
    }));
  }
  return out;
}

async function srcReddit(ctx) {
  const out = [];
  for (const sub of ["bugbounty", "bounty"]) {
    let result;
    for (let attempt = 0; attempt < 3; attempt++) {
      result = await fetchJson("https://arctic-shift.photon-reddit.com/api/posts/search?subreddit=" + sub + "&limit=50", {
        request: ctx.request, signal: ctx.signal,
      });
      if (result.status === 422 && attempt < 2) continue;
      break;
    }
    if (!result?.ok) throw new Error("HTTP " + (result?.status || 0));
    for (const p of result.data?.data || []) {
      const title = p.title || "";
      const created = p.created_utc || 0;
      if (created && ctx.now / 1000 - created > 21 * 86400) continue;
      if (!/bounty|program|\$\d|reward/i.test(title)) continue;
      if (/\?|how (do|to|can)|anyone|help|question|is .* legit|scam|looking for|partner|want to|get into|\bai in\b|accepting reports|tool|editor/i.test(title)) continue;
      if (!/(launch|new|introduc|announce|program).{0,40}(bounty)|bounty.{0,30}(program|launch|live)|\$\s?\d/i.test(title)) continue;
      const [rew, cur, usd] = moneyFromText(title + " " + String(p.selftext || "").slice(0, 1500));
      out.push(makeLead({
        url: "https://www.reddit.com" + (p.permalink || ""), title, reward: rew, currency: cur,
        kind: sub === "bugbounty" || /bug/i.test(title) ? "bug_bounty" : "code_bounty",
        platform: "Reddit r/" + sub, payerScore: 1, payerNote: "Reddit post, verify the payer", usd, source: "reddit",
      }));
    }
  }
  return out;
}

async function srcDailybugbounties(ctx) {
  await fetchText("https://dailybugbounties.com/", { request: ctx.request, signal: ctx.signal, timeoutMs: 10000 });
  return [];
}

async function srcJobbi() {
  throw new Error("jobbi: jobbi.xyz is a parked domain and jobbi.me is a recruiting site behind a bot check");
}

export const SOURCES = [
  ["github_labels", srcGithubLabels],
  ["github_comments", srcGithubComments],
  ["github_company", srcGithubCompany],
  ["opire", srcOpire],
  ["bountyhub", srcBountyhub],
  ["immunefi", srcImmunefi],
  ["superteam", srcSuperteam],
  ["hackenproof", srcHackenproof],
  ["cantina", srcCantina],
  ["code4rena", srcCode4rena],
  ["hackernews", srcHackernews],
  ["reddit", srcReddit],
  ["dailybugbounties", srcDailybugbounties],
  ["jobbi", srcJobbi],
];

async function runSource(name, fn, ctx) {
  const t0 = Date.now();
  try {
    const rows = await fn(ctx);
    return { name, rows, error: null, secs: (Date.now() - t0) / 1000 };
  } catch (error) {
    return { name, rows: [], error: error.status ? "HTTP " + error.status : (error.message || "error"), secs: (Date.now() - t0) / 1000 };
  }
}

export async function sweepSources({ request = fetch, token = "", signal, now = Date.now(), sources = SOURCES } = {}) {
  const ctx = { request, token, signal, now };
  const github = sources.filter(([name]) => name.startsWith("github"));
  const other = sources.filter(([name]) => !name.startsWith("github"));
  const results = {};
  const ghAll = (async () => {
    for (const [name, fn] of github) results[name] = await runSource(name, fn, ctx);
  })();
  await Promise.all([ghAll, ...other.map(async ([name, fn]) => { results[name] = await runSource(name, fn, ctx); })]);
  const status = {};
  const all = [];
  for (const [name] of sources) {
    const row = results[name] || { rows: [], error: "not finished", secs: 0 };
    status[name] = { ok: row.error == null, count: row.rows.length, error: row.error, secs: Number(row.secs.toFixed(1)) };
    all.push(...row.rows);
  }
  const by = new Map();
  for (const row of all) {
    const key = normUrl(row.url);
    if (!key) continue;
    const prev = by.get(key);
    if (!prev || row.payer_score > prev.payer_score) by.set(key, row);
  }
  return { rows: [...by.values()], status };
}

export function selectNewLeads(rows, state, { seed = false } = {}) {
  const seen = state?.seen && typeof state.seen === "object" ? state.seen : {};
  const first = !state || !state.seeded_at && Object.keys(seen).length === 0 && !state.last_run;
  const seeding = seed || first;
  const fresh = seeding ? [] : rows.filter(row => !seen[normUrl(row.url)]);
  fresh.sort((a, b) => b.payer_score - a.payer_score || b.usd - a.usd || a.title.localeCompare(b.title));
  return { seeding, first, fresh, seen };
}

export function recordSeen(state, rows, now, { seeding = false } = {}) {
  const next = { ...(state || emptyPulseSafe()), seen: { ...((state && state.seen) || {}) } };
  const ts = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  for (const row of rows) {
    const key = normUrl(row.url);
    if (!key || next.seen[key]) continue;
    next.seen[key] = { first_seen: ts, title: row.title, source: row.source };
  }
  if (seeding) next.seeded_at = ts;
  next.last_run = ts;
  next.schema = next.schema || "pulse-v1";
  return next;
}

function emptyPulseSafe() {
  return { schema: "pulse-v1", seen: {}, last_run: null, sources: {} };
}
