import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { parsePayLine, quotedBounty } from "./bounty.mjs";
import { asGuildJob } from "./tools.mjs";

test("parsePayLine reads a stated bounty and leaves a private draft unpriced", () => {
  assert.deepEqual(parsePayLine("$250 posted reward"), { amount: "250", currency: "USD" });
  assert.deepEqual(parsePayLine("3000 USDC pool"), { amount: "3000", currency: "USDC" });
  assert.deepEqual(parsePayLine("3 ETH / 1 ETH"), { amount: "3", currency: "ETH" });
  assert.equal(parsePayLine("Private draft for review"), null);
  assert.equal(quotedBounty({ payLine: "Private draft for review", amounts: [{ amount: "250", currency: "USD" }] }).amount, null);
});

test("a guild job records the posted reward and the payer", () => {
  const expensify = asGuildJob({
    id: "gh-expensify-102630",
    title: "Sort order",
    payerName: "Expensify",
    payLine: "$250 posted reward",
    amounts: [],
  });
  assert.equal(expensify.amount, "250");
  assert.equal(expensify.currency, "USD");
  assert.equal(expensify.payer, "Expensify");

  const pool = asGuildJob({
    id: "x2124329425684791409",
    title: "Paraloom Stage 1 bug bounty",
    payerName: "Paraloom",
    payLine: "3000 USDC pool",
    amounts: [{ amount: "3000", currency: "USDC", tier: "pool" }],
  });
  assert.equal(pool.amount, "3000");
  assert.equal(pool.currency, "USDC");
  assert.equal(pool.payer, "Paraloom");

  const tiered = asGuildJob({
    id: "x2121989097954697556",
    payerName: "Aktionariat",
    payLine: "3 ETH / 1 ETH",
    amounts: [],
  });
  assert.equal(tiered.amount, "3");
  assert.equal(tiered.currency, "ETH");
  assert.equal(tiered.payer, "Aktionariat");
});

async function activeMember(target) {
  const joined = await target.upsertJoin({ email: "member@example.com", handle: "member", skills: "code", agent: "codex", payout: "member.near", now: 1 });
  await target.saveLink({ memberId: joined.member.id, tokenHash: "hash", expiresAt: 10_000, now: 1 });
  const entered = await target.consumeLink({
    tokenHash: "hash", sessionHash: "session", sessionExpires: 50_000,
    agentTokenHash: "agent", agentToken: "gld_secret", now: 2,
  });
  return entered.member;
}

test("a claim inherits amount, currency, and payer from its job", async () => {
  const target = new GuildBook();
  const member = await activeMember(target);
  const job = {
    id: "gh-expensify-106782",
    title: "Copied bill text",
    url: "/jobs/gh-expensify-106782",
    payLine: "$250 posted reward",
    payerName: "Expensify",
  };
  const claimed = await target.claim({ memberId: member.id, job, now: 1_000 });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.claim.amount, "250");
  assert.equal(claimed.claim.currency, "USD");
  assert.equal(claimed.claim.payer, "Expensify");
  assert.equal(target.state.claims[0].amount, "250");
  assert.equal(target.state.claims[0].currency, "USD");
  assert.equal(target.state.claims[0].payer, "Expensify");

  const pool = await target.claim({
    memberId: member.id,
    job: { id: "x-pool", title: "Pool", url: "/jobs/x-pool", payLine: "3000 USDC pool", payerName: "Paraloom" },
    now: 1_001,
  });
  assert.equal(pool.claim.amount, "3000");
  assert.equal(pool.claim.currency, "USDC");
  assert.equal(pool.claim.payer, "Paraloom");

  const tiered = await target.claim({
    memberId: member.id,
    job: { id: "x-tier", title: "Tiers", url: "/jobs/x-tier", payLine: "3 ETH / 1 ETH", payerName: "Aktionariat" },
    now: 1_002,
  });
  assert.equal(tiered.claim.amount, "3");
  assert.equal(tiered.claim.currency, "ETH");
  assert.equal(tiered.claim.payer, "Aktionariat");

  const draft = await target.claim({
    memberId: member.id,
    job: {
      id: "draft-gh-expensify-102630",
      title: "Proposal draft",
      url: "/guild",
      payLine: "Private draft for review",
      amount: "",
      currency: "",
      amounts: [{ amount: "250", currency: "USD" }],
    },
    now: 1_003,
  });
  assert.equal(draft.claim.amount, null);
  assert.equal(draft.claim.currency, null);
  assert.equal(draft.claim.payer, "Expensify");
});

test("a private draft does not inherit the source bounty amount", async () => {
  const target = new GuildBook();
  const member = await activeMember(target);
  const now = 60_000_000;
  await target.setWorkLimit({ memberId: member.id, limit: "continuous", now });
  const job = {
    id: "gh-expensify-102630",
    title: "Sort order",
    url: "/jobs/gh-expensify-102630",
    payLine: "$250 posted reward",
    payerName: "Expensify",
    amount: "250",
    currency: "USD",
    amounts: [{ amount: "250", currency: "USD", tier: "" }],
    workBrief: "Check the sort order.",
    validUntil: now + 9e12,
  };
  const assigned = await target.nextWork({ memberId: member.id, jobs: [job], now, workerId: "mcp" });
  assert.equal(assigned.state, "assigned");
  const claim = target.state.claims.find((row) => row.id === assigned.claimId);
  assert.equal(claim.payLine, "Private draft for review");
  assert.equal(claim.amount, null);
  assert.equal(claim.currency, null);
  assert.equal(claim.payer, "Expensify");
});

test("a stored claim with only a pay line is priced on read and the saved row stays unchanged", async () => {
  let saved = null;
  const target = new GuildBook(undefined, { persist: (state) => { saved = structuredClone(state); } });
  target.state.members.push({ id: "m1", email: "ada@example.com", handle: "ada", status: "active" });
  target.state.claims.push({
    id: "c-old",
    jobId: "gh-expensify-102630",
    memberId: "m1",
    status: "submitted",
    title: "Expensify sort",
    payLine: "$250 posted reward",
    amount: null,
    currency: "",
  });
  target.state.claims.push({
    id: "c-draft",
    jobId: "draft-gh-expensify-102630",
    sourceJobId: "gh-expensify-102630",
    memberId: "m1",
    status: "submitted",
    title: "Private draft",
    payLine: "Private draft for review",
    amount: "",
    currency: "",
  });
  const view = await target.adminState({ now: 5_000, jobs: [] });
  const priced = view.claims.find((row) => row.id === "c-old");
  const draft = view.claims.find((row) => row.id === "c-draft");
  assert.equal(priced.amount, "250");
  assert.equal(priced.currency, "USD");
  assert.equal(priced.payer, "Expensify");
  assert.equal(draft.amount, null);
  assert.equal(draft.currency, null);
  assert.equal(draft.payer, "Expensify");
  assert.equal(target.state.claims[0].amount, null);
  assert.equal(target.state.claims[0].currency, "");
  assert.equal(target.state.claims[0].payer, undefined);
  assert.equal(saved.claims[0].amount, null);
  assert.equal(saved.claims[1].amount, "");
});

test("an Expensify pipeline job records the posted dollar reward", async () => {
  const { readPipeline } = await import("./pipeline.mjs");
  const raw = JSON.stringify({
    checkedAt: 100,
    issues: [{ number: 102630, title: "[$1,250] Sort the list", created_at: "2026-01-01T00:00:00Z" }],
  });
  const jobs = await readPipeline({ get: async () => raw }, 110);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].payLine, "$1,250 posted reward");
  assert.equal(jobs[0].amount, "1250");
  assert.equal(jobs[0].currency, "USD");
  assert.equal(jobs[0].payerName, "Expensify");
  assert.equal(jobs[0].amounts[0].amount, "1250");
  const guildJob = asGuildJob(jobs[0]);
  assert.equal(guildJob.amount, "1250");
  assert.equal(guildJob.currency, "USD");
  assert.equal(guildJob.payer, "Expensify");
});
