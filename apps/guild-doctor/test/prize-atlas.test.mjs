import assert from "node:assert/strict";
import test from "node:test";
import { planUrl, readPrizeAtlas } from "../src/prize-atlas.js";

const board = "http://127.0.0.1:8792/";
const scrolls = "http://127.0.0.1:8791/";
const rule = board + "rule30.html";
const plans = entries => ({ revision: 3, entries, custom: [] });
const load = state => readPrizeAtlas({ request: async () => Response.json(state) });

test("only fixed plans and the board produce navigation links", () => {
  assert.equal(planUrl("board"), board + "#board");
  assert.equal(planUrl("first-letters"), board + "#plan/first-letters");
  assert.equal(planUrl("rule30-periodicity"), board + "#plan/rule30-periodicity");
  for (const id of ["constructor", "__proto__", "", null, ["board"], "first-letters/../../", "https://example.test/"])
    assert.equal(planUrl(id), "");
});

test("one credential-free loopback read returns only the two selected plans and display fields", async () => {
  const state = plans({
    "rule30-periodicity": { title: "Ignored", summary: "Sample", milestones: [{ text: "Step", done: true, extra: 4 }] },
    other: { summary: "Unrelated" },
    "first-letters": {
      id: "other", title: "Untrusted", goal: "Goal", summary: "Decision", next: "Follow-up", reviewed: "2026-10-04",
      notes: "Ignored", progress: [{ date: "2026-10-03", title: "Update", text: "Example", url: scrolls + "trial-2/", extra: 3 }],
    },
  });
  state.custom.push({ id: "other", title: "Ignored" });
  let calls = 0;
  const result = await readPrizeAtlas({ request: async (url, options) => {
    calls++;
    assert.equal(url, board + "api/state");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.cache, "no-store");
    assert.equal(options.body, undefined);
    assert.equal(options.headers, undefined);
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(state);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { status: "connected", revision: 3, projects: [
    { id: "first-letters", title: "Vesuvius Challenge", goal: "Goal", summary: "Decision", next: "Follow-up",
      reviewed: "2026-10-04", milestones: [], progress: [{ title: "Update", date: "2026-10-03", text: "Example" }],
      report: scrolls + "trial-2/" },
    { id: "rule30-periodicity", title: "Rule 30", goal: "", summary: "Sample", next: "", reviewed: "",
      milestones: [{ text: "Step", done: true }], progress: [], report: "" },
  ] });
  assert.deepEqual(await load({ revision: 0, entries: {}, custom: [] }), { status: "connected", revision: 0, projects: [] });
});

test("sorts newest first, respects same-day order and finds the newest eligible report independently", async () => {
  const progress = [
    { date: "2026-01-01", title: "Older", url: rule + "#older" },
    { date: "2026-04-01", title: "Latest", url: "https://example.test/" },
    { date: "2026-03-01", title: "Third" },
    { date: "2026-04-01", title: "Second" },
    { date: "2026-02-01", title: "Report", url: rule + "#trial-2" },
  ];
  const result = await load(plans({ "rule30-periodicity": { progress } }));
  assert.equal(result.projects.length, 1);
  assert.deepEqual(result.projects[0].progress.map(p => p.title), ["Latest", "Second", "Third"]);
  assert.equal(result.projects[0].report, rule + "#trial-2");
});

test("report links are scoped to one local origin and exact project path", async () => {
  const check = async (url, expectedScroll = "", expectedRule = "") => {
    const entry = { progress: [{ url, date: "2026-01-02" }] };
    const { projects } = await load(plans({ "first-letters": entry, "rule30-periodicity": entry }));
    assert.deepEqual(projects.map(p => p.report), [expectedScroll, expectedRule]);
  };
  await check(scrolls, scrolls);
  await check(scrolls + "test-1/", scrolls + "test-1/");
  await check(rule, "", rule);
  await check(rule + "#step-one", "", rule + "#step-one");
  for (const url of [null, {}, "file:///tmp/test", "http://localhost:8791/", "http://127.0.0.1:8791@example.test/",
    scrolls + "../", scrolls + "a/b/", scrolls + "%2e/", scrolls + "x?y/", scrolls + "a/#ref", scrolls + "a--b/",
    rule + "?a", rule + "#", rule + "#../target", rule + "#A", rule + "#test\n", board + "other.html"]) await check(url);
});

test("bounds text and milestones, ignores unsupported field types and clears invalid dates", async () => {
  const long = "a".repeat(5000);
  const entry = {
    reviewed: "2026-02-30", summary: long, goal: 12, next: " A\u202eB\n C ",
    milestones: Array.from({ length: 30 }, () => ({ text: long, done: "false" })),
    progress: [null, { title: long, text: long, date: "invalid" }],
  };
  const { projects: [row] } = await load(plans({ "first-letters": entry }));
  assert.equal(row.summary.length, 1800);
  assert.equal(row.goal, "");
  assert.equal(row.next, "A B C");
  assert.equal(row.reviewed, "");
  assert.equal(row.milestones.length, 24);
  assert.equal(row.milestones[0].text.length, 360);
  assert.equal(row.milestones[0].done, false);
  assert.equal(row.progress[0].title.length, 120);
  assert.equal(row.progress[0].text.length, 1200);
  assert.equal(row.progress[0].date, "");
});

test("unreachable service, bad responses and malformed records never expose error details", async () => {
  const offline = { status: "offline", revision: null, projects: [] };
  const invalid = { ...offline, status: "invalid" };
  for (const request of [
    async () => { throw new Error("opaque detail"); },
    async () => Response.redirect("https://example.test"),
    async () => new Response("opaque detail", { status: 500 }),
  ]) assert.deepEqual(await readPrizeAtlas({ request }), offline);
  assert.deepEqual(await readPrizeAtlas({ request: async () => new Response("not JSON") }), invalid);
  for (const value of [null, [], { revision: 1 }, { revision: 0, entries: [] }, { revision: -1, entries: {} },
    { revision: 1.1, entries: {} }, { revision: "1", entries: {} }, plans({ "first-letters": null })])
    assert.deepEqual(await load(value), invalid);
});

test("enforces the byte budget on both declared length and actual streamed bytes", async () => {
  const body = JSON.stringify(plans({}));
  const request = async () => new Response(body, { headers: { "content-length": String(3 * 1024 * 1024) } });
  assert.equal((await readPrizeAtlas({ request })).status, "invalid");
  let canceled = false;
  const data = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(2 * 1024 * 1024).fill(32));
      controller.enqueue(new TextEncoder().encode(body));
    },
    cancel() { canceled = true; },
  });
  const result = await readPrizeAtlas({ request: async () => new Response(data) });
  assert.equal(result.status, "invalid");
  assert.equal(canceled, true);
});
