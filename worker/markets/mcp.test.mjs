import assert from "node:assert/strict";
import test from "node:test";
import { handleMcp } from "../../mcp/http.mjs";

const name = "search_market_jobs";

async function rpc(options, method, params = {}) {
  const request = new Request("https://clanksmith.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-payout-address": "private.near",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const response = await handleMcp(request, options);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.error, undefined);
  return body.result;
}

test("only servers with market search advertise the read-only tool", async () => {
  const plain = await rpc({}, "tools/list");
  assert.ok(!plain.tools.some(tool => tool.name === name));
  const hosted = await rpc({ searchMarkets: () => ({ jobs: [] }) }, "tools/list");
  const tool = hosted.tools.find(tool => tool.name === name);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.match(tool.description, /untrusted/);
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ["page", "q", "source"]);
  assert.equal(tool.inputSchema.additionalProperties, false);
});

test("market search returns the public feed without forwarding payout or dispatching work", async () => {
  const args = { q: "docs", source: "near", page: 1 };
  const feed = {
    jobs: [{
      id: "near-123", source: "near", market: "NEAR AI", title: "Update docs",
      url: "https://market.near.ai/jobs/123", kind: "job", reward: "1 NEAR",
      postedAt: "2026-12-16T00:00:00Z", deadline: "",
    }],
    total: 1, pageSize: 25, ...args, markets: [{ source: "near", market: "NEAR AI", count: 1 }], feeds: [],
  };
  const searches = [], dispatches = [];
  const result = await rpc({
    searchMarkets: async (...values) => { searches.push(values); return feed; },
    dispatch: (...values) => dispatches.push(values),
  }, "tools/call", { name, arguments: args });
  assert.deepEqual(searches, [[args]]);
  assert.deepEqual(dispatches, []);
  assert.deepEqual(JSON.parse(result.content[0].text), feed);
  assert.doesNotMatch(JSON.stringify(result), /private\.near/);
});

test("invalid filters, payout fields and submission fields never reach either callback", async () => {
  const calls = [];
  const record = (...values) => calls.push(values);
  for (const args of [
    { q: "a".repeat(101) }, { source: "near/jobs" }, { page: 0 }, { page: 1.5 },
    { payout_address: "private.near" }, { job_id: "near-123", text: "submit" },
  ]) {
    const result = await rpc({ searchMarkets: record, dispatch: record }, "tools/call", { name, arguments: args });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(calls, []);
});
