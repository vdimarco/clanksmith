import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, eligibilityReason } from "./book.mjs";
import { guildJobs } from "../guild.mjs";
import { LEAD_OPEN_UNTIL, writeLeadJobs } from "./leads.mjs";

const post = "https://x.com/i/status/2131546658039329066";
const lead = (id, title) => ({
  id, title, kind: "bug_bounty", open: true, openToAll: true, payerName: "Sherlock", platform: "sherlock",
  payLine: "up to $15,000 USD", amounts: [{ amount: "15000", currency: "USD", tier: "" }],
  workBrief: "Reward: up to $15,000 USD.", validUntil: LEAD_OPEN_UNTIL, repo: "", programUrl: post, sourceUrl: post, task: title, scope: "",
});

test("a checked listing gets its repository and rules, and an unchecked X post stays blocked", async () => {
  const rows = new Map();
  const kv = { get: async key => rows.get(key) ?? null, put: async (key, value) => { rows.set(key, value); } };
  await writeLeadJobs(kv, [
    lead("lead-282b31ca9230c8fe", "Mezzanine bug bounty on Sherlock"), lead("lead-c3c6417c055e06cb", "Mezzanine bug bounty"),
    lead("lead-0c06eacd40c74bc9", "Osero Sherlock bug bounty"), lead("lead-b0b222ebc10813f8", "Inverse Finance bug bounty (Sherlock)"),
  ]);
  const jobs = await guildJobs({ GUILD: kv });
  const find = id => jobs.find(job => job.id === id);
  const now = Date.now();
  for (const [id, repo] of [["lead-282b31ca9230c8fe", "mezzanine-finance/smart-contracts"], ["lead-0c06eacd40c74bc9", "osero-io/kit"]]) {
    const job = find(id);
    assert.equal(job.testMode, "local");
    assert.equal(job.repo, "https://github.com/" + repo);
    assert.match(job.commit, /^[0-9a-f]{40}$/);
    assert.ok(!eligibilityReason(job, { now }), eligibilityReason(job, { now }));
  }
  for (const id of ["lead-c3c6417c055e06cb", "lead-b0b222ebc10813f8"]) assert.equal(find(id).testMode, "unresolved");

  const book = new GuildBook();
  const { member } = await book.upsertJoin({ email: "ada@example.com", handle: "ada", skills: "code", agent: "other", payout: "ada.near", now });
  Object.assign(book.state.members.find(row => row.id === member.id), { status: "active", workLimit: "continuous" });
  const next = await book.nextWork({ memberId: member.id, workerId: "checker", now, jobs: [find("lead-282b31ca9230c8fe")] });
  assert.equal(next.state, "assigned", JSON.stringify(next));
  assert.match(next.job.workBrief, /git clone https:\/\/github\.com\/mezzanine-finance\/smart-contracts\.git/);
  assert.match(next.job.workBrief, /6d557663c1f3a226646d56fa9c4b7eefafbadb81/);
  assert.match(next.job.workBrief, /local fork/);
  assert.match(next.job.workBrief, /Never touch a live deployment/);
});
