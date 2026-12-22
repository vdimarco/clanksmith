import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { classifyTestMode, countLiveJobs } from "./test-mode.mjs";
import { buildGuildOverview } from "./overview.mjs";
import { submissionQuality } from "./quality.mjs";

const LOCAL = {
  id: "lead-local",
  title: "Aktionariat contracts",
  workBrief: "Review the public contracts on a local fork.",
  repo: "https://github.com/aktionariat/contracts",
  validUntil: 10_000_000_000_000,
};
const LIVE = {
  id: "lead-1inch",
  title: "1inch Web",
  workBrief: "Read the HackenProof program. Web only.",
  programUrl: "https://hackenproof.com/programs/1inch-web",
  validUntil: 10_000_000_000_000,
};
const HSUITE = {
  id: "lead-hsuite",
  title: "HSuite DualDefense",
  scope: "Targets app.testnet.hsuite.network.",
  programUrl: "https://hackenproof.com/programs/hsuite",
  workBrief: "Contest on a live testnet.",
  validUntil: 10_000_000_000_000,
};

async function member(book) {
  const joined = await book.upsertJoin({
    email: "ada@example.com", handle: "ada", skills: "code", agent: "other", payout: "ada.near", now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "h-ada", expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "h-ada", sessionHash: "s-ada", sessionExpires: 50_000,
    agentTokenHash: "a-ada", agentToken: "gld_secret", now: 2,
  });
  const person = book.member(entered.member.id);
  await book.setWorkLimit({ memberId: person.id, limit: "continuous", now: 1_000 });
  return person;
}

test("the classifier marks repos local and web, SaaS, and testnet targets live", () => {
  assert.equal(classifyTestMode(LOCAL), "local");
  assert.equal(classifyTestMode({
    title: "mobile web modal",
    repo: "https://github.com/Expensify/App",
    workBrief: "Draft an offline plan for the mobile web switch-accounts modal.",
  }), "local");
  assert.equal(classifyTestMode(LIVE), "live");
  assert.equal(classifyTestMode({ title: "NEAR Web", programUrl: "https://hackenproof.com/programs/near-web" }), "live");
  assert.equal(classifyTestMode({
    title: "Phemex bug bounty",
    programUrl: "https://hackenproof.com/programs/phemex-web-and-mobile",
  }), "live");
  assert.equal(classifyTestMode({
    title: "Beldex Privacy Token Standard audit contest",
    repo: "https://github.com/Beldex-Coin/beldex",
    programUrl: "https://hackenproof.com/audit-programs/beldex-audit-contest",
  }), "local");
  assert.equal(classifyTestMode({ title: "Toobit", scope: "Web & Mobile" }), "live");
  assert.equal(classifyTestMode(HSUITE), "live");
  assert.equal(classifyTestMode({
    title: "MyFitnessPal",
    platform: "bugcrowd",
    programUrl: "https://bugcrowd.com/engagements/myfitnesspal",
    kind: "bug_bounty",
  }), "live");
  assert.equal(classifyTestMode({
    title: "Some protocol",
    programUrl: "https://immunefi.com/bug-bounty/someprotocol",
  }), "unknown");
  assert.equal(classifyTestMode({
    title: "Live Swap API",
    programUrl: "https://audits.sherlock.xyz/bug-bounties/880",
  }), "live");
  assert.equal(classifyTestMode({
    title: "Osero SDK and Swap API",
    repo: "https://github.com/osero-io/kit",
    programUrl: "https://audits.sherlock.xyz/bug-bounties/455",
  }), "local");
  const counted = countLiveJobs([
    { ...LOCAL, open: true },
    { ...LIVE, open: true },
    { ...HSUITE, open: true },
    { title: "Closed", workBrief: "x", open: false, programUrl: "https://bugcrowd.com/engagements/old" },
  ]);
  assert.equal(counted.open, 3);
  assert.equal(counted.live, 2);
});

test("next_guild_work and list_guild_jobs skip live jobs and the admin list keeps them", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const now = 5_000_000;
  const jobs = [LIVE, LOCAL];
  const assigned = await book.nextWork({ memberId: person.id, workerId: "hourly", now, jobs });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, LOCAL.id);
  const listed = await book.agentView({ memberId: person.id, jobs, now: now + 1 });
  assert.equal(listed.jobs.some((job) => job.id === LIVE.id), false);
  assert.equal(listed.jobs.some((job) => job.id === LOCAL.id), true);
  const overview = buildGuildOverview({ members: [person], claims: [], jobs, now });
  assert.equal(overview.counts.live, 1);
  assert.equal(overview.liveTargets[0].title, "1inch Web");
  assert.equal(overview.liveTargets[0].testMode, "live");
  assert.equal(overview.counts.board, 1);
});

test("a live-only scope review is accepted, marks the job live, and is not a miss", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const now = 6_000_000;
  const unknown = {
    id: "lead-unknown",
    title: "Mystery program",
    workBrief: "Read the program page.",
    programUrl: "https://immunefi.com/bug-bounty/mystery",
    validUntil: 10_000_000_000_000,
  };
  const assigned = await book.nextWork({ memberId: person.id, workerId: "hourly", now, jobs: [unknown] });
  assert.equal(assigned.job.id, unknown.id);
  const text = "This target is live-only and has no public source. I did not test a production site. There is no repository to fork.";
  assert.equal(submissionQuality(text, { jobId: unknown.id }).scopeReview, true);
  const result = await book.finishWork({
    memberId: person.id, claimId: assigned.claimId, result: text, now: now + 1000, workerId: "hourly",
  });
  assert.equal(result.ok, true);
  assert.equal(result.released, true);
  assert.equal(result.testMode, "live");
  const claim = book.state.claims.find((row) => row.id === assigned.claimId);
  assert.equal(claim.status, "released");
  assert.equal(claim.draftMissed, undefined);
  assert.equal(person.draftStrikes, undefined);
  const again = await book.nextWork({ memberId: person.id, workerId: "hourly", now: now + 2000, jobs: [unknown, LOCAL] });
  assert.equal(again.job.id, LOCAL.id);
});

test("an x.com-only lead is unresolved and nextWork does not offer it", async () => {
  const xOnly = {
    id: "lead-zama-x",
    title: "Zama Bug Bounty",
    workBrief: "Read https://x.com/i/status/111.",
    programUrl: "https://x.com/i/status/111",
    sourceUrl: "https://twitter.com/zama/status/111",
    url: "/jobs/lead-zama-x",
    validUntil: 10_000_000_000_000,
  };
  const immuno = {
    id: "lead-immuno",
    title: "Some protocol",
    workBrief: "Read the program page.",
    programUrl: "https://immunefi.com/bug-bounty/someprotocol",
    url: "/jobs/lead-immuno",
    validUntil: 10_000_000_000_000,
  };
  assert.equal(classifyTestMode(xOnly), "unresolved");
  assert.equal(classifyTestMode({
    title: "Zama Bug Bounty",
    url: "https://x.com/i/status/111",
    programUrl: "https://x.com/i/status/111",
    sourceUrl: "https://x.com/i/status/111",
  }), "unresolved");
  assert.equal(classifyTestMode(immuno), "unknown");
  assert.equal(classifyTestMode(LOCAL), "local");
  assert.equal(classifyTestMode({
    title: "Zama",
    repo: "https://github.com/zama-ai/fhevm",
    programUrl: "https://x.com/i/status/111",
  }), "local");

  const book = new GuildBook();
  const person = await member(book);
  const now = 8_000_000;
  const skipped = await book.nextWork({ memberId: person.id, workerId: "hourly", now, jobs: [xOnly] });
  assert.equal(skipped.state, "waiting");
  assert.equal(book.state.claims.length, 0);
  assert.deepEqual(book.state.liveTargets, {});
  const assigned = await book.nextWork({ memberId: person.id, workerId: "hourly", now: now + 1, jobs: [xOnly, immuno] });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, immuno.id);
  assert.deepEqual(book.state.liveTargets, {});
});

test("a held claim on a live job is released without a miss", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const now = 7_000_000;
  const assigned = await book.nextWork({ memberId: person.id, workerId: "hourly", now, jobs: [HSUITE, LOCAL] });
  assert.equal(assigned.job.id, LOCAL.id);
  const held = book.state.claims.find((row) => row.memberId === person.id && row.status === "open");
  held.sourceJobId = HSUITE.id;
  held.jobId = "draft-" + HSUITE.id;
  const next = await book.nextWork({ memberId: person.id, workerId: "hourly", now: now + 1000, jobs: [HSUITE, LOCAL] });
  assert.equal(held.status, "released");
  assert.match(held.note, /live-only/);
  assert.equal(held.draftMissed, undefined);
  assert.equal(person.draftStrikes, undefined);
  assert.equal(next.job.id, LOCAL.id);
  assert.notEqual(next.claimId, held.id);
});
