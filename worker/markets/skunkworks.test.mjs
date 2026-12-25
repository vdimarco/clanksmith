import assert from "node:assert/strict";
import test from "node:test";
import { readMarketQueue, readMarkets, refreshMarkets } from "./feed.mjs";

const at = Date.parse("2026-12-25T13:07:00Z");
const token = "skw_agent_example";
const row = { id: "SKW-0001", title: "Pretraining data\n multipliers", status: "open", body: "private body text" };
const reply = data => ({ jsonrpc: "2.0", id: 1, result: { structuredContent: data } });

function setup(env = { SKUNKWORKS_API_KEY: token }) {
  const data = new Map(), calls = [];
  const kv = { get: k => data.get(k), put: (k, v) => data.set(k, v) };
  const run = (respond, now = at) => refreshMarkets({ GUILD: kv, ...env }, { now, fetchImpl: async (url, init) => {
    if (new URL(url).hostname !== "sknk.ai") return new Response("", { status: 503 });
    calls.push({ url, init });
    return respond();
  } });
  const view = async (now = at) => {
    const result = await readMarkets(kv, { source: "skunkworks" }, now);
    return { jobs: result.jobs, feed: result.feeds.find(f => f.id === "skunkworks") };
  };
  return { data, calls, kv, run, view };
}

test("no key means no call, and the page says that a connection is needed", async () => {
  const { calls, run, view } = setup({});
  await run(() => assert.fail("No call expected"));
  assert.equal(calls.length, 0);
  assert.equal((await view()).feed.state, "connect");
});

test("one read-only call lists open challenges without a price, a body or the key", async () => {
  const { data, calls, kv, run, view } = setup();
  await run(() => Response.json(reply({ challenges: [row, { ...row, id: "SKW-0002" },
    { ...row, id: "SKW-0003", status: "closed" }, { ...row, id: "SKW-0004", deadline: "2026-12-01T00:00:00Z" }] })));
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, "https://sknk.ai/api/mcp");
  assert.equal(init.redirect, "manual");
  assert.equal(init.headers.Authorization, "Bearer " + token);
  assert.equal(JSON.parse(init.body).params.name, "skunkworks_list_challenges");
  const { jobs, feed } = await view();
  assert.equal(feed.state, "ok");
  assert.deepEqual(jobs.map(j => j.title), ["SKW-0001 · Pretraining data multipliers", "SKW-0002 · Pretraining data multipliers"]);
  assert.ok(jobs.every(j => j.reward === "" && j.url.startsWith("https://sknk.ai/#SKW-")));
  assert.doesNotMatch(JSON.stringify([...data.values()]), /skw_agent|private body/);
  assert.deepEqual((await readMarketQueue(kv, at)).items, []);
  await run(() => assert.fail("Polled too soon"), at + 30 * 60000);
});

test("text content and event streams are read too", async () => {
  const text = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify([row]) }] } };
  const { run, view } = setup();
  await run(() => new Response("event: message\ndata: " + JSON.stringify(text) + "\n\n",
    { headers: { "content-type": "text/event-stream" } }));
  assert.equal((await view()).jobs.length, 1);
});

test("an unknown format, a tool error or a revoked key never publishes a list", async () => {
  for (const [respond, state] of [
    [() => Response.json(reply({ challenges: [{ number: 1, name: "New format" }] })), "unavailable"],
    [() => Response.json(reply({ items: [] })), "unavailable"],
    [() => Response.json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [] } }), "unavailable"],
    [() => new Response("", { status: 401 }), "connect"],
  ]) {
    const { run, view } = setup();
    await run(respond);
    const { jobs, feed } = await view();
    assert.equal(feed.state, state);
    assert.deepEqual(jobs, []);
  }
});
