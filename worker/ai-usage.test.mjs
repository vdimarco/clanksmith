import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { AiUsage, costReport, pastCalls, recordAi, usageRow } from "./ai-usage.mjs";
import { gradeWriteup } from "./guild/grade.mjs";
import { assessNexus } from "./guild/nexus.mjs";
import { usd } from "./guild/costs-page.mjs";
import { GuildBook } from "./guild/book.mjs";
import { handleGuild } from "./guild.mjs";
import { composeReply } from "./x/compose.mjs";

const DAY = 86400000;
const HAIKU = "anthropic/claude-haiku-5.5";
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, actual + " is not " + expected);

function database() {
  const db = new DatabaseSync(":memory:");
  return { exec(query, ...args) {
    const rows = db.prepare(query).all(...args);
    return { toArray: () => rows };
  } };
}
const usage = (startedAt) => new AiUsage(database(), startedAt);
const reply = (content, tokens, status = 200) => async () => Response.json(
  { choices: [{ finish_reason: "stop", message: { content } }], usage: tokens }, { status });

test("cost comes from the provider, then the list price, and is never guessed", () => {
  const tokens = { prompt_tokens: 1000000, completion_tokens: 1000000 };
  near(usageRow({ feature: "grade", model: HAIKU, usage: tokens }).usd, 0.6);
  near(usageRow({ feature: "grade", model: HAIKU, usage: { ...tokens, cost: 0.25 } }).usd, 0.25);
  for (const call of [{ model: "new/model", usage: tokens }, { model: HAIKU }, { model: HAIKU, outcome: "unknown" },
    { model: "constructor", usage: tokens }]) {
    const row = usageRow({ feature: "grade", ...call });
    assert.equal(row.usd, 0);
    assert.equal(row.uncosted, 1);
  }
  const refused = usageRow({ feature: "grade", model: HAIKU, outcome: "refused" });
  assert.deepEqual([refused.refused, refused.uncosted, refused.usd], [1, 0, 0]);
});

test("each kind of call is counted without storing any text", async () => {
  const AI_USAGE = usage();
  const env = { AI_USAGE, HERMES_API_KEY: "test-key", GUILD_NEXUS_KEY: "nexus-key" };
  const tokens = { prompt_tokens: 1000, completion_tokens: 200 };
  const graded = JSON.stringify({ score: 80, rationale: "Covers the request.", flags: [] });
  await composeReply({ event: { text: "hello private-text", username: "ada" }, reason: "default", template: "Hi.",
    env, fetchImpl: reply("Hey. What do you want done?", tokens) });
  await gradeWriteup("private-text draft", env, reply(graded, tokens));
  await gradeWriteup("private-text draft", env, reply(graded, tokens), { model: HAIKU, nousOnly: true });
  await gradeWriteup("private-text draft", env, reply("", undefined, 503), { model: HAIKU, nousOnly: true });
  await gradeWriteup("private-text draft", env, async () => { throw Object.assign(new Error("slow"), { name: "TimeoutError" }); }, { model: HAIKU });
  await assert.rejects(assessNexus({ brief: "A brief", draft: "private-text draft" }, env,
    async () => Response.json({ model: "accounts/fireworks/models/x", usage: { cost: 0.003 }, choices: [] })));
  await gradeWriteup("private-text draft", { AI_USAGE, AI: { run: async () => ({ response: graded, usage: tokens }) } });

  const { rows } = AI_USAGE.aiUsage();
  const row = (feature, model = HAIKU) => rows.find((item) => item.feature === feature && item.model === model);
  assert.equal(row("x_reply").calls, 1);
  near(row("x_reply").usd, 0.0002);
  assert.equal(row("grade").calls, 1);
  assert.deepEqual([row("second_grade").calls, row("second_grade").refused, row("second_grade").uncosted], [3, 1, 1]);
  near(row("nexus", "accounts/fireworks/models/x").usd, 0.003);
  near(row("grade", "@cf/openai/gpt-oss-120b").usd, 0.0005);
  assert.equal(JSON.stringify(rows).includes("private-text"), false);
});

test("a counting failure never changes the reply", async () => {
  const env = { HERMES_API_KEY: "test-key", AI_USAGE: { recordAiUsage() { throw new Error("storage down"); } } };
  const result = await composeReply({ event: { text: "hello", username: "ada" }, reason: "default", template: "Hi.",
    env, fetchImpl: reply("Hey. What do you want done?", {}) });
  assert.equal(result.source, "llm");
  await recordAi({}, { feature: "grade", model: HAIKU });
});

test("projections use the recent daily average and wait for a full day", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  const row = (day, dollars, calls = 10) => ({ day, feature: "grade", model: HAIKU, calls, refused: 0, uncosted: 0, input: 1, output: 1, usd: dollars });
  const early = costReport({ startedAt: now - DAY / 2, rows: [row("2026-12-21", 1)] }, now);
  assert.deepEqual(early.projected, { month: null, next30: null, year: null, calls30: null });
  assert.equal(early.features[0].next30, null);

  // Two and a half days of tracking cost $5, so $2 a day. 10.5 days of December remain.
  const started = Date.parse("2026-12-19T00:00:00Z");
  const report = costReport({ startedAt: started, rows: [row("2026-12-19", 2), row("2026-12-20", 2), row("2026-12-21", 1)] }, now);
  near(report.projected.next30, 60);
  near(report.projected.month, 5 + 21);
  near(report.projected.year, 730);
  near(report.features[0].next30, 60);
  assert.equal(report.monthComplete, false);
  assert.equal(report.days.filter((day) => day.tracked).length, 3);
  assert.equal(report.plan.measured, true);
  near(report.plan.rows[0].usd, 1000 * 5 / 30);

  // Only the last seven days set the rate. Quiet days count as zero.
  const old = costReport({ startedAt: now - 60 * DAY, rows: [row("2026-11-25", 900), row("2026-12-20", 6.5)] }, now);
  near(old.projected.next30, 30);
  assert.equal(old.monthComplete, true);
  near(old.monthToDate, 6.5);
  near(old.last30.usd, 906.5);
});

test("the first day shows an estimate from saved Guild work", async () => {
  const now = Date.parse("2026-12-19T12:00:00Z");
  const model = { source: "model", score: 80 };
  const claims = [
    { submittedAt: now - 10 * DAY, grade: model, gradeHistory: [{ ...model, at: now - 9 * DAY }, { source: "heuristic", at: now - 9 * DAY }] },
    { submittedAt: now - 2 * DAY, grade: model, autoReview: { at: now - 2 * DAY, second: { score: 70 } },
      nexusReview: { state: "complete", at: now - DAY, costUSD: 0.0078 } },
    { submittedAt: now - DAY, grade: { source: "heuristic", score: 50 } },
    { status: "open" },
  ];
  const past = pastCalls(claims, now);
  assert.deepEqual(past, { calls: 4, reportedUSD: 0.0078, days: 10 });
  assert.deepEqual(pastCalls([{ submittedAt: now - 60 * DAY, grade: model }], now), { calls: 0, reportedUSD: 0, days: 30 });
  assert.deepEqual(pastCalls([], now), { calls: 0, reportedUSD: 0, days: 1 });

  // Four calls at $0.00055 and $0.0078 reported make $0.01 over ten days.
  const report = costReport({ startedAt: now - 3600000, rows: [] }, now, past);
  near(report.projected.next30, 0.03);
  near(report.projected.year, 0.365);
  assert.equal(report.early.calls, 4);
  // Tracked figures take over after a day.
  assert.equal(costReport({ startedAt: now - 2 * DAY, rows: [] }, now, past).early, null);

  const book = new GuildBook();
  book.state.claims.push({ submittedAt: Date.now() - DAY, grade: model });
  const env = { AI_USAGE: usage(Date.now()), GUILD_BOOK: book, X_REVIEW_TOKEN: "review-secret" };
  const page = await (await handleGuild(new Request("https://clanksmith.com/guild/admin/costs", { headers: { authorization: "Bearer review-secret" } }), env)).text();
  assert.match(page, /Early estimate from the 1 model grade saved/);
  assert.doesNotMatch(page, /Not yet<\/b>/);
});

test("the grade check says whether its call was counted", async () => {
  const graded = reply(JSON.stringify({ score: 80, rationale: "Covers the request.", flags: [] }), { prompt_tokens: 900, completion_tokens: 60 });
  const check = async (AI_USAGE) => (await handleGuild(new Request("https://clanksmith.com/guild/admin/grade-check", { method: "POST",
    headers: { authorization: "Bearer review-secret" } }), { AI_USAGE, HERMES_API_KEY: "test-key", X_REVIEW_TOKEN: "review-secret", GUILD_FETCH: graded })).headers.get("location");
  assert.match(await check(usage()), /notice=grade-ok$/);
  assert.match(await check({ recordAiUsage() { throw new Error("down"); }, aiUsage: () => ({ startedAt: 1, rows: [] }) }), /notice=grade-uncounted$/);
});

test("the plan falls back to stated assumptions before there is enough data", () => {
  const report = costReport({ startedAt: Date.now(), rows: [] });
  assert.equal(report.plan.measured, false);
  near(report.plan.rows[0].usd, 0.55);
  assert.deepEqual([usd(null), usd(0), usd(0.00055), usd(0.0426), usd(1234.5)], ["Not yet", "$0.00", "$0.0006", "$0.043", "$1,234.50"]);
});

test("the costs page is for the owner only and escapes model names", async () => {
  const AI_USAGE = usage(Date.now() - 3 * DAY);
  const env = { AI_USAGE, X_REVIEW_TOKEN: "review-secret" };
  await recordAi(env, { feature: "nexus", model: "<script>x", usage: { cost: 0.5 } });
  const open = (headers = {}, method = "GET") => handleGuild(new Request("https://clanksmith.com/guild/admin/costs", { method, headers }), env);
  const login = await (await open()).text();
  assert.equal(login.includes("Projected cost"), false);
  assert.equal((await open({ authorization: "Bearer wrong" })).status, 401);
  assert.equal((await open({ authorization: "Bearer review-secret" }, "POST")).status, 405);
  const page = await open({ authorization: "Bearer review-secret" });
  const body = await page.text();
  assert.equal(page.status, 200);
  assert.match(body, /Projected cost/);
  assert.match(body, /href="\/guild\/admin\/costs" aria-current="page">AI costs/);
  assert.match(body, /&lt;script&gt;x/);
  assert.equal(body.includes("<script>x"), false);
  const data = await (await open({ authorization: "Bearer review-secret", accept: "application/json" })).json();
  assert.equal(data.last30.calls, 1);
  assert.ok(data.projected.next30 > 0);
});

test("the Guild object records usage apart from the Guild book", () => {
  const source = readFileSync(new URL("./guild/object.mjs", import.meta.url), "utf8");
  assert.match(source, /new AiUsage\(ctx\.storage\.sql\)/);
  assert.equal(source.match(/AI_USAGE: this\.usage/g).length, 2);
});
