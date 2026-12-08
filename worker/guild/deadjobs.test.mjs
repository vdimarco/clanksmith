import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { githubDecision, issueTarget, planDeadJobs } from "./deadjobs.mjs";

function response(status, body, remaining = "40") {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => name.toLowerCase() === "x-ratelimit-remaining" ? remaining : null },
    json: async () => body,
  };
}

async function member(book, email) {
  const joined = await book.upsertJoin({ email, handle: email.split("@")[0], now: 1_000 });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "link-" + email, expiresAt: 50_000, now: 1_000 });
  await book.consumeLink({
    tokenHash: "link-" + email,
    sessionHash: "session-" + email,
    sessionExpires: 100_000,
    agentTokenHash: "agent-" + email,
    agentToken: "gld_test",
    now: 2_000,
  });
  return joined.member.id;
}

test("github decisions close a shut issue or a removed bounty label", () => {
  assert.equal(githubDecision({ state: "closed", labels: [{ name: "Help Wanted" }] }).reason, "github_closed");
  assert.equal(githubDecision({ state: "open", labels: [{ name: "External" }] }).reason, "bounty_label");
  assert.equal(githubDecision({ state: "open", labels: ["Help Wanted"] }).close, false);
  assert.equal(issueTarget({ id: "gh-expensify-91935" }).number, "91935");
  assert.equal(issueTarget({ id: "x2121989097954697556", sourceUrl: "https://github.com/aktionariat/contracts" }), null);
});

test("the sweep closes a dead issue or a passed deadline, releases the claim, and tells my_status", async () => {
  const book = new GuildBook();
  const holder = await member(book, "holder@example.com");
  const now = 10_000_000;
  const issue = { id: "gh-expensify-91935", title: "Sort order", url: "/jobs/gh-expensify-91935", payLine: "250", amount: "250", currency: "USD" };
  const openIssue = { id: "gh-expensify-70080", title: "Scroll", url: "/jobs/gh-expensify-70080", payLine: "250", amount: "250", currency: "USD" };
  const claimed = await book.claim({ memberId: holder, job: issue, now });
  await book.claim({ memberId: holder, job: openIssue, now: now + 1 });
  const queued = await book.commission({
    briefId: "ui-91935",
    agreement: "https://example.com/agreement",
    amount: "50",
    currency: "USD",
    expiresAt: now - 1000,
    now: now - 5000,
    memberId: holder,
  });
  await book.claim({
    memberId: holder,
    job: { id: queued.id, title: "Agreed fee", url: "/guild", payLine: "50 USD", amount: "50", currency: "USD" },
    now: now + 2,
  });
  const calls = [];
  const kv = new Map();
  const store = {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, value); },
  };
  const fetchImpl = async (url, init) => {
    calls.push({ url, authorization: init.headers.Authorization || "" });
    if (url.endsWith("/91935")) return response(200, { state: "closed", labels: [{ name: "Help Wanted" }] });
    if (url.endsWith("/70080")) return response(200, { state: "open", labels: [{ name: "Help Wanted" }, { name: "External" }] });
    return response(404, { message: "Not Found" });
  };
  const watch = await book.watchJobs();
  const closed = await planDeadJobs({
    jobs: [issue, openIssue],
    watch,
    kv: store,
    fetchImpl,
    env: { GITHUB_TOKEN: "github-test-token" },
    now,
  });
  assert.equal(calls.length <= 6, true);
  assert.equal(calls[0].authorization, "Bearer github-test-token");
  assert.ok(closed.some((row) => row.id === "gh-expensify-91935" && row.reason === "github_closed"));
  assert.equal(closed.some((row) => row.id === "gh-expensify-70080"), false);
  assert.ok(closed.some((row) => row.reason === "deadline"));
  const again = await planDeadJobs({ jobs: [issue, openIssue], watch, kv: store, fetchImpl, env: { GITHUB_TOKEN: "github-test-token" }, now: now + 1000 });
  assert.equal(calls.length, 2);
  assert.ok(again.some((row) => row.id === "gh-expensify-91935"));
  const result = await book.closeDeadJobs({ closed, now });
  assert.equal(result.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === claimed.claim.id).status, "released");
  const status = await book.agentView({ memberId: holder, jobs: [], now: now + 1 });
  assert.match(status.released.map((row) => row.message).join(" "), /GitHub issue is closed/);
  assert.match(status.released.map((row) => row.message).join(" "), /deadline passed/);
  assert.equal(status.released.join(" ").includes("\u2014") || status.directive.includes("\u2013"), false);
  const retry = await book.claim({ memberId: holder, job: issue, now: now + 2 });
  assert.equal(retry.ok, false);
  const limited = [];
  await planDeadJobs({
    jobs: Array.from({ length: 10 }, (_, n) => ({ id: "gh-expensify-" + (80000 + n) })),
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      limited.push(url);
      return response(200, { state: "open", labels: [{ name: "Help Wanted" }] }, "3");
    },
    now,
  });
  assert.equal(limited.length, 1);
});
