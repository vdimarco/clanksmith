// Token counts and cost for each model call the Worker makes.
// Only totals are kept: never a prompt, a reply, a member or a claim.
// The rows live in their own table in the GuildDesk object. GuildBook's store rejects
// sections it does not know, so keeping usage there would block a rollback.

const DAY = 24 * 60 * 60 * 1000;
const MILLION = 1000000;

// List prices in USD per million tokens, used when a provider does not report a cost.
export const PRICES_CHECKED = "2026-12-19";
export const PRICES = {
  "anthropic/claude-haiku-5.5": { input: 0.1, output: 0.5 },
  "x-ai/grok-4.3": { input: 1.25, output: 2.5 },
  "@cf/openai/gpt-oss-120b": { input: 0.35, output: 0.75 },
};

export const FEATURES = {
  x_reply: "X replies",
  grade: "Guild grading",
  second_grade: "Guild second opinion",
  nexus: "Nexus reviews",
  fairgame: "Fair Game checks",
};

// Planning figures until real calls have been measured.
export const ASSUMED = { model: "anthropic/claude-haiku-5.5", input: 1500, output: 800 };
const CALLS_FOR_AVERAGE = 20;
const RATE_DAYS = 7;

const tokens = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

export function listCost(model, input, output) {
  if (!Object.hasOwn(PRICES, model)) return null;
  const price = PRICES[model];
  return (input * price.input + output * price.output) / MILLION;
}

// outcome: "ok" for a reply, "refused" for an HTTP error, "unknown" when no answer arrived.
export function usageRow({ feature, model, usage, outcome = "ok" }, now = Date.now()) {
  const input = tokens(usage?.prompt_tokens ?? usage?.input_tokens);
  const output = tokens(usage?.completion_tokens ?? usage?.output_tokens);
  const reported = Number.isFinite(usage?.cost) && usage.cost > 0 ? usage.cost : null;
  const listed = input === null || output === null ? null : listCost(model, input, output);
  const usd = reported ?? listed;
  return {
    day: new Date(now).toISOString().slice(0, 10),
    feature: Object.hasOwn(FEATURES, feature) ? feature : "other",
    model: String(model || "unknown").slice(0, 140),
    refused: outcome === "refused" ? 1 : 0,
    // A refused call is not billed. Any other call without a cost is counted, not guessed.
    uncosted: outcome !== "refused" && usd === null ? 1 : 0,
    input: input ?? 0,
    output: output ?? 0,
    usd: outcome === "refused" ? 0 : usd ?? 0,
  };
}

function store(env) {
  return env?.AI_USAGE || env?.GUILD_DESK?.getByName?.("guild") || null;
}

// Counting must never break or change the reply it is counting.
export async function recordAi(env, call) {
  try {
    const target = store(env);
    if (typeof target?.recordAiUsage !== "function") return;
    await target.recordAiUsage(usageRow(call));
  } catch (error) {
    console.log(JSON.stringify({ event: "ai.usage", result: "error", detail: String(error?.message || "").slice(0, 160) }));
  }
}

export async function readAiUsage(env) {
  const target = store(env);
  if (typeof target?.aiUsage !== "function") throw Object.assign(new Error("no desk"), { code: "no-desk" });
  return target.aiUsage();
}

export class AiUsage {
  constructor(sql, now = Date.now()) {
    this.sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS ai_usage (day TEXT, feature TEXT, model TEXT, calls INTEGER NOT NULL, refused INTEGER NOT NULL, uncosted INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, usd REAL NOT NULL, PRIMARY KEY(day, feature, model))");
    sql.exec("CREATE TABLE IF NOT EXISTS ai_usage_start (id INTEGER PRIMARY KEY, at INTEGER NOT NULL)");
    sql.exec("INSERT OR IGNORE INTO ai_usage_start (id, at) VALUES (1, ?)", now);
  }

  recordAiUsage({ day, feature, model, refused, uncosted, input, output, usd }) {
    this.sql.exec(`INSERT INTO ai_usage (day, feature, model, calls, refused, uncosted, input, output, usd) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
ON CONFLICT(day, feature, model) DO UPDATE SET calls = calls + 1, refused = refused + excluded.refused, uncosted = uncosted + excluded.uncosted,
input = input + excluded.input, output = output + excluded.output, usd = usd + excluded.usd`,
    day, feature, model, refused, uncosted, input, output, usd);
  }

  aiUsage() {
    return {
      startedAt: Number(this.sql.exec("SELECT at FROM ai_usage_start WHERE id = 1").toArray()[0].at),
      rows: this.sql.exec("SELECT day, feature, model, calls, refused, uncosted, input, output, usd FROM ai_usage ORDER BY day, feature, model").toArray()
        .map((row) => ({ ...row })),
    };
  }
}

// Model calls the Guild's saved work shows for the last 30 days. Used until a day has been
// tracked. A claim keeps only some of its grades, so this is a floor, not a full count.
export function pastCalls(claims, now = Date.now()) {
  const start = now - 30 * DAY;
  const inside = (at) => Number.isFinite(at) && at >= start && at <= now;
  let grades = 0;
  let seconds = 0;
  let reportedUSD = 0;
  let first = now;
  for (const claim of claims) {
    const at = claim.submittedAt || claim.reviewedAt || 0;
    if (at > 0) first = Math.min(first, at);
    if (inside(at) && [claim.grade, claim.proof?.writeupGrade].some((grade) => grade?.source === "model")) grades += 1;
    grades += (claim.gradeHistory || []).filter((grade) => grade?.source === "model" && inside(grade.at)).length;
    if (claim.autoReview?.second && inside(claim.autoReview.at)) seconds += 1;
    const nexus = claim.nexusReview;
    if (nexus?.state === "complete" && inside(nexus.at) && Number.isFinite(nexus.costUSD)) reportedUSD += nexus.costUSD;
  }
  return { calls: grades + seconds, reportedUSD, days: Math.min(30, Math.max(1, (now - first) / DAY)) };
}

const FIELDS = ["calls", "refused", "uncosted", "input", "output", "usd"];
function total(rows) {
  const sum = Object.fromEntries(FIELDS.map((key) => [key, 0]));
  for (const row of rows) for (const key of FIELDS) sum[key] += row[key];
  return sum;
}

// Projections carry the recent daily average forward. They need one full day of tracking.
export function costReport({ startedAt, rows }, now = Date.now(), past = null) {
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
  const today = Date.parse(dayOf(now));
  const month = dayOf(now).slice(0, 7);
  const monthStart = Date.parse(month + "-01");
  const date = new Date(now);
  const monthEnd = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const since = (days) => dayOf(today - (days - 1) * DAY);

  const rateFrom = Math.max(startedAt, today - (RATE_DAYS - 1) * DAY);
  const rateDays = Math.max(0, now - rateFrom) / DAY;
  const ready = now - startedAt >= DAY;
  const recent = rows.filter((row) => row.day >= since(RATE_DAYS));
  const perDay = (list, key = "usd") => (ready ? total(list)[key] / rateDays : null);
  const last30 = rows.filter((row) => row.day >= since(30));
  const thisMonth = total(rows.filter((row) => row.day.startsWith(month)));

  const groups = new Map();
  for (const row of last30) {
    const key = JSON.stringify([row.feature, row.model]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const features = [...groups.values()].map((list) => {
    const { feature, model } = list[0];
    const rate = perDay(recent.filter((row) => row.feature === feature && row.model === model));
    return { feature, label: FEATURES[feature] || "Other", model, ...total(list), next30: rate === null ? null : rate * 30 };
  }).sort((a, b) => b.usd - a.usd || b.calls - a.calls);

  const days = Array.from({ length: 30 }, (_, i) => {
    const day = since(30 - i);
    return { day, tracked: day >= dayOf(startedAt), ...total(rows.filter((row) => row.day === day)) };
  });

  const totals30 = total(last30);
  const costed = totals30.calls - totals30.refused - totals30.uncosted;
  const measured = costed >= CALLS_FOR_AVERAGE;
  const perCall = measured ? totals30.usd / costed : listCost(ASSUMED.model, ASSUMED.input, ASSUMED.output);
  // Before a full day is tracked, price the past volume instead.
  const early = !ready && past ? (past.calls * perCall + past.reportedUSD) / past.days : null;
  const daily = ready ? perDay(recent) : early;
  const known = daily !== null;
  return {
    startedAt, ready, rateDays, month,
    early: early === null ? null : { calls: past.calls, days: past.days, perCall },
    monthComplete: startedAt <= monthStart,
    monthToDate: thisMonth.usd,
    last30: totals30,
    projected: {
      month: known ? thisMonth.usd + daily * ((monthEnd - now) / DAY) : null,
      next30: known ? daily * 30 : null,
      year: known ? daily * 365 : null,
      calls30: ready ? perDay(recent, "calls") * 30 : null,
    },
    features, days,
    plan: { measured, perCall, rows: [1000, 10000, 100000].map((calls) => ({ calls, usd: calls * perCall })) },
  };
}
