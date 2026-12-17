import test from "node:test";
import assert from "node:assert/strict";
import { runReview } from "./run.mjs";

const settings = { token: "ghr_" + "a".repeat(64), key: "fixture-provider", project: "proj_fixture", model: "gpt-6.2-sol" };
const row = { id: "first", lease: "example", sourceJobId: "gh-expensify-99", title: "A fixture", returned: false,
  brief: "Propose a local check for navigation.", text: "The Back button should return to the previous tab using a local fixture." };
const verdict = { action: "accept", note: "The plan identifies a clear navigation check for the local fixture.",
  briefQuote: "local check", draftQuote: "the previous tab" };

function simulated(queue, opts = {}) {
  const calls = [];
  let saved;
  async function request(url, init) {
    assert.equal(init.redirect, "error");
    if (url === "https://api.openai.com/v1/models") {
      assert.equal(init.headers.Authorization, "Bearer " + settings.key);
      calls.push("catalog");
      return Response.json({ data: [{ id: settings.model }] });
    }
    if (url === "https://api.openai.com/v1/responses") {
      calls.push("model");
      assert.equal(init.headers.Authorization, "Bearer " + settings.key);
      assert.ok(!init.body.includes(settings.token));
      if (opts.failed) throw new Error("Unavailable");
      return Response.json({ status: "completed", output: [{ type: "message", role: "assistant",
        content: [{ type: "output_text", text: JSON.stringify(verdict) }] }] });
    }
    assert.equal(url, "https://clanksmith.com/guild/hourly-review");
    assert.equal(init.headers.Authorization, "Bearer " + settings.token);
    const body = JSON.parse(init.body);
    calls.push(body.op);
    if (body.op === "inspect") return Response.json({ ok: true, eligible: queue.length, held: 1, protected: 9 });
    if (body.op === "reserve") return Response.json({ ok: true, row: queue.shift() });
    if (body.op === "commit") {
      assert.deepEqual(Object.keys(body).sort(), ["action", "id", "lease", "note", "op"]);
      saved = { ok: true, action: body.action, note: body.note, ledgerClear: !opts.paid,
        status: { accept: "accepted", hold: "submitted", reject: "rejected" }[body.action] };
      if (opts.lost) throw new Error("Lost response");
    }
    return Response.json(saved);
  }
  return { calls, request };
}

test("readiness does not reserve a draft or request a generation", async () => {
  const { request, calls } = simulated([row]);
  assert.equal((await runReview({ ...settings, request })).eligible, 1);
  assert.deepEqual(calls, ["inspect", "catalog"]);
  const empty = simulated([]);
  assert.equal((await runReview({ ...settings, mode: "active", request: empty.request })).verified, 0);
  assert.deepEqual(empty.calls, ["inspect"]);
});

test("a lost commit response reads the receipt once without retrying the model", async () => {
  const { request, calls } = simulated([row], { lost: true });
  const result = await runReview({ ...settings, mode: "active", request });
  assert.equal(result.accept, 1);
  assert.equal(result.verified, 1);
  assert.deepEqual(calls, ["inspect", "catalog", "reserve", "model", "commit", "receipt"]);
  await assert.rejects(runReview({ ...settings, mode: "active", request: simulated([row], { paid: true }).request }), /receipt/);
});

test("provider failure stops after a single held review", async () => {
  const { request, calls } = simulated([row, row], { failed: true });
  const result = await runReview({ ...settings, mode: "active", request });
  assert.deepEqual([result.blocked, result.hold, result.accept], [1, 1, 0]);
  assert.equal(calls.filter(c => c === "model").length, 1);
});

test("expired returns and unverifiable math never reach the model", async () => {
  const { request, calls } = simulated([{ ...row, returned: true, expired: true },
    { ...row, id: "second", mathType: "proof", sourceJobId: "math-proof-double-add" }]);
  const counts = await runReview({ ...settings, mode: "active", request });
  assert.equal(counts.reject, 1);
  assert.equal(counts.hold, 1);
  assert.ok(!calls.includes("model"));
});

test("request volume is bounded even when the queue grows", async () => {
  const { request, calls } = simulated(Array.from({ length: 10 }, (_, i) => ({ ...row, id: String(i) })));
  const counts = await runReview({ ...settings, mode: "active", request });
  assert.equal(counts.verified, 8);
  assert.equal(calls.filter(c => c === "model").length, 8);
});
