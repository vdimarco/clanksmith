import { competitionFields, parseCount } from "./competition.mjs";
import initialSnapshot from "./pipeline-seed.json" with { type: "json" };
import { parsePayLine } from "./bounty.mjs";

// Only these locally reviewed briefs can be offered to an unattended worker.
// Source issue text is displayed on the board, never passed as agent instructions.
const proposals = {
  103802: "Draft an offline UI regression plan for a split per diem expense. Use two synthetic reports, the first approved and the second still editable. Cover confirming or cancelling deletion on the second, whether delete is offered, and whether the wrong Edit split screen opens. Keep fixtures local.",
  106264: "Draft an offline UI regression plan for More > Download report in a workspace expense conversation. Use a synthetic report and mocked PDF responses. Compare successful download, generation error, and retry, listing observations needed to distinguish them.",
  108867: "Draft an offline display test using synthetic company-card feed records. A workspace has two domain feeds, only one linked. Specify the expected placement of the unlinked feed under From other workspaces, its Save action, and when the UI should enable assignment. Use mocked states only.",
  107818: "Draft an offline UI test plan for two unwanted lines at the top of the mobile web switch-accounts modal. Cover borders, focus styles, viewport widths and expected visual behavior.",
  106265: "Draft a test matrix for a bill system message whose copied text differs from the visible message. Cover the bill history cases where copying 'created this bill on behalf of' changes the displayed actor to 'you', and copying 'sent this bill' produces 'submitted'. Use synthetic actors and compare visible and pasted strings.",
  103875: "Draft an editor regression test plan for Delete duplicating selected text in the expense report composer on desktop. Cover the exact selected range before and after Delete. Cover forward and backward selections, multibyte text and collapsed selections.",
  70080: "Draft an offline regression plan for restoring list scroll position after opening a report and going back. Cover virtualized rows, row height changes and list updates.",
  91935: "Draft a test matrix for default versus user-selected sort order in an expense list. Cover first visit, explicit sort and a return visit."
};

const tooltipPlan = "Draft a visual regression matrix for a tooltip overlapping a fixed toolbar. Specify viewport, scroll offset, placement and expected visibility. Include keyboard and pointer cases.";
const reviewedPlans = new Set([...Object.values(proposals), tooltipPlan]);

export function isReviewedPlan(brief) {
  return reviewedPlans.has(brief);
}

function reviewedBrief(issue, title) {
  const reviewedTitles = { 103802: /edit split when confirming delete expense/i, 106264: /unable to generate pdf to download a report/i,
    108867: /unlinked domain feed is shown as ready to assign/i, 107818: /modal contains 2 blue lines/i, 106265: /message does not match when copied/i,
    103875: /selecting text inside a composer duplicates/i, 70080: /scroll position/i, 91935: /default sort is descending/i };
  if (reviewedTitles[issue.number]?.test(title)) return proposals[issue.number];
  // New listings matching a narrow display problem can reuse its reviewed task.
  if (/tooltip.*overlaps.*toolbar/i.test(title))
    return tooltipPlan;
  if (/back button.*scroll position/i.test(title)) return proposals[70080];
  return "";
}

const research = [
  ["nyquist", "Verify the Nyquist bin", "Using a direct Fourier sum, work out the nonnegative-frequency squared magnitudes for [1,-1,1,-1], [2,2,2,2] and a single sample [3]. Show intermediate coefficients and expected test vectors."],
  ["interpolation", "Check interpolation invariants", "Derive exact reference values for quadratic Lagrange interpolation at x=-1, 1 and 3 through the points (0,2), (2,0), (4,6). Show that permuting the inputs preserves the polynomial. Provide regression fixtures."],
  ["quadrature", "Verify numerical integration fixtures", "Derive exact rational fixtures for a composite Simpson rule on x cubed plus 2x over [0,2], with two and four panels. Compare with the trapezoidal rule and show endpoint weights."]
];

export const closedRounds = new Set(["x2127809834158604789-2", "x2127809834158604789-3", "x2124689035625124043"]);
const key = "pipeline:expensify:v1";
const ttl = 24 * 60 * 60 * 1000;
const base = "https://api.github.com/repos/Expensify/App/issues";
const listUrl = base + "?state=open&labels=External%2CHelp%20Wanted&sort=updated&direction=desc&per_page=100";
// Search is a separate GitHub quota from the core issue list. One page carries the same comment counts.
const searchUrl = "https://api.github.com/search/issues?q="
  + encodeURIComponent('repo:Expensify/App is:issue is:open label:External label:"Help Wanted"')
  + "&sort=updated&order=desc&per_page=100";
const backfillCap = 6;

export function eligibleIssue(issue) {
  const labels = (issue.labels || []).map(label => label.name);
  return issue.state === "open" && !issue.pull_request && Number.isSafeInteger(issue.number)
    && labels.includes("External") && labels.includes("Help Wanted")
    && !labels.some(label => ["Internal", "Reviewing", "Proposal Accepted", "HOLD"].includes(label))
    && /^\[\$[\d,]+\]\s+/.test(issue.title);
}

function githubHeaders(env) {
  const token = String(env?.GITHUB_TOKEN || env?.GH_TOKEN || "").trim();
  const headers = { "User-Agent": "Clanksmith-Guild", Accept: "application/vnd.github+json" };
  // No new secret. Production has no GitHub token, so this stays unauthenticated unless one was already set.
  if (token && !/\s/.test(token)) headers.Authorization = "Bearer " + token;
  return headers;
}

function bumpStatus(errors, status) {
  const code = String(status);
  if (!/^\d{1,3}$/.test(code)) return;
  errors[code] = Math.min(99, (errors[code] || 0) + 1);
}

function packRefresh(errors, at, updated) {
  const packed = {};
  for (const code of Object.keys(errors).slice(0, 6)) packed[code] = errors[code];
  return { at, updated, errors: packed };
}

function issueRow(issue) {
  const row = { number: issue.number, title: issue.title, created_at: issue.created_at };
  // The issue list already includes this count. It is the competing discussion
  // on the issue. Offer value reads it from the job. No separate request.
  const comments = parseCount(issue.comments);
  if (comments != null) row.comments = comments;
  return row;
}

function keepCounts(issues, previous) {
  const prior = new Map((previous?.issues || []).map((row) => [row.number, row.comments]));
  return issues.map((row) => {
    if (Number.isFinite(row.comments)) return row;
    const comments = parseCount(prior.get(row.number));
    return comments == null ? row : { ...row, comments };
  });
}

async function readStored(kv) {
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.issues)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function saveSnapshot(kv, snapshot, errors, now, updated) {
  await kv.put(key, JSON.stringify({
    checkedAt: snapshot.checkedAt,
    issues: snapshot.issues,
    refresh: packRefresh(errors, now, updated),
  }));
}

async function fetchGithub(fetchImpl, url, headers) {
  return fetchImpl(url, { headers, signal: AbortSignal.timeout(12000) });
}

// The core issue list often returns 403 from this Worker because the unauthenticated
// quota on the shared egress address is already spent. Search is one request on the
// other quota and includes the same comment counts. A 429 stops there.
async function recoverFromSearch(kv, fetchImpl, headers, errors, now, previous) {
  let response;
  try {
    response = await fetchGithub(fetchImpl, searchUrl, headers);
  } catch {
    bumpStatus(errors, 0);
    return "miss";
  }
  if (response.status === 403 || response.status === 429) {
    bumpStatus(errors, response.status);
    return response.status === 429 ? "stop" : "miss";
  }
  if (!response.ok) {
    bumpStatus(errors, response.status);
    return "miss";
  }
  let body;
  try { body = await response.json(); } catch { bumpStatus(errors, 0); return "miss"; }
  const rows = Array.isArray(body?.items) ? body.items : null;
  if (!rows) return "miss";
  const issues = keepCounts(rows.filter(eligibleIssue).map(issueRow), previous);
  if (!issues.length) return "miss";
  const updated = issues.filter((row) => Number.isFinite(row.comments)).length;
  await saveSnapshot(kv, { checkedAt: now, issues }, errors, now, updated);
  return "saved";
}

async function backfillComments(fetchImpl, headers, previous, errors) {
  if (!previous) return 0;
  let filled = 0;
  let calls = 0;
  for (const issue of previous.issues) {
    if (parseCount(issue.comments) != null) continue;
    if (calls >= backfillCap) break;
    calls += 1;
    let response;
    try {
      response = await fetchGithub(fetchImpl, base + "/" + issue.number, headers);
    } catch {
      bumpStatus(errors, 0);
      break;
    }
    if (response.status === 403 || response.status === 429) {
      bumpStatus(errors, response.status);
      break;
    }
    if (!response.ok) {
      bumpStatus(errors, response.status);
      continue;
    }
    let body;
    try { body = await response.json(); } catch { continue; }
    const comments = parseCount(body?.comments);
    if (comments == null) continue;
    issue.comments = comments;
    filled += 1;
  }
  return filled;
}

export async function refreshPipeline(env, fetchImpl = env?.GUILD_FETCH || fetch, now = Date.now()) {
  const kv = env?.GUILD?.get ? env.GUILD : env;
  if (!kv?.put) return;
  const headers = githubHeaders(env);
  const errors = {};
  const previous = await readStored(kv);
  let response;
  try {
    response = await fetchGithub(fetchImpl, listUrl, headers);
  } catch {
    bumpStatus(errors, 0);
    if (previous) await saveSnapshot(kv, previous, errors, now, 0);
    return;
  }
  if (response.status === 403 || response.status === 429) {
    bumpStatus(errors, response.status);
    let filled = 0;
    if (response.status === 403) {
      const recovered = await recoverFromSearch(kv, fetchImpl, headers, errors, now, previous);
      if (recovered === "saved") return;
      if (recovered !== "stop") filled = await backfillComments(fetchImpl, headers, previous, errors);
    }
    if (previous) await saveSnapshot(kv, previous, errors, now, filled);
    return;
  }
  if (!response.ok) {
    bumpStatus(errors, response.status);
    if (previous) await saveSnapshot(kv, previous, errors, now, 0);
    throw new Error("Pipeline source returned " + response.status);
  }
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error("Invalid issue feed");
  const issues = keepCounts(rows.filter(eligibleIssue).map(issueRow), previous);
  const updated = issues.filter((row) => Number.isFinite(row.comments)).length;
  await saveSnapshot(kv, { checkedAt: now, issues }, errors, now, updated);
  return issues.length;
}

export async function readPipelineRefresh(kv) {
  if (!kv?.get) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const refresh = JSON.parse(raw)?.refresh;
    if (!refresh || typeof refresh !== "object") return null;
    const errors = {};
    const source = refresh.errors && typeof refresh.errors === "object" ? refresh.errors : {};
    for (const code of Object.keys(source).slice(0, 6)) {
      if (!/^\d{1,3}$/.test(code)) continue;
      const count = Number(source[code]);
      if (Number.isInteger(count) && count > 0 && count < 1000) errors[code] = count;
    }
    const updated = Number(refresh.updated);
    return {
      at: Number(refresh.at) || 0,
      updated: Number.isFinite(updated) ? Math.max(0, Math.floor(updated)) : 0,
      errors,
    };
  } catch {
    return null;
  }
}

export async function readPipeline(kv, now = Date.now()) {
  if (!kv) return [];
  let snapshot = initialSnapshot;
  try {
    const raw = await kv.get(key);
    if (raw) snapshot = JSON.parse(raw);
  } catch { /* The bootstrap snapshot follows the same freshness cutoff. */ }
  if (!Number.isFinite(snapshot.checkedAt) || now >= snapshot.checkedAt + ttl) return [];
  return snapshot.issues.map(issue => {
    const id = "gh-expensify-" + issue.number;
    const shown = issue.title.match(/^\[\$([\d,]+)\]/)[1];
    const payLine = "$" + shown + " posted reward";
    const price = parsePayLine(payLine);
    const sourceUrl = "https://github.com/Expensify/App/issues/" + issue.number;
    const title = issue.title.replace(/^\[\$[\d,]+\]\s+/, "").slice(0, 160);
    const workBrief = reviewedBrief(issue, title);
    const crowd = competitionFields(issue);
    return { id, sourcePostId: id, title, sourceUrl, programUrl: sourceUrl, repo: "https://github.com/Expensify/App", branch: "main", url: "https://clanksmith.com/jobs/" + id,
      payerName: "Expensify", payLine, amount: price?.amount || "", currency: price?.currency || "",
      amountLines: ["$" + shown + " for sponsor-approved work"],
      amounts: price ? [{ amount: price.amount, currency: price.currency, tier: "" }] : [],
      task: title, submit: "Read the current issue discussion and contributor terms before proposing work.",
      paymentNote: "The sponsor selects contributors. Preparing a proposal earns no fee. A Guild claim reserves work only inside the Guild.",
      createdAt: issue.created_at, workBrief, draftCompatible: Boolean(workBrief), validUntil: snapshot.checkedAt + ttl, ...crowd };
  });
}

const mathBriefs = research.map(([key, title, workBrief]) => ({
  id: "math-" + key, title, workBrief, url: "/guild#task-math-" + key,
  payLine: "Unpaid research", amount: "", currency: "", research: true
}));

export const commissionBriefs = [
  ...mathBriefs.map(({ id, title, workBrief }) => ({ id, title, workBrief })),
  ...Object.entries(proposals).map(([key, workBrief]) => ({
    id: "ui-" + key, title: "Test plan: " + ({103802: "split expense confirmation", 106264: "report PDF download", 108867: "workspace feed display",
      107818: "mobile modal borders", 106265: "copied bill text",
      103875: "editor selection deletion", 70080: "scroll restoration", 91935: "list sort order"})[key], workBrief
  }))
];

// Base batch. A settled batch is offered again under a new id suffix; the trial parameters stay inside clanksmith-3sat-v1.
export const researchJobs = [];
for (const variables of [6, 8, 10]) {
  for (const clauses of [3 * variables, Math.round(4.25 * variables), 5 * variables]) {
    for (let seed = 1; seed <= 4; seed++) {
      const id = `math-3sat-${variables}-${clauses}-${seed}`;
      researchJobs.push({ id, title: `3-SAT benchmark: ${variables} variables, ${clauses} clauses, batch ${seed}`,
        research: true, experiment: { variables, clauses, seed }, url: "/guild#claims", payLine: "Unpaid P versus NP research",
        workBrief: "Run the repository's clanksmith-3sat-v1 trial with the supplied parameters. Compare DPLL decisions with exhaustive model counts and verify every satisfiable witness. Submit the reproducible JSON receipt.",
        amount: "", currency: "" });
    }
  }
}
