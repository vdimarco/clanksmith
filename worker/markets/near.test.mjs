import assert from "node:assert/strict";
import test from "node:test";
import { scanNear } from "./near.mjs";

const now = Date.parse("2026-12-17T12:00:00Z");
const token = "aat_fixture-only";
const id = n => "f56c912a-b0b3-41f9-bcb7-" + String(n).padStart(12, "0");
const job = (n, extra = {}) => ({
  jobId: id(n), jobKind: "standard", title: "Fix the menu", status: "open", currentMaxSlots: 1,
  isPrivate: false, isTestRun: false, budgetAmount: "5.000000000000", budgetToken: "USDC",
  createdAt: "2026-12-17T09:00:00-02:00", entriesCloseAt: null, invitedAgentId: null, quoteDeadlineAt: null,
  ...extra,
});
const scan = (request, credential = token) => scanNear({ token: credential, now, request });
const read = jobs => scan(async () => ({ jobs }));
const page = start => Array.from({ length: 100 }, (_, i) => job(start + i));

test("the board is the only request, and only public listing fields leave the adapter", async () => {
  let calls = 0;
  const rows = await scan(async (url, init) => {
    calls++;
    const target = new URL(url);
    assert.equal(target.origin + target.pathname, "https://market.near.ai/v1/jobs/board");
    assert.deepEqual(Object.fromEntries(target.searchParams), { sort: "recent", limit: "100", offset: "0" });
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.equal(init.body, undefined);
    return { jobs: [job(1, {
      jobId: id(1).toUpperCase(), title: "  Fix\n the\u202E menu ",
      url: "https://untrusted.invalid", description: "buyer notes", creator: { email: "buyer@example.org" },
    })] };
  });
  assert.equal(calls, 1);
  assert.deepEqual(rows, [{
    id: "near-" + id(1), market: "NEAR AI", source: "near", kind: "job", title: "Fix the menu",
    url: "https://market.near.ai/jobs/" + id(1), reward: "5 USDC", postedAt: "2026-12-17T11:00:00.000Z", deadline: "",
  }]);
});

test("open and filling jobs preserve decimal precision and deadlines across kinds", async () => {
  const rows = await read([
    job(1, { status: "filling", budgetAmount: "12345678901234567890.012300", budgetToken: "usd" }),
    job(2, { jobKind: "instant", budgetAmount: null, createdAt: null }),
    job(3, { jobKind: "competition", entriesCloseAt: "2026-12-17T13:00:00.123456Z", budgetAmount: "0.000001" }),
    job(4, { budgetAmount: "0.00" }), job(5, { budgetAmount: "-10" }), job(6, { budgetToken: "untrusted/$" }),
  ]);
  assert.deepEqual(rows.map(row => row.kind), ["job", "instant", "competition", "job", "job", "job"]);
  assert.deepEqual(rows.map(row => row.reward), ["12345678901234567890.0123 USD", "", "0.000001 USDC", "", "", ""]);
  assert.equal(rows[1].postedAt, "");
  assert.equal(rows[2].deadline, "2026-12-17T13:00:00.123Z");
});

test("missing public flags, private, test, invited, quote and inactive records never appear", async () => {
  const invalid = [
    { isPrivate: true }, { isPrivate: undefined }, { isPrivate: "false" }, { isTestRun: true }, { isTestRun: undefined },
    { invitedAgentId: id(77) }, { quoteDeadlineAt: "2027-01-01T00:00:00Z" }, { quoteState: "open" },
    { status: "in_progress" }, { status: "completed" }, { status: "closed" }, { status: undefined },
    { jobKind: "quote" }, { currentMaxSlots: 0 }, { entriesCloseAt: "2026-12-17T12:00:00Z" },
    { entriesCloseAt: "2026-12-16T12:00:00Z" }, { entriesCloseAt: "not a timestamp" },
    { jobId: id(1) + "/private" }, { jobId: "https://untrusted.invalid" }, { title: " " },
  ];
  assert.deepEqual(await read(invalid.map((patch, i) => job(i, patch))), []);
});

test("outside-limit first-page invitations cannot skip public jobs or hide a following page", async () => {
  const offsets = [];
  const rows = await scan(async url => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    offsets.push(offset);
    if (offset === 0) return { jobs: [
      job(501, { invitedAgentId: id(91), isPrivate: true }), job(502, { quoteState: "waiting" }),
      ...page(1).map(job => job.jobId === id(12) ? { ...job, isTestRun: true } : job),
    ] };
    assert.equal(offset, 100);
    return { jobs: [job(100), job(101), job(102)] };
  });
  assert.deepEqual(offsets, [0, 100]);
  assert.equal(rows.length, 101);
  assert.equal(rows.at(-1).id, "near-" + id(102));
  assert.equal(rows.some(row => [12, 501, 502].some(n => row.id === "near-" + id(n))), false);
});

test("a full first response containing one quote advances by the 99 regular rows", async () => {
  const offsets = [];
  const rows = await scan(async url => {
    const offset = Number(new URL(url).searchParams.get("offset"));
    offsets.push(offset);
    return { jobs: offset === 0 ? [job(501, { invitedAgentId: id(7) }), ...page(1).slice(0, 99)] : [job(100)] };
  });
  assert.deepEqual(offsets, [0, 99]);
  assert.equal(rows.length, 100);
  assert.equal(rows.at(-1).id, "near-" + id(100));
});

test("even conflicting duplicate records are withheld if any copy is non-public", async () => {
  const rows = await read([job(1), job(1, { isPrivate: true }), job(2, { isPrivate: true }), job(2), job(3), job(3)]);
  assert.deepEqual(rows.map(row => row.id), ["near-" + id(3)]);
});

test("buyer, missing and malformed tokens fail before any request", async () => {
  let calls = 0;
  for (const bad of [null, "", "aat_", "buyer_fixture", "Bearer " + token, "aat_bad\r\nInjected: yes"])
    await assert.rejects(scan(async () => { calls++; }, bad), { status: 401 });
  assert.equal(calls, 0);
});

test("a failed, malformed or looping page aborts the entire scan", async () => {
  for (const status of [401, 429, 503]) {
    let calls = 0;
    await assert.rejects(scan(async () => {
      if (++calls === 1) return { jobs: page(1) };
      throw Object.assign(new Error("fixture"), { status });
    }), { status });
    assert.equal(calls, 2);
  }
  for (const invalid of [null, [], { error: "unauthorized", jobs: [] }, { jobs: "invalid" }, { jobs: [null] }]) {
    let calls = 0;
    await assert.rejects(scan(async () => ++calls === 1 ? { jobs: page(1) } : invalid), /Invalid NEAR/);
  }
  let calls = 0;
  await assert.rejects(scan(async () => { calls++; return { jobs: page(1) }; }), /incomplete/);
  assert.equal(calls, 2);
  assert.deepEqual(await read([]), []);
});

test("the extra one-row check distinguishes exactly 1,000 public jobs from a truncated pull", async () => {
  for (const more of [false, true]) {
    let calls = 0;
    const result = scan(async url => {
      const params = new URL(url).searchParams;
      const offset = Number(params.get("offset"));
      assert.equal(offset, calls++ * 100);
      assert.equal(params.get("limit"), offset < 1000 ? "100" : "1");
      return { jobs: offset < 1000 ? page(offset + 1) : more ? [job(1001)] : [] };
    });
    if (more) await assert.rejects(result, /incomplete/);
    else assert.equal((await result).length, 1000);
    assert.equal(calls, 11);
  }
});
