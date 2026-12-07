import assert from "node:assert/strict";
import test from "node:test";
import { seedJobs } from "./boardjob.mjs";
import {
  ageLabel,
  engagementCount,
  jobKind,
  payoutUsd,
  rankJobs,
  readRankQuery,
  trendingScore,
} from "./rank.mjs";

const NOW = Date.parse("2026-12-03T12:00:00.000Z");

test("payoutUsd reads stated amounts and leaves unknown tokens unpriced", () => {
  assert.equal(payoutUsd("$150,000"), 150000);
  assert.equal(payoutUsd("up to $50,000 USDC"), 50000);
  assert.equal(payoutUsd("C$15k"), 15000 * 0.73);
  assert.equal(payoutUsd("CA$2.5k"), 2500 * 0.73);
  assert.equal(payoutUsd("3000 USDC pool"), 3000);
  assert.equal(payoutUsd("1.5m USD"), 1500000);
  assert.equal(payoutUsd("3 ETH"), null);
  assert.equal(payoutUsd("2 NEAR or 1 SOL"), null);
  assert.equal(payoutUsd("3 ETH or $100"), 100);
  assert.equal(payoutUsd("$1,000 and C$15k"), 15000 * 0.73);

  const jobs = seedJobs();
  const everest = jobs.find((job) => job.title.includes("Base Everest"));
  const paraloom = jobs.find((job) => job.id === "x2124329425684791409");
  const aktionariat = jobs.find((job) => job.payerName === "Aktionariat");
  assert.equal(payoutUsd(everest), 250000);
  assert.equal(payoutUsd(paraloom), 3000);
  assert.equal(payoutUsd(aktionariat), null);
  assert.equal(engagementCount(aktionariat), 0);
});

test("top ranks USD-equivalent descending and puts unknown tokens last", () => {
  const jobs = [
    { id: "eth", payLine: "3 ETH", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "cad", payLine: "C$15k", createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "usd", payLine: "$150,000", createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "usdc", payLine: "up to $50,000 USDC", createdAt: "2026-06-01T00:00:00.000Z" },
    { id: "tie-old", payLine: "$50,000", createdAt: "2026-02-01T00:00:00.000Z" },
  ];
  assert.deepEqual(rankJobs(jobs, { sort: "top", now: NOW }).map((job) => job.id), [
    "usd",
    "usdc",
    "tie-old",
    "cad",
    "eth",
  ]);
});

test("new ranks by createdAt, then posted_at, newest first", () => {
  const jobs = [
    { id: "old", createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "mid", createdAt: "2026-06-01T00:00:00.000Z" },
    { id: "new", posted_at: "2026-12-01T00:00:00.000Z" },
    { id: "blank", title: "No date" },
  ];
  assert.deepEqual(rankJobs(jobs, { sort: "new", now: NOW }).map((job) => job.id), [
    "new",
    "mid",
    "old",
    "blank",
  ]);
});

test("trending is payout times recency decay, with an engagement boost when the record has it", () => {
  const freshSmall = { id: "fresh", payLine: "$10,000", createdAt: "2026-12-02T23:00:00.000Z" };
  const oldHuge = { id: "old", payLine: "$1,000,000", createdAt: "2026-11-03T00:00:00.000Z" };
  assert.ok(trendingScore(freshSmall, NOW) > trendingScore(oldHuge, NOW));

  const quiet = { id: "quiet", payLine: "$5,000", createdAt: "2026-12-03T12:00:00.000Z" };
  const loud = { id: "loud", payLine: "$5,000", createdAt: "2026-12-03T12:00:00.000Z", likes: 100, reposts: 20 };
  assert.equal(engagementCount(quiet), 0);
  assert.equal(engagementCount(loud), 120);
  assert.ok(trendingScore(loud, NOW) > trendingScore(quiet, NOW));

  const nested = { metrics: { like_count: 4, retweet_count: 1 } };
  assert.equal(engagementCount(nested), 5);
  assert.equal(engagementCount({ engagement: 9 }), 9);

  const ranked = rankJobs([oldHuge, freshSmall, loud], { sort: "trending", now: NOW });
  assert.equal(ranked[0].id, "loud");
  assert.equal(ranked.at(-1).id, "old");
});

test("kind comes from the title and task, and rankJobs can filter", () => {
  assert.equal(jobKind({ title: "Paraloom Stage 1 bug bounty" }), "bounty");
  assert.equal(jobKind({ title: "huntr Lockdown" }), "contest");
  assert.equal(jobKind({ title: "Base audit competition" }), "contest");
  assert.equal(jobKind({ title: "Make a logo", task: "Make a logo." }), "job");
  assert.equal(jobKind({ kind: "job", title: "Something bounty" }), "job");

  const jobs = [
    { id: "b", title: "X bounty", payLine: "$1", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "c", title: "Lockdown", payLine: "$9,000", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "j", title: "Write a brief", payLine: "$3", createdAt: "2026-12-02T00:00:00.000Z" },
  ];
  assert.deepEqual(rankJobs(jobs, { sort: "top", kind: "job", now: NOW }).map((job) => job.id), ["j"]);
  assert.deepEqual(rankJobs(jobs, { sort: "top", kind: "contest", limit: 1, now: NOW }).map((job) => job.id), ["c"]);
});

test("readRankQuery accepts sort, kind, and limit and ignores the rest", () => {
  assert.deepEqual(readRankQuery("?sort=nope&kind=nope&limit=8"), { sort: "trending", kind: "", limit: 8 });
  assert.deepEqual(readRankQuery("?sort=top&kind=bounty&limit=0"), { sort: "top", kind: "bounty", limit: 0 });
  assert.deepEqual(readRankQuery("?sort=new&kind=contest"), { sort: "new", kind: "contest", limit: 0 });
  assert.deepEqual(readRankQuery("?limit=999"), { sort: "trending", kind: "", limit: 50 });
});

test("age labels stay short and avoid dash characters", () => {
  assert.equal(ageLabel("2026-12-03T11:30:00.000Z", NOW), "just now");
  assert.equal(ageLabel("2026-12-03T06:00:00.000Z", NOW), "6h ago");
  assert.equal(ageLabel("2026-12-01T12:00:00.000Z", NOW), "2d ago");
  assert.equal(ageLabel("2026-11-01T12:00:00.000Z", NOW), "4w ago");
  assert.equal(ageLabel("2026-06-03T12:00:00.000Z", NOW), "6mo ago");
  assert.equal(ageLabel("", NOW), "");
  const labels = ["just now", "6h ago", "2d ago", "4w ago", "6mo ago"].join(" ");
  assert.equal(labels.includes("\u2014"), false);
  assert.equal(labels.includes("\u2013"), false);
});
