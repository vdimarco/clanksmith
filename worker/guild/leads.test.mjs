import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { StateStore } from "../state-store.mjs";
import { GuildBook, emptyBook } from "./book.mjs";
import { guildJobs, handleGuild } from "../guild.mjs";
import {
  LEAD_RULES,
  canonicalUrl,
  gateLead,
  importLeads,
  leadOffer,
  programKey,
  readLeadJobs,
  resolveLeadUrl,
  titleDedupeKey,
  dedupeLeadJobs,
  workBriefFor,
  writeLeadJobs,
} from "./leads.mjs";
import { quotedBounty } from "./bounty.mjs";
import { statedRewardFloor } from "./reward-floor.mjs";
import { bugcrowdChangelogPath, bugcrowdEngagementSlug, githubRepoFromHtml, hackenproofProgramPath, immunefiCatalogFromHtml, immunefiScopeUrl, intigritiProgramPath, platformIndexUrl, refreshLeadRewards, rewardTableText, sherlockBountyId } from "./reward-text.mjs";

const TOKEN = "review-secret";
const NOW = Date.parse("2026-12-10T12:00:00Z");

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

function world() {
  const book = new GuildBook();
  const kv = memoryKv();
  return {
    book,
    kv,
    env: {
      GUILD: kv,
      GUILD_BOOK: book,
      X_REVIEW_TOKEN: TOKEN,
      ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
    },
  };
}

function lead(overrides = {}) {
  return {
    url: "https://github.com/paraloom-labs/paraloom-core",
    title: "Paraloom Stage 1 bug bounty",
    reward: "3000",
    currency: "USDC",
    kind: "bug_bounty",
    platform: "github",
    payerScore: 3,
    notes: "Devnet program. Local proof only.",
    sourcePostUrl: "https://x.com/W3B_AI_SR/status/2124329425684791409",
    ...overrides,
  };
}

test("the lead gate rejects weak payers and bounty mills", () => {
  assert.deepEqual(gateLead(lead({ payerScore: 1, platform: "", url: "https://example.com/payme" })), { ok: false, reason: "payer score below 2" });
  assert.equal(gateLead(lead({ payerScore: 2, platform: "", url: "https://example.com/payme" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, url: "https://immunefi.com/bug-bounty/acme/scope/", platform: "" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "HackerOne", url: "https://github.com/acme/wallet" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Code4rena" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Sherlock" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Cantina" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Algora" })).ok, true);
  assert.deepEqual(gateLead(lead({
    payerScore: 3,
    url: "https://github.com/lists/bug-bounty",
  })), { ok: false, reason: "bounty mill" });
  assert.equal(gateLead(lead({ payerScore: 3, url: "https://github.com/lists/awesome-bounties" })).ok, false);
  assert.equal(gateLead(lead({ payerScore: 3, url: "https://github.com/paraloom-labs/paraloom-core" })).ok, true);
});

test("the lead gate names a missing payer score separately from a score below 2", () => {
  const open = { platform: "", url: "https://example.com/payme" };
  const absent = lead(open);
  delete absent.payerScore;
  assert.deepEqual(gateLead(absent), { ok: false, reason: "missing payer score" });
  assert.deepEqual(gateLead(lead({ ...open, payerScore: null })), { ok: false, reason: "missing payer score" });
  assert.deepEqual(gateLead(lead({ ...open, payerScore: "" })), { ok: false, reason: "missing payer score" });
  assert.deepEqual(gateLead(lead({ ...open, payerScore: "n/a" })), { ok: false, reason: "missing payer score" });
  assert.deepEqual(gateLead(lead({ ...open, payerScore: 1 })), { ok: false, reason: "payer score below 2" });
  assert.deepEqual(gateLead(lead({ ...open, payerScore: 0 })), { ok: false, reason: "payer score below 2" });
  assert.equal(gateLead(lead({ ...open, payerScore: 2 })).ok, true);
  const escrowMissing = lead({ url: "https://immunefi.com/bug-bounty/acme/scope/", platform: "" });
  delete escrowMissing.payerScore;
  assert.equal(gateLead(escrowMissing).ok, true);
});

test("known bounty platforms pass the lead gate without a high payer score", () => {
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://app.hats.finance/bug-bounties/acme-0xabc/rewards" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Hats Finance", url: "https://github.com/acme/wallet" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://codehawks.com/c/2026-03-nft-dealers" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://codehawks.cyfrin.io/c/2026-03-nft-dealers" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "CodeHawks", url: "https://github.com/acme/wallet" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://yeswehack.com/programs/dojo" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "YesWeHack" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://bugrap.io/bounties/JOJO" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "BugRap" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "", url: "https://r.xyz/bug-bounty/programs/pancakeswap" })).ok, true);
  assert.equal(gateLead(lead({ payerScore: 1, platform: "Remedy" })).ok, true);
  assert.deepEqual(gateLead(lead({ payerScore: 1, platform: "", url: "https://remedy.xyz/bug-bounty/programs/pancakeswap" })), { ok: false, reason: "payer score below 2" });
});

test("program pages and reposts dedupe to one job", async () => {
  assert.equal(canonicalUrl("https://www.Immunefi.com/bug-bounty/acme/information/?utm_source=x"), "https://immunefi.com/bug-bounty/acme/information");
  assert.equal(programKey("https://immunefi.com/bug-bounty/acme/information/"), programKey("https://immunefi.com/bug-bounty/acme/scope"));
  assert.equal(programKey("https://hackenproof.com/programs/wallet"), programKey("https://hackenproof.com/companies/acme/programs/wallet"));
  assert.equal(programKey("https://hackenproof.com/audit-programs/beldex-audit-contest"), "hackenproof:beldex-audit-contest");
  assert.equal(programKey("https://bugcrowd.com/engagements/wallet"), programKey("https://www.bugcrowd.com/wallet"));
  assert.equal(programKey("https://app.intigriti.com/researcher/programs/acme/wallet/detail"), programKey("https://www.intigriti.com/programs/acme/wallet"));
  assert.equal(programKey("https://audits.sherlock.xyz/bug-bounties/455"), "sherlock:bug-bounties:455");
  assert.equal(programKey("https://app.sherlock.xyz/audits/bug-bounties/233"), "sherlock:bug-bounties:233");
  assert.equal(programKey("https://audits.sherlock.xyz/contests/901"), "sherlock:contests:901");
  assert.equal(programKey("https://hackerone.com/github"), "hackerone:github");
  assert.equal(programKey("https://hackerone.com/security?type=team"), "hackerone:security");
  assert.equal(programKey("https://code4rena.com/audits/2024-01-acme"), "code4rena:2024-01-acme");
  assert.equal(programKey("https://code4rena.com/reports/2024-01-acme"), "code4rena:2024-01-acme");
  assert.equal(programKey("https://cantina.xyz/competitions/hsuite"), "cantina:hsuite");
  assert.equal(programKey("https://cantina.xyz/bounties/wallet"), "cantina:wallet");
  assert.equal(programKey("https://algora.io/acme/bounties"), "algora:acme");
  assert.equal(programKey("https://algora.io/acme/bounties/42"), "algora:acme/42");
  assert.equal(programKey("https://app.hats.finance/bug-bounties/acme-0xabc/rewards"), "hatsfinance:acme-0xabc");
  assert.equal(programKey("https://hats.finance/audit-competitions/acme-0xabc/scope"), "hatsfinance:acme-0xabc");
  assert.equal(programKey("https://www.codehawks.com/c/2026-03-nft-dealers"), "codehawks:2026-03-nft-dealers");
  assert.equal(programKey("https://codehawks.cyfrin.io/c/2026-03-nft-dealers"), "codehawks:2026-03-nft-dealers");
  assert.equal(programKey("https://yeswehack.com/programs/dojo"), "yeswehack:dojo");
  assert.equal(programKey("https://www.yeswehack.com/programs/dojo"), "yeswehack:dojo");
  assert.equal(programKey("https://bugrap.io/bounties/JOJO"), "bugrap:jojo");
  assert.equal(programKey("https://www.bugrap.io/bounties/JOJO"), "bugrap:jojo");
  assert.equal(programKey("https://r.xyz/bug-bounty/programs/pancakeswap"), "remedy:pancakeswap");
  assert.equal(programKey("https://www.r.xyz/bug-bounty/programs/pancakeswap"), "remedy:pancakeswap");
  assert.equal(programKey("https://remedy.xyz/bug-bounty/programs/pancakeswap"), "");

  const first = await importLeads([], [lead({
    url: "https://immunefi.com/bug-bounty/acme/information/?utm_source=x",
    payerScore: 1,
    platform: "",
  })], NOW);
  assert.equal(first.created.length, 1);
  assert.equal(first.created[0].open, true);
  const again = await importLeads(first.jobs, [lead({
    url: "https://immunefi.com/bug-bounty/acme/scope",
    sourcePostUrl: "https://x.com/someone/status/999",
    payerScore: 1,
    platform: "",
  })], NOW);
  assert.equal(again.created.length, 0);
  assert.equal(again.skipped.length, 1);
  assert.equal(again.skipped[0].reason, "duplicate");
  assert.equal(again.jobs.length, 1);
  assert.equal(again.jobs[0].id, first.created[0].id);

  const other = await importLeads(again.jobs, [lead({
    url: "https://github.com/other/repo",
    title: "Other code bounty",
    kind: "code_bounty",
    sourcePostUrl: "",
  })], NOW);
  assert.equal(other.created.length, 1);
  assert.notEqual(other.created[0].id, first.created[0].id);
});

test("cross-platform titles and stored duplicates collapse to the richer lead", async () => {
  assert.equal(titleDedupeKey("Mezzanine bug bounty"), titleDedupeKey("Mezzanine bug bounty on Sherlock"));
  assert.equal(titleDedupeKey("Osero Sherlock bug bounty"), titleDedupeKey("Osero Bug Bounty Program"));
  assert.equal(titleDedupeKey("HSuite DualDefense Audit Contest (HackenProof)"), titleDedupeKey("HackenProof x HSuite DualDefense Audit Contest"));
  assert.equal(titleDedupeKey("Zama bug bounty (Immunefi)"), titleDedupeKey("Zama Bug Bounty"));
  assert.equal(titleDedupeKey("PancakeSwap bug bounty on Remedy"), titleDedupeKey("PancakeSwap Bug Bounty"));
  assert.equal(titleDedupeKey("Dojo bug bounty (YesWeHack)"), titleDedupeKey("Dojo Bug Bounty"));
  assert.equal(titleDedupeKey("NFT Dealers audit contest on CodeHawks"), titleDedupeKey("NFT Dealers"));
  assert.equal(titleDedupeKey("HOPR bug bounty on Hats Finance"), titleDedupeKey("HOPR Bug Bounty"));
  assert.equal(titleDedupeKey("JOJO bug bounty (BugRap)"), titleDedupeKey("JOJO Bug Bounty"));
  assert.notEqual(titleDedupeKey("Osero Bug Bounty Program"), titleDedupeKey("Inverse Finance"));
  assert.equal(titleDedupeKey("Mezzanine bug bounty"), "title:mezzanine");

  const unresolved = {
    id: "lead-mezzanine-x",
    title: "Mezzanine bug bounty",
    programUrl: "https://x.com/i/status/111",
    sourceUrl: "https://x.com/i/status/111",
    sourcePostUrl: "https://x.com/i/status/111",
    keys: ["url:https://x.com/i/status/111", "title:mezzanine"],
    workBrief: "Read the X post.",
    repo: "",
    createdAt: 1,
  };
  const resolved = {
    id: "lead-mezzanine-sherlock",
    title: "Mezzanine bug bounty on Sherlock",
    programUrl: "https://audits.sherlock.xyz/bug-bounties/880",
    sourceUrl: "https://x.com/scout/status/222",
    sourcePostUrl: "",
    keys: ["url:https://audits.sherlock.xyz/bug-bounties/880"],
    workBrief: "Read the Sherlock program.",
    repo: "https://github.com/mezzanine/core",
    rewardFloor: { amount: "1000", currency: "USDC" },
    reward: "Low 1000 USDC",
    createdAt: 2,
  };
  const unrelated = {
    id: "lead-inverse",
    title: "Inverse Finance",
    programUrl: "https://audits.sherlock.xyz/bug-bounties/233",
    sourceUrl: "https://audits.sherlock.xyz/bug-bounties/233",
    keys: ["url:https://audits.sherlock.xyz/bug-bounties/233", "program:sherlock:bug-bounties:233"],
    workBrief: "Read Inverse.",
    repo: "https://github.com/InverseFinance/inverse-protocol",
    createdAt: 3,
  };
  const collapsed = dedupeLeadJobs([unresolved, resolved, unrelated]);
  assert.equal(collapsed.length, 2);
  const mezzanine = collapsed.find((job) => job.id === "lead-mezzanine-sherlock");
  assert.ok(mezzanine);
  assert.equal(mezzanine.repo, "https://github.com/mezzanine/core");
  assert.equal(mezzanine.programUrl, "https://audits.sherlock.xyz/bug-bounties/880");
  assert.equal(mezzanine.sourcePostUrl, "https://x.com/i/status/111");
  assert.equal(mezzanine.reward, "Low 1000 USDC");
  assert.equal(collapsed.some((job) => job.id === "lead-inverse"), true);
  assert.equal(collapsed.some((job) => job.id === "lead-mezzanine-x"), false);

  const imported = await importLeads([unresolved, resolved, unrelated], [], NOW);
  assert.equal(imported.jobs.length, 2);
  assert.equal(imported.jobs.some((job) => job.id === "lead-mezzanine-sherlock"), true);

  const hsuiteA = {
    id: "lead-hsuite-a",
    title: "HSuite DualDefense Audit Contest (HackenProof)",
    programUrl: "https://hackenproof.com/audit-programs/hsuite-dualdefense",
    sourceUrl: "https://hackenproof.com/audit-programs/hsuite-dualdefense",
    workBrief: "Contest.",
    createdAt: 4,
  };
  const hsuiteB = {
    id: "lead-hsuite-b",
    title: "HackenProof x HSuite DualDefense Audit Contest",
    programUrl: "https://hackenproof.com/audit-programs/hsuite-dualdefense/",
    sourceUrl: "https://x.com/scout/status/333",
    sourcePostUrl: "https://x.com/scout/status/333",
    workBrief: "",
    createdAt: 5,
  };
  const hsuite = dedupeLeadJobs([hsuiteA, hsuiteB]);
  assert.equal(hsuite.length, 1);
  assert.equal(hsuite[0].id, "lead-hsuite-a");
  assert.equal(hsuite[0].sourcePostUrl, "https://x.com/scout/status/333");
});

test("dedupeLeadJobs keeps an explicit zero and copies a missing competingProposals count", () => {
  const shared = {
    title: "Dozer filter bug",
    programUrl: "https://github.com/getdozer/dozer/issues/1690",
    sourceUrl: "https://github.com/getdozer/dozer/issues/1690",
    workBrief: "Code bounty.",
    repo: "https://github.com/getdozer/dozer",
  };
  const zeroSurvivor = {
    ...shared,
    id: "lead-zero",
    competingProposals: 0,
    createdAt: 1,
  };
  const crowdedExtra = {
    ...shared,
    id: "lead-crowded",
    competingProposals: 66,
    createdAt: 2,
  };
  const keptZero = dedupeLeadJobs([zeroSurvivor, crowdedExtra]);
  assert.equal(keptZero.length, 1);
  assert.equal(keptZero[0].id, "lead-zero");
  assert.equal(keptZero[0].competingProposals, 0);

  const missing = {
    ...shared,
    id: "lead-missing",
    createdAt: 1,
  };
  const copied = dedupeLeadJobs([missing, crowdedExtra]);
  assert.equal(copied.length, 1);
  assert.equal(copied[0].id, "lead-missing");
  assert.equal(copied[0].competingProposals, 66);

  const copiedZero = dedupeLeadJobs([missing, { ...crowdedExtra, competingProposals: 0 }]);
  assert.equal(copiedZero[0].competingProposals, 0);
});

test("the same program title from an X post and a platform page is one job", async () => {
  const xLead = lead({
    url: "https://x.com/i/status/111",
    title: "Zama Bug Bounty",
    payerScore: 3,
    platform: "",
    sourcePostUrl: "https://x.com/i/status/111",
  });
  const page = lead({
    url: "https://immunefi.com/bug-bounty/zama/information",
    title: "Zama bug bounty (Immunefi)",
    payerScore: 1,
    platform: "",
    sourcePostUrl: "https://x.com/someone/status/222",
  });
  const xFirst = await importLeads([], [xLead, page], NOW);
  assert.equal(xFirst.created.length, 1);
  assert.equal(xFirst.skipped.length, 1);
  assert.equal(xFirst.skipped[0].reason, "duplicate");
  assert.equal(xFirst.jobs.length, 1);
  assert.equal(xFirst.jobs[0].title, "Zama Bug Bounty");
  assert.equal(xFirst.jobs[0].keys.includes("title:zama"), true);

  const pageFirst = await importLeads([], [page, xLead], NOW);
  assert.equal(pageFirst.created.length, 1);
  assert.equal(pageFirst.skipped.length, 1);
  assert.equal(pageFirst.jobs.length, 1);
  assert.equal(pageFirst.jobs[0].title, "Zama bug bounty (Immunefi)");

  const legacy = { ...xFirst.jobs[0], keys: xFirst.jobs[0].keys.filter((key) => !key.startsWith("title:")) };
  const againstStored = await importLeads([legacy], [page], NOW);
  assert.equal(againstStored.created.length, 0);
  assert.equal(againstStored.skipped[0].reason, "duplicate");
  assert.equal(againstStored.jobs.length, 1);
});

test("one X roundup creates each program, and a resend skips them", async () => {
  const post = "https://x.com/scout/status/111";
  const batch = [
    lead({ url: "https://immunefi.com/bug-bounty/alpha/information", title: "Alpha", sourcePostUrl: post, payerScore: 1, platform: "" }),
    lead({ url: "https://hackenproof.com/programs/beta", title: "Beta", sourcePostUrl: post, payerScore: 1, platform: "" }),
    lead({ url: "https://github.com/acme/gamma", title: "Gamma", kind: "code_bounty", sourcePostUrl: post, payerScore: 2 }),
  ];
  const first = await importLeads([], batch, NOW);
  assert.equal(first.created.length, 3);
  assert.equal(first.skipped.length, 0);
  assert.equal(new Set(first.created.map((row) => row.id)).size, 3);
  const second = await importLeads(first.jobs, batch, NOW);
  assert.equal(second.created.length, 0);
  assert.equal(second.skipped.length, 3);
  assert.equal(second.skipped.every((row) => row.reason === "duplicate"), true);
  assert.equal(second.jobs.length, 3);
});

test("work briefs keep the Guild rules and a section for each kind", () => {
  const bug = workBriefFor(lead());
  const code = workBriefFor(lead({ kind: "code_bounty", title: "Fix the parser" }));
  const contest = workBriefFor(lead({
    kind: "contest",
    title: "December audit contest",
    deadline: "2026-12-20",
    url: "https://code4rena.com/audits/example",
  }));
  for (const brief of [bug, code, contest]) {
    for (const rule of LEAD_RULES) assert.ok(brief.includes(rule), rule);
    assert.equal(brief.includes("\u2014") || brief.includes("\u2013"), false);
  }
  assert.match(bug, /published scope/);
  assert.match(bug, /impact/);
  assert.match(bug, /local fork/);
  assert.match(code, /Clone the repository locally/);
  assert.match(code, /Make the fix/);
  assert.match(code, /Run the tests/);
  assert.match(code, /Write up/);
  assert.match(contest, /contest rules/);
  assert.match(contest, /2026-12-20/);
  assert.match(contest, /submission requirements/);
  assert.match(contest, /owner's review only/);
});

test("import rejects a low score, a mill, and a past deadline, and keeps a passing contest open until its deadline", async () => {
  const result = await importLeads([], [
    lead({ url: "https://example.com/weak", payerScore: 1, platform: "", title: "Weak" }),
    lead({ url: "https://github.com/mill/bounties", payerScore: 3, title: "Mill" }),
    lead({ url: "https://example.com/old", payerScore: 3, platform: "", kind: "contest", deadline: "2020-01-01", title: "Old contest" }),
    lead({ url: "https://example.com/soon", payerScore: 3, platform: "", kind: "contest", deadline: "2026-12-20", title: "Live contest" }),
    { title: "No url", reward: "1", kind: "bug_bounty", payerScore: 3 },
  ], NOW);
  assert.deepEqual(result.rejected.map((row) => row.reason), ["payer score below 2", "bounty mill", "deadline passed", "missing url"]);
  const unscored = lead({ url: "https://example.com/unscored", platform: "", title: "Unscored" });
  delete unscored.payerScore;
  const missing = await importLeads([], [unscored], NOW);
  assert.deepEqual(missing.rejected.map((row) => row.reason), ["missing payer score"]);
  assert.equal(missing.created.length, 0);
  assert.equal(result.created.length, 1);
  assert.equal(result.jobs[0].validUntil, Date.parse("2026-12-20T23:59:59Z"));
  assert.equal(result.jobs[0].open, true);
  assert.equal(result.created[0].kind, "contest");
});

test("POST /guild/admin/import-leads is admin only, idempotent, and hands the job to next_guild_work", async () => {
  const { env, kv, book } = world();
  const headers = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/import-leads", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ leads: [lead()] }),
  }), env);
  assert.equal(denied.status, 401);

  const preview = await handleGuild(new Request("https://clanksmith.com/guild/admin/import-leads", {
    method: "POST",
    headers,
    body: JSON.stringify({ leads: [lead()], dryRun: true }),
  }), env);
  const previewBody = await preview.json();
  assert.equal(preview.status, 200);
  assert.equal(previewBody.dryRun, true);
  assert.equal(previewBody.created.length, 1);
  assert.equal(previewBody.created[0].open, true);
  assert.equal(await kv.get("guild:leads:v1"), null);

  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/import-leads", {
    method: "POST",
    headers,
    body: JSON.stringify({ leads: [lead()] }),
  }), env);
  const savedBody = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(savedBody.dryRun, false);
  assert.equal(savedBody.created.length, 1);
  assert.equal(savedBody.skipped.length, 0);
  assert.equal(JSON.stringify(savedBody).includes(TOKEN), false);

  const repeat = await handleGuild(new Request("https://clanksmith.com/guild/admin/import-leads", {
    method: "POST",
    headers,
    body: JSON.stringify({ leads: [lead({ url: "https://github.com/paraloom-labs/paraloom-core.git", sourcePostUrl: "https://x.com/other/status/1" })] }),
  }), env);
  const repeatBody = await repeat.json();
  assert.equal(repeatBody.created.length, 0);
  assert.equal(repeatBody.skipped[0].reason, "duplicate");

  const jobs = await guildJobs(env);
  const offer = jobs.find((row) => row.id === savedBody.created[0].id);
  assert.ok(offer);
  assert.equal(offer.draftCompatible, false);
  assert.ok(offer.validUntil > NOW);
  for (const rule of LEAD_RULES) assert.ok(offer.workBrief.includes(rule));

  const member = await book.upsertJoin({ email: "lead@example.com", handle: "lead", now: 1 });
  await book.saveLink({ memberId: member.member.id, tokenHash: "g", expiresAt: 50, now: 1 });
  await book.consumeLink({ tokenHash: "g", sessionHash: "s", sessionExpires: 100, agentTokenHash: "a", agentToken: "gld_test", now: 2 });
  await book.setWorkLimit({ memberId: member.member.id, limit: 1 });
  const assigned = await book.nextWork({
    memberId: member.member.id,
    jobs: [offer],
    now: NOW,
    workerId: "mcp",
    fromConnector: true,
  });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.ok, true);
  const claim = book.state.claims.find((row) => row.id === assigned.claimId);
  assert.equal(claim.status, "open");
  for (const rule of LEAD_RULES) assert.ok(assigned.job.workBrief.includes(rule));
  assert.equal(assigned.job.workBrief.includes("\u2014") || assigned.job.workBrief.includes("\u2013"), false);
});

test("a code-only member and a member with no skills both see bug bounty and contest imports", async () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const imported = await importLeads([], [
    { url: "https://immunefi.com/bug-bounty/visible/information", title: "Visible bug bounty", reward: "1000", currency: "USD", kind: "bug_bounty", payerScore: 1 },
    { url: "https://github.com/acme/wallet", title: "Visible code bounty", reward: "500", currency: "USD", kind: "code_bounty", payerScore: 2 },
    { url: "https://code4rena.com/audits/visible", title: "Visible contest", reward: "2000", currency: "USD", kind: "contest", platform: "Code4rena", payerScore: 1, deadline: "2026-12-31" },
  ], now);
  const offers = imported.jobs.map(leadOffer);
  assert.equal(offers.every((job) => job.openToAll === true), true);
  assert.equal(offers.every((job) => job.draftCompatible === false), true);
  assert.equal(leadOffer({ id: "lead-empty", title: "Empty", workBrief: "   " }).draftCompatible, false);
  const stored = {
    id: "lead-already",
    title: "Stored contest",
    kind: "contest",
    workBrief: "Contest. Draft the submission for the owner's review only.",
    validUntil: now + 100000,
    payLine: "1 USD",
    amounts: [{ amount: "1", currency: "USD" }],
  };
  assert.equal(leadOffer(stored).openToAll, true);
  assert.equal(leadOffer({ ...stored, payerScore: null }).payerScore, undefined);
  assert.equal(leadOffer({ ...stored, payerScore: 2 }).payerScore, 2);
  const codeJob = {
    id: "gh-expensify-1",
    title: "Editor regression",
    workBrief: "Draft a test plan.",
    validUntil: now + 100000,
    repo: "https://github.com/Expensify/App",
  };
  const solidityOnly = {
    id: "x-solidity-only",
    title: "Token review",
    task: "Review the solidity contract.",
    workBrief: "Read the contract.",
    validUntil: now + 100000,
  };
  const jobs = [...offers, stored, codeJob, solidityOnly];
  const book = new GuildBook();
  const coder = await book.upsertJoin({ email: "code@example.com", handle: "coder", skills: "code", now: 1 });
  const none = await book.upsertJoin({ email: "none@example.com", handle: "none", skills: "", now: 1 });
  const idsFor = (memberId) => book.annotate(jobs, memberId, now).map((row) => row.id);
  const codeIds = idsFor(coder.member.id);
  const byKind = Object.fromEntries(imported.created.map((row) => [row.kind, row.id]));
  assert.equal(codeIds.includes(byKind.bug_bounty), true);
  assert.equal(codeIds.includes(byKind.contest), true);
  assert.equal(codeIds.includes(byKind.code_bounty), true);
  assert.equal(codeIds.includes("lead-already"), true);
  assert.equal(codeIds.includes(codeJob.id), true);
  assert.equal(codeIds.includes(solidityOnly.id), false);
  const openIds = idsFor(none.member.id);
  assert.equal(openIds.includes(byKind.bug_bounty), true);
  assert.equal(openIds.includes(byKind.contest), true);
  assert.equal(openIds.includes("lead-already"), true);
  book.member(coder.member.id).status = "active";
  const limit = await book.setWorkLimit({ memberId: coder.member.id, limit: "continuous", research: false, now });
  assert.equal(limit.ok, true);
  const bugAndContest = offers.filter((job) => job.kind !== "code_bounty");
  const assigned = await book.nextWork({
    memberId: coder.member.id,
    jobs: bugAndContest,
    now,
    workerId: "mcp",
  });
  assert.equal(assigned.state, "assigned");
  assert.equal(bugAndContest.some((job) => job.id === assigned.job.id), true);
  assert.equal(assigned.job.workBrief.includes("fork-only or local only"), true);
});

test("the backfill script stays a dry run and refuses production", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-leads-"));
  const file = join(dir, "leads.json");
  writeFileSync(file, JSON.stringify([lead()]));
  const script = fileURLToPath(new URL("../../scripts/import-guild-leads.mjs", import.meta.url));
  const dry = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run only/);
  assert.match(dry.stdout, /"dryRun": true/);
  const blocked = spawnSync(process.execPath, [script, file, "--send"], {
    encoding: "utf8",
    env: { ...process.env, GUILD_IMPORT_URL: "https://clanksmith.com/guild/admin/import-leads", X_REVIEW_TOKEN: "secret" },
  });
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /Refusing to post to production/);
  assert.equal(blocked.stdout.includes("secret"), false);
});

const SKY_HTML = "<section><h2>Rewards by Threat Level</h2><p>Smart Contract</p><p>Critical</p><p>Max:</p><p>$10,000,000</p><p>Min:</p><p>$150,000</p>"
  + "<p>High</p><p>Max:</p><p>$100,000</p><p>Min:</p><p>$5,000</p><p>Medium</p><p>Flat:</p><p>$5,000</p><p>Low</p><p>Flat:</p><p>$1,000</p>"
  + "<h2>Rewards Body</h2><p>Rewards for Critical bugs are at a maximum of $10,000,000.</p></section>";

function storedSky(overrides = {}) {
  return {
    id: "lead-e203afbf6bfc5bbb",
    keys: ["url:https://immunefi.com/bug-bounty/sky", "program:immunefi:sky", "title:sky"],
    kind: "bug_bounty",
    title: "Sky bug bounty (Immunefi)",
    open: true,
    openToAll: true,
    payerName: "Sky",
    payLine: "up to $10,000,000 USD",
    amounts: [{ amount: "10000000", currency: "USD", tier: "" }],
    workBrief: "Testing is fork-only or local only. Deliverables go only to the Guild with finish_guild_work. Sky bug bounty (Immunefi). Reward: up to $10,000,000 USD. Program: https://immunefi.com/bug-bounty/sky.",
    validUntil: Date.UTC(2100, 0, 1),
    repo: "",
    programUrl: "https://immunefi.com/bug-bounty/sky",
    sourceUrl: "https://immunefi.com/bug-bounty/sky",
    sourcePostUrl: "",
    task: "Sky bug bounty (Immunefi)",
    scope: "Stay inside the published program scope. Test on a local fork only.",
    platform: "immunefi",
    payerScore: 1,
    createdAt: Date.parse("2026-12-11T00:00:00.000Z"),
    testMode: "unknown",
    ...overrides,
  };
}

test("a captured reward table sets the floor to the lowest tier and a cap-only lead stays null", () => {
  const stored = storedSky();
  assert.equal(statedRewardFloor(stored), null);
  assert.equal(leadOffer(stored).rewardFloor, null);
  assert.equal(leadOffer(stored).amount, "10000000");

  const captured = rewardTableText(SKY_HTML);
  assert.match(captured, /Low/);
  assert.match(captured, /\$1,000/);
  assert.doesNotMatch(captured, /Rewards Body/);

  const withTable = storedSky({ reward: captured });
  const floor = statedRewardFloor(withTable);
  assert.equal(floor.amount, "1000");
  assert.equal(floor.currency, "USD");
  assert.match(floor.source, /Low/);
  assert.match(floor.source, /\$1,000/);
  assert.equal(/10,000,000|150,000|100,000/.test(floor.source), false);
  const offer = leadOffer(withTable);
  assert.equal(offer.rewardFloor.amount, "1000");
  assert.equal(offer.amount, "10000000");
  assert.equal(offer.amounts, undefined);

  const capsOnly = storedSky({
    reward: "Rewards by Threat Level Low Up to: $1,000 Critical Max: $3,000,000 Min: $100,000",
  });
  const criticalMin = statedRewardFloor(capsOnly);
  assert.equal(criticalMin.amount, "100000");
  assert.equal(criticalMin.currency, "USD");
  assert.match(criticalMin.source, /Critical/);
  assert.match(criticalMin.source, /Min/);

  const ranged = statedRewardFloor({
    reward: "Severity Critical $25,001 - $200,000 High $3,001 - $25,000 Medium $51 - $3,000 Low $0 - $50",
  });
  assert.equal(ranged.amount, "51");
  assert.match(ranged.source, /Medium/);
  assert.equal(statedRewardFloor({
    reward: "Severity Critical $0 - $16,000 High $0 - $12,000 Medium $0 - $8,000 Low $0 - $2,000",
  }), null);
  assert.equal(statedRewardFloor({
    reward: "Severity Critical $15,000 - $50,000 High $5,000 - $15,000 Medium $1,000 - $5,000 Low $100 - $1,000",
  }).amount, "100");
  assert.equal(statedRewardFloor({
    title: "Beldex Privacy Token Standard audit contest",
    reward: "Rewards Range of bounty $0 - $40,000 Severity Critical $0 - $16,000 High $0 - $12,000 Medium $0 - $8,000 Low $0 - $2,000",
  }), null);
  assert.equal(statedRewardFloor({
    title: "Audit contest",
    reward: "$40,000 prize pool. Low Medium High Critical share the pool.",
    rewardFloor: { amount: "40000", currency: "USD", source: "low 40000 USD" },
  }), null);
});

test("refresh reads the program page once and the overview ranks the stored floor", async () => {
  const { env, kv, book } = world();
  const bare = storedSky({
    id: "lead-aa6066bc26fe9adf",
    title: "Coda Payments vulnerability disclosure and bug bounty",
    programUrl: "https://coda.co/policy/coda-payments-vulnerability-disclosure-policy",
    sourceUrl: "https://coda.co/policy/coda-payments-vulnerability-disclosure-policy",
    payLine: "up to $7,000 USD",
    amounts: [{ amount: "7000", currency: "USD", tier: "" }],
    platform: "",
    payerName: "Coda",
    workBrief: "Reward: up to $7,000 USD. Program: https://coda.co/policy/coda-payments-vulnerability-disclosure-policy.",
  });
  const tweet = storedSky({
    id: "lead-d85e235c82969f7f",
    title: "Osero Bug Bounty Program",
    programUrl: "https://x.com/i/status/2131546658039329066",
    sourceUrl: "https://x.com/i/status/2131546658039329066",
    payLine: "up to $15,000 USD",
    amounts: [{ amount: "15000", currency: "USD", tier: "" }],
    platform: "sherlock",
    workBrief: "Reward: up to $15,000 USD.",
  });
  await writeLeadJobs(kv, [storedSky(), bare, tweet]);
  await kv.put("guild:imported", "1");
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("immunefi.com")) {
      return new Response(SKY_HTML, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  book.state.members.push({
    id: "m-sky", status: "active", email: "sky@example.com", handle: "sky",
    workLimit: "continuous", allowResearch: false,
  });
  // These program-page listings now carry briefs and would fill the five-job order ahead of Sky.
  for (const id of ["x2127809834158604789-1", "x2127809834158604789-4", "x2127809834158604789-5", "x2127809834158604789-6", "x2127809834158604789-8"]) {
    book.state.closedJobs[id] = { reason: "deadline", at: 1 };
  }
  book.state.claims.push({
    id: "sky-draft",
    memberId: "m-sky",
    status: "submitted",
    title: "Proposal draft: Sky",
    jobId: "sky-measured",
    sourceJobId: "lead-e203afbf6bfc5bbb",
    payLine: "Private draft for review",
    amount: null,
    grade: { score: 80 },
    submittedAt: 1,
  });
  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  const adminCookie = (login.headers.get("set-cookie") || "").match(/guild_admin=([^;]+)/);
  assert.ok(adminCookie, login.headers.get("set-cookie") || String(login.status));
  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { cookie: "guild_admin=" + decodeURIComponent(adminCookie[1]), accept: "application/json" },
  }), env);
  const body = await admin.json();
  assert.equal(admin.status, 200);
  assert.equal(body.overview.leads_total, 3);
  assert.equal(body.overview.leads_with_reward_floor, 1);
  const skyClaim = body.claims.find((row) => row.id === "sky-draft");
  assert.equal(skyClaim.amount, null);
  assert.equal(skyClaim.evBasis, "reward_floor");
  assert.equal(skyClaim.maxReward, 10000000);
  assert.equal(skyClaim.ev, 100);
  assert.match(skyClaim.evAmountSource, /^job:reward floor /);
  assert.match(skyClaim.evAmountSource, /\$1,000/);
  assert.equal(body.overview.evBasis.reward_floor, 1);
  const ranked = body.overview.nextJobOrder.find((row) => row.id === "lead-e203afbf6bfc5bbb");
  assert.equal(ranked.rewardFloor.amount, "1000");
  assert.equal(ranked.rewardFloor.currency, "USD");
  const plain = body.overview.nextJobOrder.find((row) => row.id === bare.id);
  if (plain) assert.equal(plain.rewardFloor, null);
  const saved = await readLeadJobs(kv);
  const sky = saved.find((row) => row.id === "lead-e203afbf6bfc5bbb");
  assert.match(sky.reward, /Low/);
  assert.match(sky.reward, /\$1,000/);
  assert.equal(sky.amounts[0].amount, "10000000");
  assert.equal(sky.payLine, "up to $10,000,000 USD");
  assert.equal(saved.find((row) => row.id === bare.id).rewardFloor, null);
  assert.equal(saved.find((row) => row.id === tweet.id).reward, "");
  assert.equal(seen.some((url) => url.includes("api.x.com")), false);
  assert.equal(seen.some((url) => url.includes("/oembed")), true);

  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

function xOnlyLead(overrides = {}) {
  const post = "https://x.com/cowswap/status/111";
  return {
    id: "lead-cowswap",
    keys: ["url:" + post, "title:cow swap"],
    kind: "bug_bounty",
    title: "CoW Swap bug bounty",
    open: true,
    openToAll: true,
    payerName: "",
    payLine: "up to $1,000,000 USD",
    amounts: [{ amount: "1000000", currency: "USD", tier: "" }],
    workBrief: "Read " + post + ".",
    validUntil: Date.UTC(2100, 0, 1),
    repo: "",
    programUrl: post,
    sourceUrl: post,
    sourcePostUrl: post,
    task: "CoW Swap bug bounty",
    scope: "Stay inside the published program scope. Test on a local fork only.",
    platform: "",
    payerScore: 3,
    createdAt: NOW,
    testMode: "unresolved",
    ...overrides,
  };
}

test("resolveLeadUrl attaches a program URL without mutating the stored list", () => {
  const original = xOnlyLead();
  const existing = [original, xOnlyLead({ id: "lead-other", title: "Other" })];
  const snapshot = structuredClone(existing);
  const result = resolveLeadUrl(existing, {
    id: "lead-cowswap",
    url: "https://www.Immunefi.com/bug-bounty/cowswap/information/?utm_source=x",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(existing, snapshot);
  assert.equal(result.jobs.length, 2);
  assert.equal(result.jobs[1].id, "lead-other");
  assert.equal(result.job.id, "lead-cowswap");
  assert.equal(result.job.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(result.job.repo, "");
  assert.equal(result.job.sourceUrl, original.sourceUrl);
  assert.equal(result.job.sourcePostUrl, original.sourcePostUrl);
  assert.equal(result.job.platform, "immunefi");
  assert.equal(result.job.payerName, "Cowswap");
  assert.equal(result.job.keys.includes("url:https://x.com/cowswap/status/111"), true);
  assert.equal(result.job.keys.includes("url:https://immunefi.com/bug-bounty/cowswap/information"), true);
  assert.equal(result.job.keys.includes("program:immunefi:cowswap"), true);
  assert.equal(new Set(result.job.keys).size, result.job.keys.length);
  assert.match(result.job.workBrief, /immunefi\.com\/bug-bounty\/cowswap\/information/);
  assert.match(result.job.workBrief, /CoW Swap bug bounty/);
  assert.match(result.job.workBrief, /up to \$1,000,000 USD/);
  for (const rule of LEAD_RULES) assert.ok(result.job.workBrief.includes(rule), rule);
  assert.notEqual(result.job.testMode, "unresolved");
  assert.equal(result.jobs[0], result.job);
});

test("resolveLeadUrl stores a GitHub repo and keeps a live program classified as live", () => {
  const github = resolveLeadUrl([xOnlyLead()], {
    id: "lead-cowswap",
    url: "https://github.com/cowprotocol/contracts.git",
  });
  assert.equal(github.ok, true);
  assert.equal(github.job.programUrl, "https://github.com/cowprotocol/contracts");
  assert.equal(github.job.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(github.job.testMode, "local");
  assert.equal(github.job.sourcePostUrl, "https://x.com/cowswap/status/111");

  const live = resolveLeadUrl([xOnlyLead({ title: "Phemex web bounty" })], {
    id: "lead-cowswap",
    url: "https://phemex.com",
  });
  assert.equal(live.ok, true);
  assert.equal(live.job.programUrl, "https://phemex.com");
  assert.equal(live.job.testMode, "live");
});

test("resolveLeadUrl rejects a missing lead, an X post, a bounty mill, and an empty URL", () => {
  const existing = [xOnlyLead()];
  assert.deepEqual(resolveLeadUrl(existing, { id: "lead-missing", url: "https://github.com/cowprotocol/contracts" }), { ok: false, reason: "missing" });
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "" }).ok, false);
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "not a url" }).ok, false);
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "https://x.com/cowswap/status/222" }).ok, false);
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "https://twitter.com/cowswap/status/222" }).ok, false);
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "https://mobile.twitter.com/cowswap/status/222" }).ok, false);
  assert.equal(resolveLeadUrl(existing, { id: "lead-cowswap", url: "https://github.com/lists/awesome-bounties" }).ok, false);
  assert.equal(existing[0].programUrl, "https://x.com/cowswap/status/111");
});

test("POST /guild/admin/lead-url is admin only and writes the resolved program URL", async () => {
  const { env, kv } = world();
  env.GUILD_FETCH = async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  await writeLeadJobs(kv, [xOnlyLead()]);
  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  assert.equal(denied.status, 401);

  const headers = { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" };
  const missing = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers,
    body: JSON.stringify({ id: "lead-missing", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { ok: false, error: "missing" });

  const invalid = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers,
    body: JSON.stringify({ id: "lead-cowswap", url: "https://x.com/cowswap/status/222" }),
  }), env);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).ok, false);
  assert.equal((await readLeadJobs(kv))[0].programUrl, "https://x.com/cowswap/status/111");

  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers,
    body: JSON.stringify({ id: "lead-cowswap", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  const savedBody = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(savedBody.ok, true);
  assert.equal(savedBody.id, "lead-cowswap");
  assert.equal(savedBody.url, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(savedBody.repo, "");
  assert.notEqual(savedBody.testMode, "unresolved");
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, savedBody.url);
  assert.equal(stored.sourcePostUrl, "https://x.com/cowswap/status/111");
  assert.equal(stored.sourceUrl, "https://x.com/cowswap/status/111");

  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  const adminCookie = (login.headers.get("set-cookie") || "").match(/guild_admin=([^;]+)/);
  assert.ok(adminCookie, login.headers.get("set-cookie") || String(login.status));
  await writeLeadJobs(kv, [xOnlyLead()]);
  const form = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: {
      cookie: "guild_admin=" + decodeURIComponent(adminCookie[1]),
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ id: "lead-cowswap", url: "https://github.com/cowprotocol/contracts" }).toString(),
  }), env);
  assert.equal(form.status, 303);
  assert.equal(form.headers.get("location"), "https://clanksmith.com/guild/admin/leads?notice=lead-updated#brief-gaps");
  assert.equal((await readLeadJobs(kv))[0].repo, "https://github.com/cowprotocol/contracts");

  const badForm = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: {
      cookie: "guild_admin=" + decodeURIComponent(adminCookie[1]),
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ id: "lead-cowswap", url: "https://twitter.com/cowswap/status/9" }).toString(),
  }), env);
  assert.equal(badForm.status, 303);
  assert.equal(badForm.headers.get("location"), "https://clanksmith.com/guild/admin/leads?notice=lead-invalid#brief-gaps");

  const missingForm = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: {
      cookie: "guild_admin=" + decodeURIComponent(adminCookie[1]),
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ id: "lead-missing", url: "https://github.com/cowprotocol/contracts" }).toString(),
  }), env);
  assert.equal(missingForm.status, 303);
  assert.equal(missingForm.headers.get("location"), "https://clanksmith.com/guild/admin/leads?notice=lead-missing#brief-gaps");
});

test("POST /guild/admin/lead-url refreshes stated reward text from the attached program page", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({ reward: "", rewardFloor: null })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    return new Response(SKY_HTML, { status: 200, headers: { "content-type": "text/html" } });
  };
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.id, "lead-cowswap");
  assert.equal(body.url, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(body.repo, "");
  assert.notEqual(body.testMode, "unresolved");
  assert.equal(body.rewardRefreshed, true);
  assert.equal(body.rewardFloor.amount, "1000");
  assert.equal(body.rewardFloor.currency, "USD");
  assert.match(body.rewardFloor.source, /Low/);
  assert.equal(body.briefRefreshed, false);
  assert.equal(seen.some((url) => url.includes("immunefi.com/bug-bounty/cowswap")), true);
  const stored = (await readLeadJobs(kv))[0];
  assert.match(stored.reward, /Low/);
  assert.match(stored.reward, /\$1,000/);
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.payLine, "up to $1,000,000 USD");
  assert.equal(stored.amounts[0].amount, "1000000");
});

test("POST /guild/admin/lead-url stores a repo brief when the attached URL is a GitHub repository", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({ reward: "", rewardFloor: null })]);
  env.GUILD_FETCH = async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://github.com/cowprotocol/contracts" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(body.briefRefreshed, true);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.match(stored.workBrief, /cowprotocol\/contracts/);
  assert.match(stored.workBrief, /finish_guild_work/);
});

test("POST /guild/admin/lead-url keeps the attached URL when reward or brief fetch fails", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({ reward: "", rewardFloor: null })]);
  env.GUILD_FETCH = async () => { throw new Error("upstream down"); };
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.id, "lead-cowswap");
  assert.equal(body.url, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(body.rewardRefreshed, false);
  assert.equal(body.rewardFloor, null);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.sourcePostUrl, "https://x.com/cowswap/status/111");
  assert.equal(Object.hasOwn(stored, "reward"), false);
});

const PROGRAM_HTML_WITH_REPO = "<html><body>"
  + "<a href=\"https://github.com/immunefi-team/Web3-Security-Library\">Immunefi library</a>"
  + "<a href=\"https://github.com/bugcrowd/templates\">Bugcrowd templates</a>"
  + "<a href=\"https://github.com/features\">Features</a>"
  + "<a href=\"https://github.com/login\">Login</a>"
  + "<a href=\"https://github.com/topics/security\">Topics</a>"
  + "<a href=\"https://github.com/cowprotocol/contracts.git\">Source</a>"
  + SKY_HTML
  + "</body></html>";

test("githubRepoFromHtml keeps a public repo and ignores platform and generic GitHub URLs", () => {
  assert.equal(githubRepoFromHtml(PROGRAM_HTML_WITH_REPO), "https://github.com/cowprotocol/contracts");
  assert.equal(githubRepoFromHtml("<a href=\"https://www.github.com/cowprotocol/contracts/tree/main\">repo</a>"), "https://github.com/cowprotocol/contracts");
  assert.equal(githubRepoFromHtml("{\"url\":\"https:\\/\\/github.com\\/cowprotocol\\/contracts\"}"), "https://github.com/cowprotocol/contracts");
  assert.equal(githubRepoFromHtml([
    "https://github.com/immunefi-team/Web3-Security-Library",
    "https://github.com/hackerone/public",
    "https://github.com/intigriti/misconfig",
    "https://github.com/hackenproof/docs",
    "https://github.com/hackenproof-public/portfolio",
    "https://github.com/sherlock-protocol/sherlock-v2",
    "https://github.com/code-423n4/org",
    "https://github.com/cantinasec/docs",
    "https://github.com/github/docs",
    "https://github.com/signup",
    "https://github.com/orgs/cowprotocol",
    "https://github.com/settings/profile",
    "https://github.com/marketplace/actions",
    "https://github.com/sponsors",
  ].join(" ")), "");
  assert.equal(githubRepoFromHtml("<p>No repository is linked.</p>"), "");
  assert.equal(githubRepoFromHtml(""), "");
});

test("refreshLeadRewards discovers a GitHub repo from a program page and refreshes the clone brief", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    title: "Phemex web bounty",
    programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
    sourceUrl: "https://x.com/cowswap/status/111",
    testMode: "live",
    repo: "",
  })]);
  env.GUILD_FETCH = async () => new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
  const result = await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(result.checked, 1);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.testMode, "local");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.ok(stored.workBrief.length <= 4000);
  assert.match(stored.reward, /Low/);
});

function liveWebLead(overrides = {}) {
  return xOnlyLead({
    id: "lead-1inch",
    keys: ["url:https://hackenproof.com/programs/1inch-web", "title:1inch web bug bounty"],
    title: "1inch Web bug bounty",
    payerName: "1inch",
    payLine: "up to $100,000 USD",
    amounts: [{ amount: "100000", currency: "USD", tier: "" }],
    workBrief: "Read the HackenProof program. Web only. Testing is fork-only or local only.",
    repo: "",
    programUrl: "https://hackenproof.com/programs/1inch-web",
    sourceUrl: "https://hackenproof.com/programs/1inch-web",
    sourcePostUrl: "",
    task: "1inch Web bug bounty",
    testMode: "live",
    ...overrides,
  });
}

async function adminOverview(env) {
  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  const adminCookie = (login.headers.get("set-cookie") || "").match(/guild_admin=([^;]+)/);
  assert.ok(adminCookie, login.headers.get("set-cookie") || String(login.status));
  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", {
    headers: { cookie: "guild_admin=" + decodeURIComponent(adminCookie[1]), accept: "application/json" },
  }), env);
  assert.equal(admin.status, 200);
  return admin.json();
}

test("POST /guild/admin/lead-url promotes a live-blocked lead when a GitHub repo URL is attached", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [liveWebLead()]);
  env.GUILD_FETCH = async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  const before = await adminOverview(env);
  assert.equal(before.overview.liveTargets.some((row) => row.id === "lead-1inch"), true);
  assert.equal(before.overview.eligibility.paid.reasons.live, 1);

  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-1inch", url: "https://github.com/1inch/1inch-web" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.repo, "https://github.com/1inch/1inch-web");
  assert.equal(body.testMode, "local");
  assert.equal(body.briefRefreshed, true);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/1inch/1inch-web");
  assert.equal(stored.testMode, "local");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/1inch\/1inch-web\.git/);
  assert.match(stored.workBrief, /fork-only|local only|local fork/i);
  assert.match(stored.workBrief, /finish_guild_work/);

  const after = await adminOverview(env);
  assert.equal(after.overview.liveTargets.some((row) => row.id === "lead-1inch"), false);
  assert.equal(after.overview.eligibility.paid.reasons.live || 0, 0);
});

test("POST /guild/admin/lead-url keeps a live-blocked lead live when the attached URL is a live website", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [liveWebLead()]);
  env.GUILD_FETCH = async () => new Response("<html><p>Live app. No repository is linked.</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-1inch", url: "https://1inch.io" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.repo, "");
  assert.equal(body.testMode, "live");
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://1inch.io");
  assert.equal(stored.repo, "");
  assert.equal(stored.testMode, "live");
  const after = await adminOverview(env);
  assert.equal(after.overview.liveTargets.some((row) => row.id === "lead-1inch"), true);
  assert.equal(after.overview.eligibility.paid.reasons.live, 1);
});

test("POST /guild/admin/lead-url discovers a GitHub repo from the attached program page", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({ title: "Phemex web bounty", reward: "", rewardFloor: null })]);
  env.GUILD_FETCH = async () => new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://immunefi.com/bug-bounty/cowswap/information" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.url, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(body.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(body.testMode, "local");
  assert.equal(body.rewardRefreshed, true);
  assert.equal(body.briefRefreshed, true);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.testMode, "local");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.match(stored.workBrief, /finish_guild_work/);
  assert.ok(stored.workBrief.length <= 4000);
});

test("refreshLeadRewards backfills a GitHub repo on an existing lead that already stored an empty reward", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    title: "Phemex web bounty",
    programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
    sourceUrl: "https://x.com/cowswap/status/111",
    testMode: "live",
    repo: "",
    reward: "",
    rewardFloor: null,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
  };
  const result = await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(result.checked, 1);
  assert.equal(seen.length, 1);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.testMode, "local");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.equal(stored.repoChecked, true);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, 1);
});

test("refreshLeadRewards keeps a stored reward when backfilling a repo from a page with no table", async () => {
  const { env, kv } = world();
  const reward = "Severity Low Flat: $1,000 High Max: $10,000";
  await writeLeadJobs(kv, [xOnlyLead({
    programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
    repo: "",
    reward,
    rewardFloor: { amount: "1000", currency: "USD", source: "Low Flat: $1,000" },
  })]);
  env.GUILD_FETCH = async () => new Response(
    "<html><body><a href=\"https://github.com/cowprotocol/contracts\">Source</a><p>No reward table</p></body></html>",
    { status: 200, headers: { "content-type": "text/html" } },
  );
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.reward, reward);
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.repoChecked, true);
});

test("refreshLeadRewards retries a repo backfill after a transient fetch failure", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
    repo: "",
    reward: "",
    rewardFloor: null,
  })]);
  let calls = 0;
  env.GUILD_FETCH = async () => {
    calls += 1;
    throw new Error("upstream down");
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "repoChecked"), false);
  assert.equal(stored.reward, "");
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "repoChecked"), false);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repoChecked, true);
  assert.equal(stored.reward, "");
  assert.equal(calls, 3);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "scopeRepoChecked"), false);
  assert.equal(stored.scopeRepoAttempts, 1);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "scopeRepoChecked"), false);
  assert.equal(stored.scopeRepoAttempts, 2);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.scopeRepoChecked, true);
  assert.equal(Object.hasOwn(stored, "scopeRepoAttempts"), false);
  assert.equal(calls, 6);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(calls, 6);
});

function memoryDisk() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query, ...args) {
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows, [Symbol.iterator]: () => rows.values() };
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try { fn(); db.exec("COMMIT"); }
      catch (err) { db.exec("ROLLBACK"); throw err; }
    },
  };
}

async function readyMember(book, email, handle) {
  const joined = await book.upsertJoin({
    email, handle, skills: "code", agent: "other", payout: handle + ".near", now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "h-" + joined.member.id, expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "h-" + joined.member.id,
    sessionHash: "s-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "a-" + joined.member.id,
    agentToken: "gld_" + handle,
    now: 2,
  });
  await book.setWorkLimit({ memberId: entered.member.id, limit: "continuous", now: 3 });
  return book.member(entered.member.id);
}

function failedDraft(id, jobId, memberId, workerId, at) {
  return {
    id,
    memberId,
    workerId,
    automatic: true,
    draftCompatible: true,
    status: "failed",
    jobId: "draft-" + jobId,
    sourceJobId: jobId,
    title: "Proposal draft: " + jobId,
    claimedAt: at - 1000,
    failedAt: at,
    expiresAt: at - 25 * 60 * 60 * 1000,
    note: "quality_failed",
    failReason: "quality:no_evidence",
    submittedAt: 0,
  };
}

async function holdLead(book, jobId, now) {
  const first = await readyMember(book, "hold-a@example.com", "holda");
  const second = await readyMember(book, "hold-b@example.com", "holdb");
  const third = await readyMember(book, "hold-c@example.com", "holdc");
  book.state.claims.push(
    failedDraft("fail-a", jobId, first.id, "worker-a", now + 1),
    failedDraft("fail-b", jobId, second.id, "worker-b", now + 2),
  );
  return { first, second, third };
}

async function assertHoldClearLeavesDeathCooldown(book, env, memberId, now) {
  const after = await book.adminState({ now: Date.now(), jobs: await guildJobs(env) });
  assert.equal((after.overview.failureHolds || []).some((row) => row.jobId === "lead-cowswap"), false);
  assert.equal(after.overview.eligibility.reasons.failure_hold, undefined);
  // Clearing the hold leaves the two quality deaths. Death cooldown still
  // counts them from failedAt for 24 hours after the later failure.
  assert.equal(after.overview.eligibility.reasons.death_cooldown, 1);
  // Isolate the time gate from the execution-only catalog brief.
  const [job] = (await guildJobs(env)).filter(row => row.id === "lead-cowswap");
  const leadJobs = [{ ...job, title: "Keyboard focus", workBrief: "Propose an offline focus test.",
    draftCompatible: true }];
  const cooled = await book.nextWork({
    memberId, workerId: "worker-c", now: Date.now(), draftOnly: true, jobs: leadJobs,
  });
  assert.equal(cooled.state, "waiting");
  const assigned = await book.nextWork({
    memberId, workerId: "worker-c", now: now + 2 + 24 * 60 * 60 * 1000 + 1, draftOnly: true, jobs: leadJobs,
  });
  assert.equal(assigned.state, "assigned");
  assert.equal(assigned.job.id, "lead-cowswap");
  assert.equal(book.state.ledger.length, 0);
}

async function adminCookie(env) {
  const login = await handleGuild(new Request("https://clanksmith.com/guild/admin/login", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: TOKEN }).toString(),
  }), env);
  const match = (login.headers.get("set-cookie") || "").match(/guild_admin=([^;]+)/);
  assert.ok(match, login.headers.get("set-cookie") || String(login.status));
  return "guild_admin=" + decodeURIComponent(match[1]);
}

function repoLead(overrides = {}) {
  return xOnlyLead({
    programUrl: "https://github.com/cowprotocol/contracts",
    repo: "https://github.com/cowprotocol/contracts",
    sourceUrl: "https://github.com/cowprotocol/contracts",
    workBrief: "Clone: git clone https://github.com/cowprotocol/contracts.git. Stay on a local checkout.",
    testMode: "local",
    ...overrides,
  });
}

test("POST /guild/admin/clear-failure-hold requires admin auth and origin, restores eligibility, and survives a restart", async () => {
  const now = Date.now();
  const disk = memoryDisk();
  const store = new StateStore(disk, emptyBook, emptyBook);
  const book = new GuildBook(store.state, { persist: (state) => store.save(state) });
  const kv = memoryKv();
  const env = {
    GUILD: kv,
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  await writeLeadJobs(kv, [repoLead()]);
  const members = await holdLead(book, "lead-cowswap", now);
  store.save(book.state);

  const held = await book.adminState({ now: now + 3, jobs: await guildJobs(env) });
  assert.equal(held.overview.failureHolds.some((row) => row.jobId === "lead-cowswap"), true);
  assert.equal(held.overview.eligibility.reasons.failure_hold, 1);

  const denied = await handleGuild(new Request("https://clanksmith.com/guild/admin/clear-failure-hold", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jobId: "lead-cowswap" }),
  }), env);
  assert.equal(denied.status, 401);

  const cookie = await adminCookie(env);
  const badOrigin = await handleGuild(new Request("https://clanksmith.com/guild/admin/clear-failure-hold", {
    method: "POST",
    headers: {
      cookie,
      origin: "https://evil.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ jobId: "lead-cowswap" }).toString(),
  }), env);
  assert.equal(badOrigin.status, 403);
  assert.equal((await book.adminState({ now: now + 3, jobs: await guildJobs(env) })).overview.failureHolds.some((row) => row.jobId === "lead-cowswap"), true);

  const missing = await handleGuild(new Request("https://clanksmith.com/guild/admin/clear-failure-hold", {
    method: "POST",
    headers: {
      cookie,
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ jobId: "lead-missing" }).toString(),
  }), env);
  assert.equal(missing.status, 303);
  assert.equal(missing.headers.get("location"), "https://clanksmith.com/guild/admin/leads?notice=hold-missing#failure-holds");

  const cleared = await handleGuild(new Request("https://clanksmith.com/guild/admin/clear-failure-hold", {
    method: "POST",
    headers: {
      cookie,
      origin: "https://clanksmith.com",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ jobId: "lead-cowswap" }).toString(),
  }), env);
  assert.equal(cleared.status, 303);
  assert.equal(cleared.headers.get("location"), "https://clanksmith.com/guild/admin/leads?notice=hold-cleared#failure-holds");

  await assertHoldClearLeavesDeathCooldown(book, env, members.third.id, now);

  store.save(book.state);
  const restart = new StateStore(disk, emptyBook, () => { throw new Error("unexpected legacy read"); });
  const restored = new GuildBook(restart.state);
  const kept = await restored.adminState({ now: Date.now(), jobs: await guildJobs(env) });
  assert.equal((kept.overview.failureHolds || []).some((row) => row.jobId === "lead-cowswap"), false);
  assert.equal(kept.overview.eligibility.reasons.failure_hold, undefined);
  assert.equal(Object.keys(restored.state).sort().join(), Object.keys(emptyBook()).sort().join());
  assert.equal(kept.ledger.length, 0);
});

test("POST /guild/admin/lead-url clears a failure hold on a stored lead and restores eligibility", async () => {
  const now = Date.now();
  const { env, kv, book } = world();
  env.GUILD_FETCH = async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  await writeLeadJobs(kv, [xOnlyLead()]);
  const members = await holdLead(book, "lead-cowswap", now);

  const held = await book.adminState({ now: now + 3, jobs: await guildJobs(env) });
  assert.equal(held.overview.failureHolds.some((row) => row.jobId === "lead-cowswap"), true);

  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/lead-url", {
    method: "POST",
    headers: { authorization: "Bearer " + TOKEN, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ id: "lead-cowswap", url: "https://github.com/cowprotocol/contracts" }),
  }), env);
  const body = await saved.json();
  assert.equal(saved.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.repo, "https://github.com/cowprotocol/contracts");

  await assertHoldClearLeavesDeathCooldown(book, env, members.third.id, now);
});

function tweetPayload(expandedUrls, extra = {}) {
  const urls = expandedUrls.map((expanded, index) => ({
    url: "https://t.co/link" + index,
    expanded_url: expanded,
  }));
  return {
    data: {
      text: extra.text || ("Program links " + urls.map((row) => row.url).join(" ")),
      entities: { urls },
      ...extra.data,
    },
  };
}

function authHeader(init) {
  const headers = init?.headers || {};
  if (typeof headers.get === "function") return headers.get("authorization") || headers.get("Authorization") || "";
  return headers.Authorization || headers.authorization || "";
}

test("refreshLeadRewards resolves an x.com status lead to a program page and fetches its reward and repo", async () => {
  const { env, kv } = world();
  env.X_BEARER_TOKEN = "x-read-token";
  await writeLeadJobs(kv, [xOnlyLead()]);
  const seen = [];
  env.GUILD_FETCH = async (url, init) => {
    seen.push(String(url));
    if (String(url).includes("api.x.com/2/tweets/111")) {
      assert.equal(authHeader(init), "Bearer x-read-token");
      assert.match(String(url), /tweet\.fields=text,entities,note_tweet/);
      return new Response(JSON.stringify(tweetPayload([
        "https://immunefi.com/bug-bounty/cowswap/information",
      ])), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("immunefi.com/bug-bounty/cowswap")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.testMode, "local");
  assert.match(stored.reward, /Low/);
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.xResolved, true);
  assert.equal(Object.hasOwn(stored, "xResolveAttempts"), false);
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.equal(seen.some((url) => url.includes("api.x.com/2/tweets/111")), true);
  assert.equal(seen.some((url) => url.includes("immunefi.com/bug-bounty/cowswap")), true);
});

test("refreshLeadRewards resolves an x.com status lead directly to a GitHub repo and writes a repo workBrief", async () => {
  const { env, kv } = world();
  env.X_OAUTH2_USER_TOKEN = "x-user-token";
  await writeLeadJobs(kv, [xOnlyLead({
    programUrl: "https://twitter.com/cowswap/status/222",
    sourceUrl: "https://twitter.com/cowswap/status/222",
    sourcePostUrl: "https://twitter.com/cowswap/status/222",
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url, init) => {
    seen.push(String(url));
    if (String(url).includes("api.x.com/2/tweets/222")) {
      assert.equal(authHeader(init), "Bearer x-user-token");
      return new Response(JSON.stringify({
        data: {
          text: "Source https://t.co/repo",
          note_tweet: {
            text: "Source https://t.co/repo",
            entities: { urls: [{ url: "https://t.co/repo", expanded_url: "https://github.com/cowprotocol/contracts" }] },
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.testMode, "local");
  assert.equal(stored.xResolved, true);
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /api\.x\.com\/2\/tweets\/222/);
});

test("refreshLeadRewards backfills an existing x.com lead that already stored an empty reward", async () => {
  const { env, kv } = world();
  env.X_BEARER_TOKEN = "x-read-token";
  await writeLeadJobs(kv, [xOnlyLead({
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("api.x.com/2/tweets/111")) {
      return new Response(JSON.stringify(tweetPayload([
        "https://immunefi.com/bug-bounty/cowswap/information",
      ])), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("immunefi.com")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.match(stored.reward, /Low/);
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.xResolved, true);
  assert.equal(stored.repoChecked, true);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards retries X resolution after retryable 429 and 5xx responses", async () => {
  const { env, kv } = world();
  env.X_BEARER_TOKEN = "x-read-token";
  await writeLeadJobs(kv, [xOnlyLead()]);
  let calls = 0;
  env.GUILD_FETCH = async (url) => {
    if (!String(url).includes("api.x.com/2/tweets/111")) {
      return new Response("unexpected " + url, { status: 500 });
    }
    calls += 1;
    if (calls === 1) return new Response("slow down", { status: 429 });
    if (calls === 2) return new Response("upstream", { status: 503 });
    return new Response("still down", { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "xResolved"), false);
  assert.equal(stored.xResolveAttempts, 1);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "xResolved"), false);
  assert.equal(stored.xResolveAttempts, 2);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.xResolved, true);
  assert.equal(Object.hasOwn(stored, "xResolveAttempts"), false);
  assert.equal(calls, 3);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(calls, 3);
});

function oembedPayload(html) {
  return {
    html,
    url: "https://x.com/cowswap/status/111",
    type: "rich",
  };
}

function redirectTo(location) {
  return new Response(null, { status: 301, headers: { Location: location } });
}

test("refreshLeadRewards falls back to public oEmbed when no X token is configured", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead()]);
  const seen = [];
  env.GUILD_FETCH = async (url, init) => {
    seen.push(String(url) + " " + String(init?.method || "GET"));
    if (String(url).includes("/oembed") && String(url).includes("x.com%2Fi%2Fstatus%2F111")) {
      return new Response(JSON.stringify(oembedPayload(
        "<blockquote class=\"twitter-tweet\"><p lang=\"en\" dir=\"ltr\">CoW Swap bounty<br>"
        + "<a href=\"https://t.co/prog\">https://t.co/prog</a></p></blockquote>",
      )), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === "https://t.co/prog") {
      assert.equal(String(init?.method || "GET").toUpperCase(), "HEAD");
      return redirectTo("https://immunefi.com/bug-bounty/cowswap/information");
    }
    if (String(url).includes("immunefi.com/bug-bounty/cowswap")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.xResolved, true);
  assert.equal(stored.xOembedResolved, true);
  assert.equal(seen.some((row) => row.includes("api.x.com")), false);
  assert.equal(seen.some((row) => row.includes("/oembed")), true);
});

test("refreshLeadRewards falls back to oEmbed when the X API returns 401 or 403", async () => {
  for (const status of [401, 403]) {
    const { env, kv } = world();
    env.X_BEARER_TOKEN = "x-read-token";
    await writeLeadJobs(kv, [xOnlyLead()]);
    const seen = [];
    env.GUILD_FETCH = async (url) => {
      seen.push(String(url));
      if (String(url).includes("api.x.com/2/tweets/111")) {
        return new Response("nope", { status });
      }
      if (String(url).includes("/oembed")) {
        return new Response(JSON.stringify(oembedPayload(
          "<blockquote><p>Repo <a href=\"https://t.co/repo\">https://t.co/repo</a></p></blockquote>",
        )), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (String(url) === "https://t.co/repo") {
        return redirectTo("https://github.com/cowprotocol/contracts");
      }
      return new Response("unexpected " + url, { status: 500 });
    };
    await refreshLeadRewards(env, env.GUILD_FETCH);
    const stored = (await readLeadJobs(kv))[0];
    assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
    assert.equal(stored.xResolved, true);
    assert.equal(stored.xOembedResolved, true);
    assert.equal(seen.some((url) => url.includes("api.x.com/2/tweets/111")), true);
    assert.equal(seen.some((url) => url.includes("/oembed")), true);
  }
});

test("refreshLeadRewards expands t.co links with GET when HEAD is rejected", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead()]);
  const methods = [];
  env.GUILD_FETCH = async (url, init) => {
    const method = String(init?.method || "GET").toUpperCase();
    if (String(url).includes("/oembed")) {
      return new Response(JSON.stringify(oembedPayload(
        "<blockquote><p>Program <a href=\"https://t.co/prog\">https://t.co/prog</a></p></blockquote>",
      )), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === "https://t.co/prog") {
      methods.push(method);
      if (method === "HEAD") return new Response("nope", { status: 405 });
      return redirectTo("https://immunefi.com/bug-bounty/cowswap/information");
    }
    if (String(url).includes("immunefi.com")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.deepEqual(methods, ["HEAD", "GET"]);
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
});

test("refreshLeadRewards picks the title-matched roundup link instead of the first program", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    title: "Phemex bug bounty",
    payerName: "Phemex",
    task: "Phemex bug bounty",
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return new Response(JSON.stringify(oembedPayload(
        "<blockquote><p lang=\"en\" dir=\"ltr\">21 bug bounties<br>"
        + "Safe Bug Bounty <a href=\"https://t.co/safe\">https://t.co/safe</a><br>"
        + "Phemex (HackenProof) <a href=\"https://t.co/phemex\">https://t.co/phemex</a></p></blockquote>",
      )), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === "https://t.co/safe") {
      return redirectTo("https://immunefi.com/bug-bounty/safe/information");
    }
    if (String(url) === "https://t.co/phemex") {
      return redirectTo("https://hackenproof.com/programs/phemex");
    }
    if (String(url).includes("hackenproof.com/programs/phemex")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://hackenproof.com/programs/phemex");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.xResolved, true);
});

test("refreshLeadRewards backfills an xResolved lead that still has no program page or repo", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    xResolved: true,
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return new Response(JSON.stringify(oembedPayload(
        "<blockquote><p>Program <a href=\"https://t.co/prog\">https://t.co/prog</a></p></blockquote>",
      )), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url) === "https://t.co/prog") {
      return redirectTo("https://immunefi.com/bug-bounty/cowswap/information");
    }
    if (String(url).includes("immunefi.com")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.xResolved, true);
  assert.equal(stored.xOembedResolved, true);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards retries oEmbed backfill after transient failures and then stops", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    xResolved: true,
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  let calls = 0;
  env.GUILD_FETCH = async (url) => {
    if (!String(url).includes("/oembed")) {
      return new Response("unexpected " + url, { status: 500 });
    }
    calls += 1;
    if (calls === 1) return new Response("slow down", { status: 429 });
    if (calls === 2) return new Response("upstream", { status: 503 });
    return new Response("still down", { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "xOembedResolved"), false);
  assert.equal(stored.xOembedAttempts, 1);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "xOembedResolved"), false);
  assert.equal(stored.xOembedAttempts, 2);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.xOembedResolved, true);
  assert.equal(Object.hasOwn(stored, "xOembedAttempts"), false);
  assert.equal(stored.programUrl, "https://x.com/cowswap/status/111");
  assert.equal(calls, 3);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(calls, 3);
});

test("refreshLeadRewards does not overwrite an already stored program URL or repo during oEmbed backfill", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
    repo: "https://github.com/cowprotocol/contracts",
    xResolved: true,
    reward: "Severity Low Flat: $1,000 High Max: $10,000",
    rewardFloor: { amount: "1000", currency: "USD", source: "Low Flat: $1,000" },
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(seen.length, 0);
});

test("refreshLeadRewards ignores x.com, t.co, and platform or generic GitHub URLs in tweet entities", async () => {
  const { env, kv } = world();
  env.X_BEARER_TOKEN = "x-read-token";
  await writeLeadJobs(kv, [xOnlyLead()]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("api.x.com/2/tweets/111")) {
      return new Response(JSON.stringify({
        data: {
          text: "See https://t.co/self https://example.org/not-the-program https://t.co/prog",
          entities: {
            urls: [
              { url: "https://t.co/self", expanded_url: "https://x.com/cowswap/status/111" },
              { url: "https://t.co/short", expanded_url: "https://t.co/abc" },
              { url: "https://t.co/pic", expanded_url: "https://pic.twitter.com/media" },
              { url: "https://t.co/plat", expanded_url: "https://github.com/immunefi-team/Web3-Security-Library" },
              { url: "https://t.co/feat", expanded_url: "https://github.com/features" },
              { url: "https://t.co/prog", expanded_url: "https://immunefi.com/bug-bounty/cowswap/information" },
            ],
          },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("immunefi.com")) {
      return new Response(PROGRAM_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowswap/information");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.xResolved, true);
  assert.equal(seen.some((url) => url.includes("example.org")), false);
  assert.equal(seen.some((url) => url.includes("github.com/immunefi-team")), false);
  assert.equal(seen.some((url) => url.includes("github.com/features")), false);
});

const SCOPE_HTML_WITH_REPO = "<html><body>"
  + "<a href=\"https://github.com/immunefi-team/Web3-Security-Library\">Immunefi library</a>"
  + "<a href=\"https://github.com/sky-ecosystem/dss.git\">dss</a>"
  + "<p>Assets in scope</p></body></html>";

test("immunefiScopeUrl derives the scope page from Immunefi program URLs", () => {
  assert.equal(immunefiScopeUrl("https://immunefi.com/bug-bounty/sky"), "https://immunefi.com/bug-bounty/sky/scope/");
  assert.equal(immunefiScopeUrl("https://immunefi.com/bug-bounty/sky/"), "https://immunefi.com/bug-bounty/sky/scope/");
  assert.equal(immunefiScopeUrl("https://immunefi.com/bug-bounty/sky/information/"), "https://immunefi.com/bug-bounty/sky/scope/");
  assert.equal(immunefiScopeUrl("https://www.immunefi.com/bug-bounty/sky/information"), "https://immunefi.com/bug-bounty/sky/scope/");
  assert.equal(immunefiScopeUrl("https://immunefi.com/bug-bounty/sky/scope/"), "");
  assert.equal(immunefiScopeUrl("https://immunefi.com/bug-bounty/sky/scope"), "");
  assert.equal(immunefiScopeUrl("https://hackenproof.com/programs/1inch-web"), "");
  assert.equal(immunefiScopeUrl("https://github.com/sky-ecosystem/dss"), "");
});

test("refreshLeadRewards falls back to the Immunefi scope page when the program page has no repo", async () => {
  for (const programUrl of [
    "https://immunefi.com/bug-bounty/sky",
    "https://immunefi.com/bug-bounty/sky/information/",
  ]) {
    const { env, kv } = world();
    await writeLeadJobs(kv, [xOnlyLead({
      title: "Sky bug bounty",
      programUrl,
      sourceUrl: "https://x.com/sky/status/111",
      testMode: "unknown",
      repo: "",
    })]);
    const seen = [];
    env.GUILD_FETCH = async (url) => {
      seen.push(String(url));
      if (String(url).includes("/scope")) {
        return new Response(SCOPE_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
      }
      return new Response(SKY_HTML, { status: 200, headers: { "content-type": "text/html" } });
    };
    const result = await refreshLeadRewards(env, env.GUILD_FETCH);
    assert.equal(result.checked, 2);
    assert.equal(seen.some((url) => url === "https://immunefi.com/bug-bounty/sky/scope/"), true);
    const stored = (await readLeadJobs(kv))[0];
    assert.equal(stored.repo, "https://github.com/sky-ecosystem/dss");
    assert.equal(stored.testMode, "local");
    assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/sky-ecosystem\/dss\.git/);
    assert.equal(stored.repoChecked, true);
    assert.equal(stored.scopeRepoChecked, true);
    assert.ok(stored.workBrief.length <= 4000);
  }
});

test("refreshLeadRewards backfills a GitHub repo from the Immunefi scope page once", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    title: "Sky bug bounty",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
    sourceUrl: "https://x.com/sky/status/111",
    testMode: "unknown",
    repo: "",
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    return new Response(SCOPE_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
  };
  const result = await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(result.checked, 1);
  assert.deepEqual(seen, ["https://immunefi.com/bug-bounty/sky/scope/"]);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.repo, "https://github.com/sky-ecosystem/dss");
  assert.equal(stored.testMode, "local");
  assert.match(stored.workBrief, /Clone: git clone https:\/\/github.com\/sky-ecosystem\/dss\.git/);
  assert.equal(stored.scopeRepoChecked, true);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, 1);
});

test("refreshLeadRewards retries an Immunefi scope repo fetch after retryable 429 and 5xx responses", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [xOnlyLead({
    title: "Sky bug bounty",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
    repo: "",
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  let calls = 0;
  env.GUILD_FETCH = async (url) => {
    calls += 1;
    assert.equal(String(url), "https://immunefi.com/bug-bounty/sky/scope/");
    if (calls === 1) return new Response("slow down", { status: 429 });
    if (calls === 2) return new Response("upstream", { status: 503 });
    return new Response("still down", { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "scopeRepoChecked"), false);
  assert.equal(stored.scopeRepoAttempts, 1);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(Object.hasOwn(stored, "scopeRepoChecked"), false);
  assert.equal(stored.scopeRepoAttempts, 2);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.scopeRepoChecked, true);
  assert.equal(Object.hasOwn(stored, "scopeRepoAttempts"), false);
  assert.equal(stored.repo, "");
  assert.equal(calls, 3);
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(calls, 3);
});

test("refreshLeadRewards skips the Immunefi scope page when it is unnecessary", async () => {
  const cases = [
    liveWebLead({ reward: "", rewardFloor: null }),
    xOnlyLead({
      programUrl: "https://immunefi.com/bug-bounty/cowswap/information",
      repo: "https://github.com/cowprotocol/contracts",
      reward: "",
      rewardFloor: null,
      repoChecked: true,
    }),
    xOnlyLead({
      programUrl: "https://immunefi.com/bug-bounty/sky/information",
      repo: "",
      reward: "",
      rewardFloor: null,
      repoChecked: true,
      scopeRepoChecked: true,
    }),
  ];
  for (const job of cases) {
    const { env, kv } = world();
    await writeLeadJobs(kv, [job]);
    const seen = [];
    env.GUILD_FETCH = async (url) => {
      seen.push(String(url));
      return new Response(SCOPE_HTML_WITH_REPO, { status: 200, headers: { "content-type": "text/html" } });
    };
    await refreshLeadRewards(env, env.GUILD_FETCH);
    assert.equal(seen.some((url) => String(url).includes("/scope")), false);
  }
});

function sherlockLead(overrides = {}) {
  const post = "https://x.com/BugBountyFYI/status/333";
  return xOnlyLead({
    id: "lead-osero",
    keys: ["url:" + post, "title:osero"],
    title: "Osero Bug Bounty Program",
    payerName: "Sherlock",
    payLine: "up to $15,000 USDC",
    amounts: [{ amount: "15000", currency: "USDC", tier: "" }],
    workBrief: "Read " + post + ".",
    programUrl: post,
    sourceUrl: post,
    sourcePostUrl: post,
    task: "Osero Bug Bounty Program",
    platform: "sherlock",
    ...overrides,
  });
}

function sherlockListPage(items, nextPage = null) {
  return { page: 1, next_page: nextPage, items };
}

function sherlockDetail(overrides = {}) {
  return {
    id: 455,
    title: "Osero SDK and Swap API",
    payout: 15000,
    display_currency: "USDC",
    description: "Public SDK at https://github.com/osero-io/kit",
    covered_scope: [],
    extra_scope: [{ repo_name: "osero-io/kit", file_path: "packages/client/src/api.ts" }],
    url_scope: [{ url: "https://api.osero.org", name: "Osero Swap API" }],
    ...overrides,
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

test("sherlockBountyId reads Sherlock bug-bounty program URLs", () => {
  assert.equal(sherlockBountyId("https://audits.sherlock.xyz/bug-bounties/455"), "455");
  assert.equal(sherlockBountyId("https://audits.sherlock.xyz/bug-bounties/455/"), "455");
  assert.equal(sherlockBountyId("https://app.sherlock.xyz/audits/bug-bounties/233"), "233");
  assert.equal(sherlockBountyId("https://app.sherlock.xyz/bug-bounties/53"), "53");
  assert.equal(sherlockBountyId("https://immunefi.com/bug-bounty/sky"), "");
  assert.equal(sherlockBountyId("https://x.com/sherlock/status/1"), "");
});

test("refreshLeadRewards resolves X-only Sherlock leads through the list and detail API and caches the list", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    sherlockLead(),
    sherlockLead({
      id: "lead-inverse",
      keys: ["url:https://x.com/BugBountyFYI/status/444", "title:inverse finance"],
      title: "Inverse Finance",
      payLine: "up to $99,281 DOLA",
      amounts: [{ amount: "99281", currency: "DOLA", tier: "" }],
      programUrl: "https://x.com/BugBountyFYI/status/444",
      sourceUrl: "https://x.com/BugBountyFYI/status/444",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/444",
      task: "Inverse Finance",
    }),
  ]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties?page=1") {
      return jsonResponse(sherlockListPage([
        { id: 455, title: "Osero SDK and Swap API", payout: 15000, display_currency: "USDC" },
        { id: 233, title: "Inverse Finance", payout: 100000, display_currency: "DOLA" },
        { id: 56, title: "Usual Labs", payout: 16000000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail());
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/233") {
      return jsonResponse(sherlockDetail({
        id: 233,
        title: "Inverse Finance",
        payout: 100000,
        display_currency: "DOLA",
        description: "Codebase: https://github.com/InverseFinance/inverse-protocol",
        extra_scope: [],
        covered_scope: [{ repo_name: "InverseFinance/inverse-protocol" }],
      }));
    }
    if (String(url).includes("audits.sherlock.xyz/bug-bounties/")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  const osero = stored.find((row) => row.id === "lead-osero");
  const inverse = stored.find((row) => row.id === "lead-inverse");
  assert.equal(osero.programUrl, "https://audits.sherlock.xyz/bug-bounties/455");
  assert.equal(osero.repo, "https://github.com/osero-io/kit");
  assert.equal(osero.sherlockResolved, true);
  assert.equal(osero.testMode, "local");
  assert.match(osero.workBrief, /Clone: git clone https:\/\/github.com\/osero-io\/kit\.git/);
  assert.equal(inverse.programUrl, "https://audits.sherlock.xyz/bug-bounties/233");
  assert.equal(inverse.repo, "https://github.com/InverseFinance/inverse-protocol");
  assert.equal(inverse.sherlockResolved, true);
  assert.equal(seen.filter((url) => url.includes("/bug_bounties?page=")).length, 1);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards resolves a Sherlock bug-bounty URL by id without listing programs", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    programUrl: "https://app.sherlock.xyz/audits/bug-bounties/455",
    sourceUrl: "https://x.com/BugBountyFYI/status/333",
    testMode: "unknown",
    reward: "",
    rewardFloor: null,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail());
    }
    if (String(url).includes("sherlock.xyz/bug-bounties/455") || String(url).includes("sherlock.xyz/audits/bug-bounties/455")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://app.sherlock.xyz/audits/bug-bounties/455");
  assert.equal(stored.repo, "https://github.com/osero-io/kit");
  assert.equal(stored.sherlockResolved, true);
  assert.equal(seen.some((url) => url.includes("/bug_bounties?page=")), false);
  assert.equal(seen.some((url) => url === "https://mainnet-contest.sherlock.xyz/bug_bounties/455"), true);
});

test("refreshLeadRewards stamps sherlockResolved after a clean miss and retries 429 or 5xx", async () => {
  const miss = world();
  await writeLeadJobs(miss.kv, [sherlockLead({ title: "Unknown Sherlock Program", task: "Unknown Sherlock Program" })]);
  const missSeen = [];
  miss.env.GUILD_FETCH = async (url) => {
    missSeen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/bug_bounties?page=")) {
      return jsonResponse(sherlockListPage([
        { id: 455, title: "Osero SDK and Swap API", payout: 15000, display_currency: "USDC" },
      ]));
    }
    if (String(url).includes("/contests?page=")) {
      return jsonResponse(sherlockListPage([]));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  let stored = (await readLeadJobs(miss.kv))[0];
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(stored.programUrl, "https://x.com/BugBountyFYI/status/333");
  const missAgain = missSeen.length;
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  assert.equal(missSeen.length, missAgain);

  const retry = world();
  await writeLeadJobs(retry.kv, [sherlockLead()]);
  let calls = 0;
  retry.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/bug_bounties?page=")) {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      if (calls === 2) return new Response("upstream", { status: 503 });
      return jsonResponse(sherlockListPage([
        { id: 455, title: "Osero SDK and Swap API", payout: 15000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail());
    }
    if (String(url).includes("audits.sherlock.xyz/bug-bounties/455")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "sherlockResolved"), false);
  assert.equal(stored.repo, "");
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "sherlockResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.repo, "https://github.com/osero-io/kit");
  assert.equal(calls, 3);
});

test("refreshLeadRewards does not overwrite an existing Sherlock repo or program URL", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    programUrl: "https://audits.sherlock.xyz/bug-bounties/455",
    repo: "https://github.com/osero-io/existing",
    sourceUrl: "https://x.com/BugBountyFYI/status/333",
    testMode: "local",
    reward: "",
    rewardFloor: null,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail());
    }
    return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties/455");
  assert.equal(stored.repo, "https://github.com/osero-io/existing");
});

test("refreshLeadRewards does not match ambiguous or unrelated Sherlock titles", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    sherlockLead({
      id: "lead-usual",
      title: "Usual",
      task: "Usual",
      keys: ["url:https://x.com/BugBountyFYI/status/555", "title:usual"],
      programUrl: "https://x.com/BugBountyFYI/status/555",
      sourceUrl: "https://x.com/BugBountyFYI/status/555",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/555",
    }),
    sherlockLead({
      id: "lead-finance",
      title: "Finance bug bounty",
      task: "Finance bug bounty",
      keys: ["url:https://x.com/BugBountyFYI/status/666", "title:finance"],
      programUrl: "https://x.com/BugBountyFYI/status/666",
      sourceUrl: "https://x.com/BugBountyFYI/status/666",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/666",
    }),
  ]);
  env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/bug_bounties?page=")) {
      return jsonResponse(sherlockListPage([
        { id: 56, title: "Usual Labs", payout: 16000000, display_currency: "USDC" },
        { id: 227, title: "Usual - Fira UZR (Usual Zero Rate) module", payout: 100000, display_currency: "USDC" },
        { id: 233, title: "Inverse Finance", payout: 100000, display_currency: "DOLA" },
        { id: 102, title: "40acres Finance Update June 30th", payout: 50000, display_currency: "USDC" },
      ]));
    }
    if (String(url).includes("/contests?page=")) {
      return jsonResponse(sherlockListPage([]));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  for (const job of stored) {
    assert.equal(job.repo, "");
    assert.equal(String(job.programUrl).includes("x.com"), true);
    assert.equal(job.sherlockResolved, true);
  }
});

const OSERO_REWARD_DESCRIPTION = [
  "# Osero SDK and Swap API Bug Bounty Program",
  "Public SDK at https://github.com/osero-io/kit",
  "## Reward Structure",
  "### Reward Amounts",
  "Rewards will be paid in USDC according to the following structure:",
  "| Severity Level | Reward Range |",
  "| --- | --- |",
  "| Critical | 7,500 USD - 15,000 USD |",
  "| High | 1,500 USD - 3,500 USD |",
  "| Medium | 500 USD - 1,000 USD |",
  "| Low | 100 USD - 250 USD |",
].join("\n");

const USUAL_MAX_DESCRIPTION = [
  "## Reward Amounts",
  "### Critical",
  "- $16,000,000 maximum payout",
  "- Payout shall not exceed 10% of funds at risk at time of submission",
  "### High",
  "- Discretionary - High severity payouts will be determined case-by-case.",
].join("\n");

test("refreshLeadRewards extracts a stated Sherlock reward floor from description and display_currency", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    programUrl: "https://audits.sherlock.xyz/bug-bounties/455",
    sourceUrl: "https://x.com/BugBountyFYI/status/333",
    reward: "",
    rewardFloor: null,
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail({
        description: OSERO_REWARD_DESCRIPTION,
        payout: 15000,
        display_currency: "USDC",
      }));
    }
    if (String(url).includes("sherlock.xyz/bug-bounties/455")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.sherlockRewardResolved, true);
  assert.match(String(stored.reward), /Low/);
  assert.match(String(stored.reward), /100 USD/);
  assert.equal(stored.rewardFloor.amount, "100");
  assert.equal(stored.rewardFloor.currency, "USD");
  assert.equal(statedRewardFloor(stored).amount, "100");
});

test("refreshLeadRewards does not fabricate a Sherlock floor from a maximum cap alone", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    id: "lead-usual-labs",
    title: "Usual Labs bug bounty",
    task: "Usual Labs bug bounty",
    programUrl: "https://audits.sherlock.xyz/bug-bounties/56",
    sourceUrl: "https://x.com/BugBountyFYI/status/333",
    payLine: "up to $16,000,000 USDC",
    amounts: [{ amount: "16000000", currency: "USDC", tier: "" }],
    reward: "",
    rewardFloor: null,
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/56") {
      return jsonResponse(sherlockDetail({
        id: 56,
        title: "Usual Labs",
        payout: 16000000,
        display_currency: "USDC",
        description: USUAL_MAX_DESCRIPTION,
        extra_scope: [{ repo_name: "usual-dao/usual-contracts" }],
        url_scope: [],
      }));
    }
    if (String(url).includes("sherlock.xyz/bug-bounties/56")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.sherlockResolved, true);
  assert.match(String(stored.reward), /maximum payout/);
  assert.equal(stored.rewardFloor, null);
  assert.equal(statedRewardFloor(stored), null);
});

test("refreshLeadRewards refreshes an already sherlockResolved lead once when rewardFloor is missing", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    programUrl: "https://audits.sherlock.xyz/bug-bounties/455",
    repo: "https://github.com/osero-io/kit",
    sourceUrl: "https://x.com/BugBountyFYI/status/333",
    testMode: "local",
    sherlockResolved: true,
    rewardFloor: null,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/455") {
      return jsonResponse(sherlockDetail({ description: OSERO_REWARD_DESCRIPTION }));
    }
    if (String(url).includes("sherlock.xyz/bug-bounties/455")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.sherlockRewardResolved, true);
  assert.equal(stored.rewardFloor.amount, "100");
  assert.equal(stored.rewardFloor.currency, "USD");
  assert.equal(seen.filter((url) => url === "https://mainnet-contest.sherlock.xyz/bug_bounties/455").length, 1);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.rewardFloor.amount, "100");
  assert.equal(seen.length, again);
});

test("refreshLeadRewards resolves a Sherlock lead from the contests API when bug_bounties has no match", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    id: "lead-mezzanine",
    keys: ["url:https://x.com/BugBountyFYI/status/901", "title:mezzanine"],
    title: "Mezzanine bug bounty",
    task: "Mezzanine bug bounty",
    payLine: "up to $250,000 USDC",
    amounts: [{ amount: "250000", currency: "USDC", tier: "" }],
    programUrl: "https://x.com/BugBountyFYI/status/901",
    sourceUrl: "https://x.com/BugBountyFYI/status/901",
    sourcePostUrl: "https://x.com/BugBountyFYI/status/901",
    workBrief: "Read https://x.com/BugBountyFYI/status/901.",
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/bug_bounties?page=")) {
      return jsonResponse(sherlockListPage([
        { id: 455, title: "Osero SDK and Swap API", payout: 15000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/contests?page=1") {
      return jsonResponse(sherlockListPage([
        { id: 901, title: "Mezzanine", type_label: "Public Bug Bounty", private: false, rewards: 250000, token: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/contests/901") {
      return jsonResponse({
        id: 901,
        title: "Mezzanine",
        rewards: 250000,
        token: "USDC",
        type_label: "Public Bug Bounty",
        description: [
          "# Mezzanine contest details",
          "Code: https://github.com/mezzanine-finance/mezzanine-core",
          "## Reward Amounts",
          "| Severity | Reward |",
          "| --- | --- |",
          "| Critical | 50,000 USD - 250,000 USD |",
          "| High | 10,000 USD - 25,000 USD |",
          "| Medium | 2,000 USD - 5,000 USD |",
          "| Low | 500 USD - 1,000 USD |",
        ].join("\n"),
      });
    }
    if (String(url).includes("audits.sherlock.xyz/contests/901")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/contests/901");
  assert.equal(stored.repo, "https://github.com/mezzanine-finance/mezzanine-core");
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.testMode, "local");
  assert.equal(stored.rewardFloor.amount, "500");
  assert.equal(stored.rewardFloor.currency, "USD");
  assert.equal(seen.some((url) => url.includes("/bug_bounties?page=")), true);
  assert.equal(seen.some((url) => url === "https://mainnet-contest.sherlock.xyz/contests?page=1"), true);
  const overview = await adminOverview(env);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-mezzanine"), false);
});

test("refreshLeadRewards classifies a live-only Sherlock program without leaking it as a repo-backed job", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [sherlockLead({
    id: "lead-sherlock-live",
    keys: ["url:https://x.com/BugBountyFYI/status/902", "title:live swap api"],
    title: "Live Swap API bug bounty",
    task: "Live Swap API bug bounty",
    programUrl: "https://x.com/BugBountyFYI/status/902",
    sourceUrl: "https://x.com/BugBountyFYI/status/902",
    sourcePostUrl: "https://x.com/BugBountyFYI/status/902",
    workBrief: "Read https://x.com/BugBountyFYI/status/902.",
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/bug_bounties?page=")) {
      return jsonResponse(sherlockListPage([
        { id: 880, title: "Live Swap API", payout: 15000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/880") {
      return jsonResponse(sherlockDetail({
        id: 880,
        title: "Live Swap API",
        payout: 15000,
        display_currency: "USDC",
        description: OSERO_REWARD_DESCRIPTION.replace("Public SDK at https://github.com/osero-io/kit", "Hosted API only."),
        extra_scope: [],
        covered_scope: [],
        url_scope: [{ url: "https://api.example-live.org", name: "Live Swap API" }],
      }));
    }
    if (String(url).includes("audits.sherlock.xyz/bug-bounties/880")) {
      return new Response("<html><p>No reward table and no repository</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties/880");
  assert.equal(stored.repo, "");
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.testMode, "live");
  assert.equal(stored.rewardFloor.amount, "100");
  const overview = await adminOverview(env);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-sherlock-live"), false);
  assert.equal(overview.overview.eligibility.paid.reasons.live >= 1, true);
  assert.equal((overview.overview.nextJobOrder || []).some((row) => row.id === "lead-sherlock-live"), false);
});

function intigritiLead(overrides = {}) {
  const post = "https://x.com/BugBountyFYI/status/777";
  return xOnlyLead({
    id: "lead-035914092c6b51b3",
    keys: ["url:" + post, "title:truelayer"],
    title: "TrueLayer bug bounty",
    payerName: "Intigriti",
    payLine: "",
    amounts: [],
    workBrief: "Read " + post + ".",
    programUrl: post,
    sourceUrl: post,
    sourcePostUrl: post,
    task: "TrueLayer bug bounty",
    platform: "intigriti",
    amount: null,
    currency: null,
    ...overrides,
  });
}

function intigritiCatalog() {
  return [
    {
      companyHandle: "truelayer",
      handle: "truelayervdp",
      name: "TrueLayer VDP",
      companyName: "TrueLayer",
      minBounty: { value: 0, currency: "EUR" },
      maxBounty: { value: 0, currency: "EUR" },
      status: 3,
    },
    {
      companyHandle: "truelayer",
      handle: "truelayer",
      name: "TrueLayer",
      companyName: "TrueLayer",
      minBounty: { value: 75, currency: "EUR" },
      maxBounty: { value: 6000, currency: "EUR" },
      status: 4,
    },
    {
      companyHandle: "lansweeper",
      handle: "lansweeper1",
      name: "Lansweeper Bug Bounty Program",
      companyName: "Lansweeper",
      minBounty: { value: 50, currency: "EUR" },
      maxBounty: { value: 2000, currency: "EUR" },
      status: 4,
    },
  ];
}

function intigritiDetail(overrides = {}) {
  return {
    companyHandle: "truelayer",
    handle: "truelayer",
    name: "TrueLayer",
    companyName: "TrueLayer",
    minBounty: { value: 75, currency: "EUR" },
    maxBounty: { value: 6000, currency: "EUR" },
    description: "Public SDKs for TrueLayer.",
    assetsCollection: [{
      content: {
        assetsAndGroups: [
          { name: "https://github.com/intigriti/misconfig", description: "platform docs" },
          { name: "https://github.com/TrueLayer/truelayer-dotnet", description: "SDK" },
          { name: "https://github.com/TrueLayer/truelayer-java", description: "SDK" },
          { name: "api.truelayer.com", description: "live API" },
        ],
      },
    }],
    inScopes: [{ content: { content: "See https://github.com/TrueLayer/truelayer-signing and https://github.com/TrueLayer/truelayer-rust" } }],
    ...overrides,
  };
}

function oversizedIntigritiDetail() {
  const detail = intigritiDetail();
  detail.padding = "x".repeat(270000);
  return detail;
}

test("intigritiProgramPath reads Intigriti program URLs", () => {
  assert.deepEqual(intigritiProgramPath("https://app.intigriti.com/programs/truelayer/truelayer/detail"), {
    companyHandle: "truelayer",
    handle: "truelayer",
  });
  assert.deepEqual(intigritiProgramPath("https://app.intigriti.com/researcher/programs/lansweeper/lansweeper1/detail"), {
    companyHandle: "lansweeper",
    handle: "lansweeper1",
  });
  assert.equal(intigritiProgramPath("https://immunefi.com/bug-bounty/sky"), null);
  assert.equal(intigritiProgramPath("https://x.com/intigriti/status/1"), null);
  assert.deepEqual(intigritiProgramPath("https://app.intigriti.com/programs/uz leuven/uzleuven/detail"), {
    companyHandle: "uz leuven",
    handle: "uzleuven",
  });
  assert.deepEqual(intigritiProgramPath("https://app.intigriti.com/programs/uz%20leuven/uzleuven/detail"), {
    companyHandle: "uz leuven",
    handle: "uzleuven",
  });
});

test("refreshLeadRewards matches a paid Intigriti program over a 0-EUR VDP and fills rewards and GitHub repos", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    intigritiLead(),
    intigritiLead({
      id: "lead-truelayer-url",
      keys: ["url:https://x.com/BugBountyFYI/status/778", "title:truelayer paid"],
      title: "TrueLayer",
      programUrl: "https://x.com/BugBountyFYI/status/778",
      sourceUrl: "https://x.com/BugBountyFYI/status/778",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/778",
      task: "TrueLayer",
    }),
  ]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      return jsonResponse(intigritiCatalog());
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs/truelayer/truelayer") {
      return jsonResponse(oversizedIntigritiDetail());
    }
    if (String(url).includes("intigriti.com/programs/truelayer/truelayer")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  for (const job of stored) {
    assert.equal(job.programUrl, "https://app.intigriti.com/programs/truelayer/truelayer/detail");
    assert.equal(job.repo, "https://github.com/TrueLayer/truelayer-dotnet");
    assert.equal(job.intigritiResolved, true);
    assert.equal(job.testMode, "local");
    assert.equal(job.amount, "75");
    assert.equal(job.currency, "EUR");
    assert.equal(job.rewardFloor.amount, "75");
    assert.equal(job.rewardFloor.currency, "EUR");
    assert.match(String(job.payLine), /75/);
    assert.match(String(job.payLine), /6000/);
    assert.match(String(job.payLine), /EUR/);
    assert.equal(quotedBounty(job).amount, "75");
    assert.equal(quotedBounty(job).currency, "EUR");
    assert.match(job.workBrief, /Clone: git clone https:\/\/github.com\/TrueLayer\/truelayer-dotnet\.git/);
  }
  assert.equal(seen.filter((url) => url === "https://app.intigriti.com/api/core/public/programs").length, 1);
  assert.equal(seen.some((url) => url.includes("/truelayer/truelayervdp")), false);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards classifies a live-only Intigriti program without leaking it as a repo-backed job", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [intigritiLead({
    id: "lead-9b0091111c6709a6",
    keys: ["url:https://x.com/BugBountyFYI/status/779", "title:lansweeper"],
    title: "Lansweeper Bug Bounty Program",
    programUrl: "https://x.com/BugBountyFYI/status/779",
    sourceUrl: "https://x.com/BugBountyFYI/status/779",
    sourcePostUrl: "https://x.com/BugBountyFYI/status/779",
    task: "Lansweeper Bug Bounty Program",
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      return jsonResponse(intigritiCatalog());
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs/lansweeper/lansweeper1") {
      return jsonResponse({
        companyHandle: "lansweeper",
        handle: "lansweeper1",
        name: "Lansweeper Bug Bounty Program",
        companyName: "Lansweeper",
        minBounty: { value: 50, currency: "EUR" },
        maxBounty: { value: 2000, currency: "EUR" },
        assetsCollection: [{ content: { assetsAndGroups: [{ name: "app.lansweeper.com", description: "cloud console" }] } }],
        inScopes: [{ content: { content: "Test the live Lansweeper cloud application." } }],
      });
    }
    if (String(url).includes("intigriti.com/programs/lansweeper/lansweeper1")) {
      return new Response("<html><p>No reward table and no repository</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://app.intigriti.com/programs/lansweeper/lansweeper1/detail");
  assert.equal(stored.repo, "");
  assert.equal(stored.intigritiResolved, true);
  assert.equal(stored.testMode, "live");
  assert.equal(stored.amount, "50");
  assert.equal(stored.currency, "EUR");
  assert.equal(stored.rewardFloor.amount, "50");
  assert.equal(stored.rewardFloor.currency, "EUR");
  const overview = await adminOverview(env);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-9b0091111c6709a6"), false);
  assert.equal(overview.overview.eligibility.paid.reasons.live >= 1, true);
  assert.equal((overview.overview.nextJobOrder || []).some((row) => row.id === "lead-9b0091111c6709a6"), false);
});

test("refreshLeadRewards caches the Intigriti catalog and fails gracefully on non-200 or malformed responses", async () => {
  const miss = world();
  await writeLeadJobs(miss.kv, [intigritiLead({ title: "Unknown Intigriti Program", task: "Unknown Intigriti Program" })]);
  const missSeen = [];
  miss.env.GUILD_FETCH = async (url) => {
    missSeen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      return jsonResponse(intigritiCatalog());
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  let stored = (await readLeadJobs(miss.kv))[0];
  assert.equal(stored.intigritiResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(stored.programUrl, "https://x.com/BugBountyFYI/status/777");
  const missAgain = missSeen.length;
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  assert.equal(missSeen.length, missAgain);

  const malformed = world();
  await writeLeadJobs(malformed.kv, [intigritiLead()]);
  malformed.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      return new Response("{not-json", { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(malformed.env, malformed.env.GUILD_FETCH);
  stored = (await readLeadJobs(malformed.kv))[0];
  assert.equal(stored.intigritiResolved, true);
  assert.equal(String(stored.programUrl).includes("x.com"), true);

  const retry = world();
  await writeLeadJobs(retry.kv, [intigritiLead()]);
  let calls = 0;
  retry.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      if (calls === 2) return new Response("upstream", { status: 503 });
      return jsonResponse(intigritiCatalog());
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs/truelayer/truelayer") {
      return jsonResponse(intigritiDetail());
    }
    if (String(url).includes("intigriti.com/programs/truelayer/truelayer")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "intigritiResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "intigritiResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(stored.intigritiResolved, true);
  assert.equal(stored.repo, "https://github.com/TrueLayer/truelayer-dotnet");
  assert.equal(calls, 3);
});

test("refreshLeadRewards resolves an Intigriti program URL by handle without listing programs", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [intigritiLead({
    programUrl: "https://app.intigriti.com/programs/truelayer/truelayer/detail",
    sourceUrl: "https://x.com/BugBountyFYI/status/777",
    testMode: "live",
    reward: "",
    rewardFloor: null,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://app.intigriti.com/api/core/public/programs/truelayer/truelayer") {
      return jsonResponse(intigritiDetail());
    }
    if (String(url).includes("intigriti.com/programs/truelayer/truelayer")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://app.intigriti.com/programs/truelayer/truelayer/detail");
  assert.equal(stored.repo, "https://github.com/TrueLayer/truelayer-dotnet");
  assert.equal(stored.intigritiResolved, true);
  assert.equal(seen.some((url) => url === "https://app.intigriti.com/api/core/public/programs"), false);
});

function bugcrowdLead(overrides = {}) {
  const post = "https://x.com/BugBountyFYI/status/888";
  return xOnlyLead({
    id: "lead-fireblocks-mpc",
    keys: ["url:" + post, "title:fireblocks mpc"],
    title: "Fireblocks MPC Managed Bug Bounty Engagement",
    payerName: "Bugcrowd",
    payLine: "",
    amounts: [],
    workBrief: "Read " + post + ".",
    programUrl: post,
    sourceUrl: post,
    sourcePostUrl: post,
    task: "Fireblocks MPC Managed Bug Bounty Engagement",
    platform: "bugcrowd",
    amount: null,
    currency: null,
    ...overrides,
  });
}

function bugcrowdSearch(engagements, totalCount = engagements.length) {
  return { engagements, paginationMeta: { limit: 24, totalCount } };
}

function fireblocksEngagements() {
  return [
    {
      name: "Fireblocks Web Managed Bug Bounty Engagement",
      tagline: "Fireblocks is a user-friendly platform.",
      briefUrl: "/engagements/fireblocks-mbb-og",
      rewardSummary: { minReward: "$20", maxReward: "$12,000", summary: "$20 - $12,000" },
      accessStatus: "open",
    },
    {
      name: "Fireblocks MPC Managed Bug Bounty Engagement",
      tagline: "Fireblocks is a user-friendly platform.",
      briefUrl: "/engagements/fireblocks-mbb-og2",
      rewardSummary: { minReward: "$200", maxReward: "$150,000", summary: "$200 - $150,000" },
      accessStatus: "open",
    },
    {
      name: "Zendesk Managed Bug Bounty Engagement",
      briefUrl: "/engagements/zendesk",
      rewardSummary: { minReward: "$100", maxReward: "$50,000", summary: "$100 - $50,000" },
      accessStatus: "open",
    },
  ];
}

function aivenEngagement() {
  return {
    name: "Aiven Managed Bug Bounty",
    briefUrl: "/engagements/aiven-mbb-og",
    rewardSummary: { minReward: "$50", maxReward: "$25,000", summary: "$50 - $25,000" },
    accessStatus: "open",
  };
}

function bugcrowdProgramHtml(slug, uuid) {
  return "<html><script>{\"getBriefVersionDocument\":\"/engagements/" + slug + "/changelog/" + uuid + "\"}</script></html>";
}

function fireblocksChangelog() {
  return {
    id: "11ef7ff2-db1e-4c0d-90b6-b530d08857b7",
    data: {
      brief: { name: "Fireblocks MPC Managed Bug Bounty Engagement", description: "MPC library." },
      scope: [{
        name: "In scope",
        inScope: true,
        descriptionHtml: "<p>This repository contains Fireblocks C++ MPC.</p>",
        targets: [{ name: "github.com/fireblocks/mpc-lib", uri: "https://github.com/fireblocks/mpc-lib" }],
      }],
    },
  };
}

function aivenChangelog() {
  return {
    id: "326ffefd-402d-4c50-a6c5-490f1286413a",
    data: {
      brief: { name: "Aiven Managed Bug Bounty", description: "Cloud data platform." },
      scope: [
        {
          name: "Aiven Open Source Repositories",
          inScope: true,
          targets: [
            { name: "github.com/Aiven-Open", uri: "https://github.com/Aiven-Open" },
            { name: "github.com/Aiven", uri: "https://github.com/Aiven" },
          ],
        },
        {
          name: "Website Console",
          inScope: true,
          targets: [{ name: "console.aiven.io", uri: "https://console.aiven.io/login" }],
        },
        {
          name: "Out of Scope",
          inScope: false,
          targets: [{ name: "github.com/Aiven-Labs/secret", uri: "https://github.com/Aiven-Labs/secret" }],
        },
      ],
    },
  };
}

test("bugcrowdEngagementSlug and bugcrowdChangelogPath read public Bugcrowd URLs", () => {
  assert.equal(bugcrowdEngagementSlug("https://bugcrowd.com/engagements/fireblocks-mbb-og2"), "fireblocks-mbb-og2");
  assert.equal(bugcrowdEngagementSlug("https://www.bugcrowd.com/engagements/aiven-mbb-og/"), "aiven-mbb-og");
  assert.equal(bugcrowdEngagementSlug("https://bugcrowd.com/aiven-mbb-og"), "aiven-mbb-og");
  assert.equal(bugcrowdEngagementSlug("https://immunefi.com/bug-bounty/sky"), "");
  assert.equal(bugcrowdEngagementSlug("https://x.com/bugcrowd/status/1"), "");
  const html = "prefix &quot;getBriefVersionDocument&quot;:&quot;/engagements/fireblocks-mbb-og2/changelog/11ef7ff2-db1e-4c0d-90b6-b530d08857b7&quot;";
  assert.equal(
    bugcrowdChangelogPath(html, "fireblocks-mbb-og2"),
    "/engagements/fireblocks-mbb-og2/changelog/11ef7ff2-db1e-4c0d-90b6-b530d08857b7",
  );
  assert.equal(bugcrowdChangelogPath(html, "aiven-mbb-og"), "");
  assert.equal(bugcrowdChangelogPath("<html><p>No changelog</p></html>", "fireblocks-mbb-og2"), "");
});

test("refreshLeadRewards matches the Fireblocks MPC Bugcrowd program and fills rewards and the GitHub repo", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    bugcrowdLead(),
    bugcrowdLead({
      id: "lead-aiven",
      keys: ["url:https://x.com/BugBountyFYI/status/889", "title:aiven"],
      title: "Aiven Managed Bug Bounty",
      programUrl: "https://x.com/BugBountyFYI/status/889",
      sourceUrl: "https://x.com/BugBountyFYI/status/889",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/889",
      task: "Aiven Managed Bug Bounty",
    }),
  ]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).startsWith("https://bugcrowd.com/engagements.json?category=bug_bounty&search=Fireblocks")) {
      return jsonResponse(bugcrowdSearch(fireblocksEngagements()));
    }
    if (String(url).startsWith("https://bugcrowd.com/engagements.json?category=bug_bounty&search=Aiven")) {
      return jsonResponse(bugcrowdSearch([
        aivenEngagement(),
        { name: "Cash App", briefUrl: "/engagements/cashapp", rewardSummary: { minReward: "$100", maxReward: "$18,000" }, accessStatus: "open" },
      ]));
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2") {
      return new Response(bugcrowdProgramHtml("fireblocks-mbb-og2", "11ef7ff2-db1e-4c0d-90b6-b530d08857b7"), { status: 200, headers: { "content-type": "text/html" } });
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2/changelog/11ef7ff2-db1e-4c0d-90b6-b530d08857b7.json") {
      return jsonResponse(fireblocksChangelog());
    }
    if (String(url) === "https://bugcrowd.com/engagements/aiven-mbb-og") {
      return new Response(bugcrowdProgramHtml("aiven-mbb-og", "326ffefd-402d-4c50-a6c5-490f1286413a"), { status: 200, headers: { "content-type": "text/html" } });
    }
    if (String(url) === "https://bugcrowd.com/engagements/aiven-mbb-og/changelog/326ffefd-402d-4c50-a6c5-490f1286413a.json") {
      return jsonResponse(aivenChangelog());
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  const fireblocks = stored.find((row) => row.id === "lead-fireblocks-mpc");
  const aiven = stored.find((row) => row.id === "lead-aiven");
  assert.equal(fireblocks.programUrl, "https://bugcrowd.com/engagements/fireblocks-mbb-og2");
  assert.equal(fireblocks.repo, "https://github.com/fireblocks/mpc-lib");
  assert.equal(fireblocks.bugcrowdResolved, true);
  assert.equal(fireblocks.testMode, "local");
  assert.equal(fireblocks.amount, "200");
  assert.equal(fireblocks.currency, "USD");
  assert.equal(fireblocks.rewardFloor.amount, "200");
  assert.equal(fireblocks.rewardFloor.currency, "USD");
  assert.match(String(fireblocks.payLine), /200/);
  assert.match(String(fireblocks.payLine), /150000/);
  assert.match(fireblocks.workBrief, /Clone: git clone https:\/\/github.com\/fireblocks\/mpc-lib\.git/);
  assert.equal(quotedBounty(fireblocks).amount, "200");
  assert.equal(aiven.programUrl, "https://bugcrowd.com/engagements/aiven-mbb-og");
  assert.equal(aiven.repo, "");
  assert.equal(aiven.bugcrowdResolved, true);
  assert.equal(aiven.testMode, "live");
  assert.equal(aiven.amount, "50");
  assert.equal(aiven.currency, "USD");
  assert.equal(aiven.rewardFloor.amount, "50");
  const overview = await adminOverview(env);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-aiven"), false);
  assert.equal(overview.overview.eligibility.paid.reasons.live >= 1, true);
  assert.equal((overview.overview.nextJobOrder || []).some((row) => row.id === "lead-aiven"), false);
  assert.equal(seen.some((url) => url.includes("/engagements/fireblocks-mbb-og") && !url.includes("og2")), false);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards resolves a Bugcrowd program URL by slug and marks invite-only engagements closed", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [bugcrowdLead({
    programUrl: "https://bugcrowd.com/engagements/fireblocks-mbb-og2",
    sourceUrl: "https://x.com/BugBountyFYI/status/888",
    testMode: "live",
    reward: "",
    rewardFloor: null,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).startsWith("https://bugcrowd.com/engagements.json?category=bug_bounty&search=")) {
      return jsonResponse(bugcrowdSearch([{
        ...fireblocksEngagements()[1],
        accessStatus: "invite_only",
      }]));
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2") {
      return new Response(bugcrowdProgramHtml("fireblocks-mbb-og2", "11ef7ff2-db1e-4c0d-90b6-b530d08857b7"), { status: 200, headers: { "content-type": "text/html" } });
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2/changelog/11ef7ff2-db1e-4c0d-90b6-b530d08857b7.json") {
      return jsonResponse(fireblocksChangelog());
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://bugcrowd.com/engagements/fireblocks-mbb-og2");
  assert.equal(stored.repo, "https://github.com/fireblocks/mpc-lib");
  assert.equal(stored.bugcrowdResolved, true);
  assert.equal(stored.open, false);
  assert.equal(stored.amount, "200");
});

test("refreshLeadRewards stamps bugcrowdResolved after a clean miss and retries 429 or 5xx", async () => {
  const miss = world();
  await writeLeadJobs(miss.kv, [bugcrowdLead({ title: "Unknown Bugcrowd Program", task: "Unknown Bugcrowd Program" })]);
  const missSeen = [];
  miss.env.GUILD_FETCH = async (url) => {
    missSeen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/engagements.json")) {
      return jsonResponse(bugcrowdSearch(fireblocksEngagements()));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  let stored = (await readLeadJobs(miss.kv))[0];
  assert.equal(stored.bugcrowdResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(stored.programUrl, "https://x.com/BugBountyFYI/status/888");
  const missAgain = missSeen.length;
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  assert.equal(missSeen.length, missAgain);

  const malformed = world();
  await writeLeadJobs(malformed.kv, [bugcrowdLead()]);
  malformed.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/engagements.json")) {
      return new Response("{not-json", { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(malformed.env, malformed.env.GUILD_FETCH);
  stored = (await readLeadJobs(malformed.kv))[0];
  assert.equal(stored.bugcrowdResolved, true);
  assert.equal(String(stored.programUrl).includes("x.com"), true);

  const retry = world();
  await writeLeadJobs(retry.kv, [bugcrowdLead()]);
  let calls = 0;
  retry.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/engagements.json")) {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      if (calls === 2) return new Response("upstream", { status: 503 });
      return jsonResponse(bugcrowdSearch(fireblocksEngagements()));
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2") {
      return new Response(bugcrowdProgramHtml("fireblocks-mbb-og2", "11ef7ff2-db1e-4c0d-90b6-b530d08857b7"), { status: 200, headers: { "content-type": "text/html" } });
    }
    if (String(url).includes("/changelog/")) {
      return jsonResponse(fireblocksChangelog());
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "bugcrowdResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "bugcrowdResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(stored.bugcrowdResolved, true);
  assert.equal(stored.repo, "https://github.com/fireblocks/mpc-lib");
  assert.equal(calls, 3);
});

test("refreshLeadRewards does not match ambiguous Bugcrowd titles or overwrite a stored repo", async () => {
  const ambiguous = world();
  await writeLeadJobs(ambiguous.kv, [bugcrowdLead({
    title: "Fireblocks",
    task: "Fireblocks",
  })]);
  ambiguous.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).includes("/engagements.json")) {
      return jsonResponse(bugcrowdSearch(fireblocksEngagements()));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(ambiguous.env, ambiguous.env.GUILD_FETCH);
  let stored = (await readLeadJobs(ambiguous.kv))[0];
  assert.equal(stored.bugcrowdResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(String(stored.programUrl).includes("x.com"), true);

  const kept = world();
  await writeLeadJobs(kept.kv, [bugcrowdLead({
    programUrl: "https://bugcrowd.com/engagements/fireblocks-mbb-og2",
    repo: "https://github.com/fireblocks/existing",
    sourceUrl: "https://x.com/BugBountyFYI/status/888",
    testMode: "local",
    reward: "",
    rewardFloor: null,
    amount: null,
    currency: null,
    payLine: "",
    amounts: [],
    repoChecked: true,
  })]);
  kept.env.GUILD_FETCH = async (url) => {
    if (String(url).startsWith("https://bugcrowd.com/engagements.json")) {
      return jsonResponse(bugcrowdSearch(fireblocksEngagements()));
    }
    if (String(url) === "https://bugcrowd.com/engagements/fireblocks-mbb-og2") {
      return new Response(bugcrowdProgramHtml("fireblocks-mbb-og2", "11ef7ff2-db1e-4c0d-90b6-b530d08857b7"), { status: 200, headers: { "content-type": "text/html" } });
    }
    if (String(url).includes("/changelog/")) {
      return jsonResponse(fireblocksChangelog());
    }
    return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  await refreshLeadRewards(kept.env, kept.env.GUILD_FETCH);
  stored = (await readLeadJobs(kept.kv))[0];
  assert.equal(stored.programUrl, "https://bugcrowd.com/engagements/fireblocks-mbb-og2");
  assert.equal(stored.repo, "https://github.com/fireblocks/existing");
});

function hackenproofLead(overrides = {}) {
  const post = "https://x.com/BugBountyFYI/status/990";
  return xOnlyLead({
    id: "lead-phemex",
    keys: ["url:" + post, "title:phemex"],
    title: "Phemex bug bounty",
    payerName: "HackenProof",
    payLine: "$500,000 USD",
    amounts: [{ amount: "500000", currency: "USD", tier: "" }],
    workBrief: "Read " + post + ".",
    programUrl: post,
    sourceUrl: post,
    sourcePostUrl: post,
    task: "Phemex bug bounty",
    platform: "hackenproof",
    amount: "500000",
    currency: "USD",
    ...overrides,
  });
}

function hackenproofHtml(links, payload) {
  return "<html><body>"
    + links.map((href) => "<a href=\"" + href + "\">" + href + "</a>").join("")
    + "<script id=\"__NUXT_DATA__\" type=\"application/json\">" + JSON.stringify(payload) + "</script>"
    + "</body></html>";
}

function phemexSearchHtml() {
  return hackenproofHtml(
    ["/programs/near-web", "/programs/phemex-web-and-mobile", "/programs/1inch-web"],
    [
      {},
      { slug: "near-web", name: "NEAR Web", reward: "$50,000" },
      { slug: "phemex-web-and-mobile", name: "Phemex Web & Mobile", reward: "$500,000" },
      { slug: "1inch-web", name: "1inch Web", reward: "$50,000" },
    ],
  );
}

function auditCatalogHtml() {
  return hackenproofHtml(
    ["/audit-programs/hsuite-web-dualdefense-audit", "/audit-programs/beldex-audit-contest"],
    [
      {},
      { slug: "hsuite-web-dualdefense-audit", name: "Hsuite Web DualDefense Audit", reward: "$10,000", repoUrl: "" },
      {
        slug: "beldex-audit-contest",
        name: "Beldex Audit Contest",
        reward: "$40,000",
        repoUrl: "https://github.com/Beldex-Coin/beldex/commit/51bdf7030e724e7e6defac0c103024432be80188",
      },
    ],
  );
}

function phemexDetailHtml() {
  return hackenproofHtml(
    ["https://phemex.com", "https://github.com/hackenproof-public/portfolio"],
    [
      {},
      {
        title: "Phemex Web & Mobile",
        maxReward: "$30,000",
        repoLink: "",
        minBounty: "50.0",
        maxBounty: "500000.0",
        rewards: { low_min: 50, low_max: 600, critical_min: 5000, critical_max: 30000 },
        scopes: [
          { target: "https://phemex.com", out_of_scope: false },
          { target: "https://apps.apple.com/us/app/phemex", out_of_scope: false },
        ],
      },
    ],
  ) + "<p>Range of bounty $50 - $500,000</p>";
}

function beldexDetailHtml() {
  return hackenproofHtml(
    [
      "https://github.com/Beldex-Coin/beldex/tree/feature-privacy-token",
      "https://github.com/hackenproof-public/portfolio",
    ],
    [
      {},
      {
        title: "Beldex Audit Contest",
        maxReward: "$16,000",
        repoLink: "https://github.com/Beldex-Coin/beldex/commit/51bdf7030e724e7e6defac0c103024432be80188",
        minBounty: "0.0",
        maxBounty: "40000.0",
        rewards: { low_min: 0, critical_max: 16000 },
        scopes: [{ target: "https://github.com/Beldex-Coin/beldex/tree/feature-privacy-token", out_of_scope: false }],
      },
    ],
  );
}

function hsuiteDetailHtml() {
  return hackenproofHtml(
    ["https://github.com/hackenproof-public/portfolio"],
    [
      {},
      {
        title: "Hsuite Web DualDefense Audit",
        maxReward: "$10,000",
        repoLink: "",
        minBounty: "0.0",
        maxBounty: "10000.0",
        rewards: { critical_min: 0, critical_max: 10000 },
        scopes: [
          { target: "https://app.testnet.hsuite.network/", out_of_scope: false },
          { target: "*.testnet.hsuite.network", out_of_scope: false },
        ],
      },
    ],
  );
}

function htmlResponse(html) {
  return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
}

test("hackenproofProgramPath reads HackenProof program and audit-contest URLs", () => {
  assert.deepEqual(hackenproofProgramPath("https://hackenproof.com/programs/phemex-web-and-mobile"), {
    kind: "programs",
    slug: "phemex-web-and-mobile",
  });
  assert.deepEqual(hackenproofProgramPath("https://www.hackenproof.com/audit-programs/beldex-audit-contest/"), {
    kind: "audit-programs",
    slug: "beldex-audit-contest",
  });
  assert.equal(hackenproofProgramPath("https://hackenproof.com/programs"), null);
  assert.equal(hackenproofProgramPath("https://immunefi.com/bug-bounty/sky"), null);
  assert.equal(hackenproofProgramPath("https://x.com/hackenproof/status/1"), null);
});

test("refreshLeadRewards matches HackenProof programs and audit contests, fills repos and rewards, and ignores portfolio links", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    hackenproofLead(),
    hackenproofLead({
      id: "lead-hsuite",
      keys: ["url:https://x.com/BugBountyFYI/status/991", "title:hsuite"],
      title: "HackenProof x HSuite DualDefense Audit Contest",
      payLine: "$10,000 USD",
      amounts: [{ amount: "10000", currency: "USD", tier: "" }],
      programUrl: "https://x.com/BugBountyFYI/status/991",
      sourceUrl: "https://x.com/BugBountyFYI/status/991",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/991",
      task: "HackenProof x HSuite DualDefense Audit Contest",
      amount: "10000",
      currency: "USD",
    }),
    hackenproofLead({
      id: "lead-beldex",
      keys: ["url:https://x.com/BugBountyFYI/status/992", "title:beldex"],
      title: "Beldex Privacy Token Standard audit contest",
      payLine: "",
      amounts: [],
      programUrl: "https://x.com/BugBountyFYI/status/992",
      sourceUrl: "https://x.com/BugBountyFYI/status/992",
      sourcePostUrl: "https://x.com/BugBountyFYI/status/992",
      task: "Beldex Privacy Token Standard audit contest",
      amount: null,
      currency: null,
    }),
  ]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://hackenproof.com/programs?search=phemex") return htmlResponse(phemexSearchHtml());
    if (String(url) === "https://hackenproof.com/programs?search=hsuite") {
      return htmlResponse(hackenproofHtml(["/programs/near-web"], [{}, { slug: "near-web", name: "NEAR Web", reward: "$50,000" }]));
    }
    if (String(url) === "https://hackenproof.com/programs?search=beldex") {
      return htmlResponse(hackenproofHtml(["/programs/near-web"], [{}, { slug: "near-web", name: "NEAR Web", reward: "$50,000" }]));
    }
    if (String(url) === "https://hackenproof.com/audit-programs") return htmlResponse(auditCatalogHtml());
    if (String(url) === "https://hackenproof.com/programs/phemex-web-and-mobile") return htmlResponse(phemexDetailHtml());
    if (String(url) === "https://hackenproof.com/audit-programs/hsuite-web-dualdefense-audit") return htmlResponse(hsuiteDetailHtml());
    if (String(url) === "https://hackenproof.com/audit-programs/beldex-audit-contest") return htmlResponse(beldexDetailHtml());
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  const phemex = stored.find((row) => row.id === "lead-phemex");
  const hsuite = stored.find((row) => row.id === "lead-hsuite");
  const beldex = stored.find((row) => row.id === "lead-beldex");
  assert.equal(phemex.programUrl, "https://hackenproof.com/programs/phemex-web-and-mobile");
  assert.equal(phemex.repo, "");
  assert.equal(phemex.hackenproofResolved, true);
  assert.equal(phemex.testMode, "live");
  assert.equal(phemex.amount, "500000");
  assert.equal(phemex.currency, "USD");
  assert.equal(hsuite.programUrl, "https://hackenproof.com/audit-programs/hsuite-web-dualdefense-audit");
  assert.equal(hsuite.repo, "");
  assert.equal(hsuite.hackenproofResolved, true);
  assert.equal(hsuite.testMode, "live");
  assert.equal(beldex.programUrl, "https://hackenproof.com/audit-programs/beldex-audit-contest");
  assert.equal(beldex.repo, "https://github.com/Beldex-Coin/beldex");
  assert.equal(beldex.hackenproofResolved, true);
  assert.equal(beldex.testMode, "local");
  assert.equal(beldex.amount, "40000");
  assert.equal(beldex.currency, "USD");
  assert.equal(beldex.rewardFloor, null);
  assert.equal(statedRewardFloor(beldex), null);
  assert.match(beldex.workBrief, /Clone: git clone https:\/\/github.com\/Beldex-Coin\/beldex\.git/);
  assert.equal(quotedBounty(beldex).amount, "40000");
  assert.equal(String(beldex.repo).includes("hackenproof-public"), false);
  const overview = await adminOverview(env);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-phemex"), false);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-hsuite"), false);
  assert.equal(overview.overview.briefGaps.some((row) => row.id === "lead-beldex"), false);
  assert.equal(overview.overview.eligibility.paid.reasons.live >= 1, true);
  assert.equal((overview.overview.nextJobOrder || []).some((row) => row.id === "lead-phemex"), false);
  assert.equal((overview.overview.nextJobOrder || []).some((row) => row.id === "lead-hsuite"), false);
  assert.equal(seen.some((url) => url.includes("/programs/near-web")), false);
  assert.equal(seen.filter((url) => url === "https://hackenproof.com/audit-programs").length, 1);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards stamps hackenproofResolved after a clean miss and retries 429 or 5xx", async () => {
  const miss = world();
  await writeLeadJobs(miss.kv, [hackenproofLead({ title: "Unknown HackenProof Program", task: "Unknown HackenProof Program" })]);
  miss.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url).startsWith("https://hackenproof.com/programs?search=")) return htmlResponse(phemexSearchHtml());
    if (String(url) === "https://hackenproof.com/audit-programs") return htmlResponse(auditCatalogHtml());
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  let stored = (await readLeadJobs(miss.kv))[0];
  assert.equal(stored.hackenproofResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(stored.programUrl, "https://x.com/BugBountyFYI/status/990");

  const retry = world();
  await writeLeadJobs(retry.kv, [hackenproofLead()]);
  let calls = 0;
  retry.env.GUILD_FETCH = async (url) => {
    if (String(url).includes("/oembed")) {
      return jsonResponse({ html: "<blockquote><p>link in bio</p></blockquote>" });
    }
    if (String(url) === "https://hackenproof.com/programs?search=phemex") {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      if (calls === 2) return new Response("upstream", { status: 503 });
      return htmlResponse(phemexSearchHtml());
    }
    if (String(url) === "https://hackenproof.com/audit-programs") return htmlResponse(auditCatalogHtml());
    if (String(url) === "https://hackenproof.com/programs/phemex-web-and-mobile") return htmlResponse(phemexDetailHtml());
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "hackenproofResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "hackenproofResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(stored.hackenproofResolved, true);
  assert.equal(stored.programUrl, "https://hackenproof.com/programs/phemex-web-and-mobile");
  assert.equal(stored.testMode, "live");
  assert.equal(calls, 3);
});

test("refreshLeadRewards resolves a HackenProof program URL by slug and does not overwrite a stored repo", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [hackenproofLead({
    programUrl: "https://hackenproof.com/audit-programs/beldex-audit-contest",
    sourceUrl: "https://x.com/BugBountyFYI/status/990",
    title: "Beldex Privacy Token Standard audit contest",
    task: "Beldex Privacy Token Standard audit contest",
    payLine: "",
    amounts: [],
    amount: null,
    currency: null,
    testMode: "unknown",
    reward: "",
    rewardFloor: null,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://hackenproof.com/audit-programs/beldex-audit-contest") return htmlResponse(beldexDetailHtml());
    return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://hackenproof.com/audit-programs/beldex-audit-contest");
  assert.equal(stored.repo, "https://github.com/Beldex-Coin/beldex");
  assert.equal(stored.hackenproofResolved, true);
  assert.equal(stored.amount, "40000");
  assert.equal(seen.some((url) => url.includes("?search=")), false);
  assert.equal(seen.some((url) => url === "https://hackenproof.com/audit-programs"), false);

  const kept = world();
  await writeLeadJobs(kept.kv, [hackenproofLead({
    programUrl: "https://hackenproof.com/audit-programs/beldex-audit-contest",
    repo: "https://github.com/Beldex-Coin/existing",
    sourceUrl: "https://x.com/BugBountyFYI/status/990",
    testMode: "local",
    reward: "",
    rewardFloor: null,
    amount: null,
    currency: null,
    payLine: "",
    amounts: [],
    repoChecked: true,
  })]);
  kept.env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://hackenproof.com/audit-programs/beldex-audit-contest") return htmlResponse(beldexDetailHtml());
    return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  };
  await refreshLeadRewards(kept.env, kept.env.GUILD_FETCH);
  stored = (await readLeadJobs(kept.kv))[0];
  assert.equal(stored.repo, "https://github.com/Beldex-Coin/existing");
  assert.equal(stored.amount, "40000");
});

test("refreshLeadRewards collapses stored duplicate paid leads after program resolution", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    {
      id: "lead-zama-hold",
      keys: ["url:https://immunefi.com/bug-bounty/zama/information", "program:immunefi:zama", "title:zama"],
      kind: "bug_bounty",
      title: "Zama bug bounty (Immunefi)",
      programUrl: "https://immunefi.com/bug-bounty/zama/information",
      sourceUrl: "https://immunefi.com/bug-bounty/zama/information",
      sourcePostUrl: "",
      repo: "",
      workBrief: "Read Zama.",
      reward: "Low 1000",
      rewardFloor: { amount: "1000", currency: "USD" },
      repoChecked: true,
      scopeRepoChecked: true,
      createdAt: 1,
    },
    {
      id: "lead-zama-open",
      keys: ["url:https://x.com/i/status/444", "title:zama"],
      kind: "bug_bounty",
      title: "Zama Bug Bounty",
      programUrl: "https://immunefi.com/bug-bounty/zama/information",
      sourceUrl: "https://x.com/i/status/444",
      sourcePostUrl: "https://x.com/i/status/444",
      repo: "https://github.com/zama-ai/fhevm",
      workBrief: "Clone Zama.",
      reward: "",
      rewardFloor: null,
      repoChecked: true,
      xResolved: true,
      createdAt: 2,
    },
    {
      id: "lead-other",
      keys: ["url:https://immunefi.com/bug-bounty/sky", "program:immunefi:sky", "title:sky"],
      kind: "bug_bounty",
      title: "Sky bug bounty (Immunefi)",
      programUrl: "https://immunefi.com/bug-bounty/sky",
      sourceUrl: "https://immunefi.com/bug-bounty/sky",
      repo: "https://github.com/sky-ecosystem/dss",
      workBrief: "Read Sky.",
      reward: "Low 1",
      rewardFloor: { amount: "1", currency: "USD" },
      repoChecked: true,
      scopeRepoChecked: true,
      createdAt: 3,
    },
  ]);
  env.GUILD_FETCH = async () => new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  assert.equal(stored.length, 2);
  const zama = stored.find((job) => String(job.title).toLowerCase().includes("zama"));
  assert.ok(zama);
  assert.equal(zama.repo, "https://github.com/zama-ai/fhevm");
  assert.equal(zama.programUrl, "https://immunefi.com/bug-bounty/zama/information");
  assert.equal(zama.sourcePostUrl, "https://x.com/i/status/444");
  assert.equal(zama.rewardFloor.amount, "1000");
  assert.equal(stored.some((job) => job.id === "lead-other"), true);
});

function immunefiLead(overrides = {}) {
  const tracking = "https://syncdrop.live?campaign=cowprotocol";
  return xOnlyLead({
    id: "lead-cowprotocol",
    keys: ["url:" + tracking, "title:cow swap"],
    title: "CoW Swap Bug Bounty Program",
    payerName: "Immunefi",
    payLine: "up to $1,000,000 USD",
    amounts: [{ amount: "1000000", currency: "USD", tier: "" }],
    workBrief: "Read " + tracking + ".",
    programUrl: tracking,
    sourceUrl: tracking,
    sourcePostUrl: "",
    task: "CoW Swap Bug Bounty Program",
    platform: "immunefi",
    amount: "1000000",
    currency: "USD",
    testMode: "live",
    reward: "",
    rewardFloor: null,
    repo: "",
    repoChecked: true,
    scopeRepoChecked: true,
    ...overrides,
  });
}

function immunefiCatalogRows() {
  return [
    {
      slug: "sky",
      url: "/bug-bounty/sky/information/",
      project: "Sky",
      maxBounty: 10000000,
      pausedAt: null,
    },
    {
      slug: "cowprotocol",
      url: "/bug-bounty/cowprotocol/information/",
      project: "CoW Protocol",
      maxBounty: 1000000,
      pausedAt: null,
    },
    {
      slug: "lido-lend",
      url: "/bug-bounty/lido-lend/information/",
      project: "Lido",
      maxBounty: 2000000,
      pausedAt: null,
    },
  ];
}

function immunefiCatalogHtml(rows = immunefiCatalogRows(), escaped = false) {
  const payload = JSON.stringify({ tab: "bounties", bounties: rows });
  if (!escaped) {
    return "<html><body><script>window.__NEXT_DATA__ = " + payload + ";</script></body></html>";
  }
  const rsc = "0:" + payload;
  return "<html><body><script>self.__next_f.push([1," + JSON.stringify(rsc) + "])</script></body></html>";
}

function cowProtocolScopeHtml() {
  return "<html><body>"
    + "<a href=\"https://github.com/immunefi-team/Web3-Security-Library\">Immunefi library</a>"
    + "<a href=\"https://github.com/cowprotocol/contracts.git\">contracts</a>"
    + "<p>Assets in scope</p></body></html>";
}

test("immunefiCatalogFromHtml reads escaped and unescaped Next.js RSC bounty catalogs", () => {
  const plain = immunefiCatalogFromHtml(immunefiCatalogHtml(immunefiCatalogRows(), false));
  const escaped = immunefiCatalogFromHtml(immunefiCatalogHtml(immunefiCatalogRows(), true));
  assert.equal(plain.length, 3);
  assert.equal(escaped.length, 3);
  assert.equal(plain[1].slug, "cowprotocol");
  assert.equal(escaped[1].project, "CoW Protocol");
  assert.equal(escaped[1].url, "/bug-bounty/cowprotocol/information/");
  assert.equal(plain[0].maxBounty, 10000000);
  assert.deepEqual(immunefiCatalogFromHtml(""), []);
  assert.deepEqual(immunefiCatalogFromHtml("<html><p>No catalog</p></html>"), []);
  assert.deepEqual(immunefiCatalogFromHtml("<html>\\\"bounties\\\":[{broken]</html>"), []);
});

test("refreshLeadRewards resolves an Immunefi tracking URL through the public catalog and fills the reward floor and GitHub repo", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [
    immunefiLead(),
    immunefiLead({
      id: "lead-sky-index",
      keys: ["url:https://immunefi.com/bug-bounty/", "title:sky"],
      title: "Sky Bug Bounty Program",
      programUrl: "https://immunefi.com/bug-bounty/",
      sourceUrl: "https://immunefi.com/bug-bounty/",
      task: "Sky Bug Bounty Program",
      payLine: "up to $10,000,000 USD",
      amounts: [{ amount: "10000000", currency: "USD", tier: "" }],
      amount: "10000000",
    }),
  ]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://immunefi.com/bug-bounty/" || String(url) === "https://immunefi.com/bug-bounty") {
      return htmlResponse(immunefiCatalogHtml(immunefiCatalogRows(), true));
    }
    if (String(url) === "https://immunefi.com/bug-bounty/cowprotocol/information/"
      || String(url) === "https://immunefi.com/bug-bounty/cowprotocol/information") {
      return htmlResponse(SKY_HTML);
    }
    if (String(url) === "https://immunefi.com/bug-bounty/sky/information/"
      || String(url) === "https://immunefi.com/bug-bounty/sky/information") {
      return htmlResponse(SKY_HTML);
    }
    if (String(url) === "https://immunefi.com/bug-bounty/cowprotocol/scope/") {
      return htmlResponse(cowProtocolScopeHtml());
    }
    if (String(url) === "https://immunefi.com/bug-bounty/sky/scope/") {
      return htmlResponse(SCOPE_HTML_WITH_REPO);
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = await readLeadJobs(kv);
  const cow = stored.find((row) => row.id === "lead-cowprotocol");
  const sky = stored.find((row) => row.id === "lead-sky-index");
  assert.equal(cow.programUrl, "https://immunefi.com/bug-bounty/cowprotocol/information/");
  assert.equal(cow.sourceUrl, "https://syncdrop.live?campaign=cowprotocol");
  assert.equal(cow.immunefiResolved, true);
  assert.equal(cow.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(cow.testMode, "local");
  assert.match(cow.reward, /Low/);
  assert.match(cow.reward, /\$1,000/);
  assert.equal(cow.rewardFloor.amount, "1000");
  assert.equal(cow.rewardFloor.currency, "USD");
  assert.equal(/1,000,000|1000000/.test(String(cow.rewardFloor.source || "")), false);
  assert.equal(cow.amount, "1000000");
  assert.match(cow.workBrief, /Clone: git clone https:\/\/github.com\/cowprotocol\/contracts\.git/);
  assert.equal(sky.programUrl, "https://immunefi.com/bug-bounty/sky/information/");
  assert.equal(sky.repo, "https://github.com/sky-ecosystem/dss");
  assert.equal(sky.rewardFloor.amount, "1000");
  assert.equal(sky.immunefiResolved, true);
  assert.equal(seen.filter((url) => url === "https://immunefi.com/bug-bounty/" || url === "https://immunefi.com/bug-bounty").length, 1);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  assert.equal(seen.length, again);
});

test("refreshLeadRewards stamps immunefiResolved after a clean miss and retries catalog fetch failures", async () => {
  const miss = world();
  await writeLeadJobs(miss.kv, [immunefiLead({ title: "Unknown Immunefi Program", task: "Unknown Immunefi Program" })]);
  const missSeen = [];
  miss.env.GUILD_FETCH = async (url) => {
    missSeen.push(String(url));
    if (String(url) === "https://immunefi.com/bug-bounty/" || String(url) === "https://immunefi.com/bug-bounty") {
      return htmlResponse(immunefiCatalogHtml(immunefiCatalogRows(), false));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  let stored = (await readLeadJobs(miss.kv))[0];
  assert.equal(stored.immunefiResolved, true);
  assert.equal(stored.repo, "");
  assert.equal(stored.programUrl, "https://syncdrop.live?campaign=cowprotocol");
  const missAgain = missSeen.length;
  await refreshLeadRewards(miss.env, miss.env.GUILD_FETCH);
  assert.equal(missSeen.length, missAgain);

  const malformed = world();
  await writeLeadJobs(malformed.kv, [immunefiLead()]);
  malformed.env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://immunefi.com/bug-bounty/" || String(url) === "https://immunefi.com/bug-bounty") {
      return htmlResponse("<html><p>catalog unavailable</p></html>");
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(malformed.env, malformed.env.GUILD_FETCH);
  stored = (await readLeadJobs(malformed.kv))[0];
  assert.equal(stored.immunefiResolved, true);
  assert.equal(stored.programUrl, "https://syncdrop.live?campaign=cowprotocol");

  const retry = world();
  await writeLeadJobs(retry.kv, [immunefiLead()]);
  let calls = 0;
  retry.env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://immunefi.com/bug-bounty/" || String(url) === "https://immunefi.com/bug-bounty") {
      calls += 1;
      if (calls === 1) return new Response("slow down", { status: 429 });
      if (calls === 2) return new Response("upstream", { status: 503 });
      return htmlResponse(immunefiCatalogHtml(immunefiCatalogRows(), true));
    }
    if (String(url).includes("/bug-bounty/cowprotocol/information")) return htmlResponse(SKY_HTML);
    if (String(url) === "https://immunefi.com/bug-bounty/cowprotocol/scope/") return htmlResponse(cowProtocolScopeHtml());
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "immunefiResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(Object.hasOwn(stored, "immunefiResolved"), false);
  await refreshLeadRewards(retry.env, retry.env.GUILD_FETCH);
  stored = (await readLeadJobs(retry.kv))[0];
  assert.equal(stored.immunefiResolved, true);
  assert.equal(stored.programUrl, "https://immunefi.com/bug-bounty/cowprotocol/information/");
  assert.equal(stored.repo, "https://github.com/cowprotocol/contracts");
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(calls, 3);
});

test("refreshLeadRewards does not match ambiguous Immunefi titles or treat maxBounty as a floor", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [immunefiLead({
    title: "Lido Bug Bounty Program",
    task: "Lido Bug Bounty Program",
  })]);
  env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://immunefi.com/bug-bounty/" || String(url) === "https://immunefi.com/bug-bounty") {
      return htmlResponse(immunefiCatalogHtml([
        { slug: "lido-finance", project: "Lido Finance", url: "/bug-bounty/lido-finance/information/", maxBounty: 2000000 },
        { slug: "lido-lend", project: "Lido Lend", url: "/bug-bounty/lido-lend/information/", maxBounty: 250000 },
      ], true));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.immunefiResolved, true);
  assert.equal(stored.programUrl, "https://syncdrop.live?campaign=cowprotocol");
  assert.equal(stored.rewardFloor, null);
  assert.equal(stored.repo, "");
});

const MOONWELL_REWARD_DESCRIPTION = [
  "# Moonwell Bug Bounty Program",
  "Public contracts at https://github.com/moonwell-fi/moonwell-contracts-v2",
  "## Reward Structure",
  "### Reward Amounts",
  "| Severity Level | Reward Range |",
  "| --- | --- |",
  "| Critical | 20,000 USD - 250,000 USD |",
  "| High | 10,000 USD - 20,000 USD |",
  "| Medium | 1,000 USD - 5,000 USD |",
].join("\n");

function moonwellSherlockLead(overrides = {}) {
  const index = "https://audits.sherlock.xyz/bug-bounties";
  return sherlockLead({
    id: "lead-9beeac8d249e5371",
    keys: ["url:" + index, "title:moonwell"],
    title: "Moonwell bug bounty",
    task: "Moonwell bug bounty",
    programUrl: index,
    url: index,
    sourceUrl: index,
    sourcePostUrl: "",
    workBrief: "Read " + index + ".",
    payLine: "",
    amounts: [],
    reward: "",
    rewardFloor: null,
    repo: "",
    ...overrides,
  });
}

function moonwellDetail() {
  return sherlockDetail({
    id: 350,
    title: "Moonwell",
    payout: 250000,
    display_currency: "USDC",
    description: MOONWELL_REWARD_DESCRIPTION,
    extra_scope: [],
    covered_scope: [{ repo_name: "moonwell-fi/moonwell-contracts-v2" }],
  });
}

test("platformIndexUrl treats generic catalog pages as unresolved listings", () => {
  const listings = [
    "https://audits.sherlock.xyz/bug-bounties",
    "https://audits.sherlock.xyz/bug-bounties/",
    "https://audits.sherlock.xyz/bug-bounties?tab=open",
    "https://audits.sherlock.xyz/contests",
    "https://app.intigriti.com/programs",
    "https://app.intigriti.com/programs/",
    "https://bugcrowd.com/engagements",
    "https://bugcrowd.com/programs",
    "https://hackenproof.com/programs",
    "https://hackenproof.com/audit-programs",
    "https://immunefi.com/bug-bounty",
    "https://immunefi.com/bug-bounty/",
    "https://immunefi.com/bug-bounty?tab=bounties",
    "https://cantina.xyz/bounties",
    "https://code4rena.com/audits",
  ];
  for (const url of listings) assert.equal(platformIndexUrl(url), true, url);
  assert.equal(platformIndexUrl("https://audits.sherlock.xyz/bug-bounties/350"), false);
  assert.equal(platformIndexUrl("https://app.intigriti.com/programs/uz%20leuven/uzleuven/detail"), false);
  assert.equal(platformIndexUrl("https://immunefi.com/bug-bounty/sky/information/"), false);
  assert.equal(platformIndexUrl("https://bugcrowd.com/engagements/fireblocks-mbb-og2"), false);
  assert.equal(platformIndexUrl("https://hackenproof.com/programs/phemex-web-and-mobile"), false);
});

test("refreshLeadRewards resolves a Sherlock catalog URL to the Moonwell program, repo, and reward floor", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [moonwellSherlockLead()]);
  env.GUILD_FETCH = async (url) => {
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties?page=1") {
      return jsonResponse(sherlockListPage([
        { id: 350, title: "Moonwell", payout: 250000, display_currency: "USDC" },
        { id: 455, title: "Osero SDK and Swap API", payout: 15000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/350") {
      return jsonResponse(moonwellDetail());
    }
    if (String(url).includes("audits.sherlock.xyz/bug-bounties/350")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties/350");
  assert.equal(stored.repo, "https://github.com/moonwell-fi/moonwell-contracts-v2");
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.rewardFloor.currency, "USD");
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.platformIndexBackfill, true);
});

test("refreshLeadRewards backfills a sherlockResolved catalog URL once", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [moonwellSherlockLead({
    sherlockResolved: true,
    sherlockRewardResolved: true,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties?page=1") {
      return jsonResponse(sherlockListPage([
        { id: 350, title: "Moonwell", payout: 250000, display_currency: "USDC" },
      ]));
    }
    if (String(url) === "https://mainnet-contest.sherlock.xyz/bug_bounties/350") {
      return jsonResponse(moonwellDetail());
    }
    if (String(url).includes("audits.sherlock.xyz/bug-bounties/350")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties/350");
  assert.equal(stored.repo, "https://github.com/moonwell-fi/moonwell-contracts-v2");
  assert.equal(stored.rewardFloor.amount, "1000");
  assert.equal(stored.platformIndexBackfill, true);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties/350");
  assert.equal(seen.length, again);
});

test("refreshLeadRewards resolves an Intigriti URL with a spaced company handle through the catalog", async () => {
  const { env, kv } = world();
  const malformed = "https://app.intigriti.com/programs/uz leuven/uzleuven/detail";
  await writeLeadJobs(kv, [intigritiLead({
    id: "lead-3ae6c58c7cc69c2d",
    keys: ["url:" + malformed, "title:uz leuven"],
    title: "UZ Leuven bug bounty on Intigriti",
    task: "UZ Leuven bug bounty on Intigriti",
    programUrl: malformed,
    url: malformed,
    sourceUrl: malformed,
    sourcePostUrl: "",
    workBrief: "Read " + malformed + ".",
    reward: "",
    rewardFloor: null,
    repo: "",
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url) === "https://app.intigriti.com/api/core/public/programs") {
      return jsonResponse([
        {
          companyHandle: "uz leuven",
          handle: "uzleuven",
          name: "UZ Leuven",
          companyName: "UZ Leuven",
          minBounty: { value: 50, currency: "EUR" },
          maxBounty: { value: 5000, currency: "EUR" },
          status: 4,
        },
      ]);
    }
    if (String(url) === "https://app.intigriti.com/api/core/public/programs/uz%20leuven/uzleuven") {
      return jsonResponse(intigritiDetail({
        companyHandle: "uz leuven",
        handle: "uzleuven",
        name: "UZ Leuven",
        companyName: "UZ Leuven",
        minBounty: { value: 50, currency: "EUR" },
        maxBounty: { value: 5000, currency: "EUR" },
        assetsCollection: [{
          content: {
            assetsAndGroups: [
              { name: "https://github.com/uzleuven/uzl-portal", description: "portal" },
            ],
          },
        }],
        inScopes: [],
      }));
    }
    if (String(url).includes("intigriti.com/programs/uz")) {
      return new Response("<html><p>No reward table</p></html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  const stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://app.intigriti.com/programs/uz%20leuven/uzleuven/detail");
  assert.equal(stored.repo, "https://github.com/uzleuven/uzl-portal");
  assert.equal(stored.rewardFloor.amount, "50");
  assert.equal(stored.rewardFloor.currency, "EUR");
  assert.equal(stored.intigritiResolved, true);
  assert.equal(seen.some((url) => url.includes("/programs/uz%20leuven/uzleuven")), true);
});

test("refreshLeadRewards retries an unmatched catalog URL once and then stops", async () => {
  const { env, kv } = world();
  await writeLeadJobs(kv, [moonwellSherlockLead({
    id: "lead-unknown-sherlock-index",
    title: "Unknown Sherlock Catalog Program",
    task: "Unknown Sherlock Catalog Program",
    sherlockResolved: true,
    sherlockRewardResolved: true,
    repoChecked: true,
  })]);
  const seen = [];
  env.GUILD_FETCH = async (url) => {
    seen.push(String(url));
    if (String(url).includes("/bug_bounties?page=")) {
      return jsonResponse(sherlockListPage([
        { id: 350, title: "Moonwell", payout: 250000, display_currency: "USDC" },
      ]));
    }
    if (String(url).includes("/contests?page=")) {
      return jsonResponse(sherlockListPage([]));
    }
    return new Response("unexpected " + url, { status: 500 });
  };
  await refreshLeadRewards(env, env.GUILD_FETCH);
  let stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.programUrl, "https://audits.sherlock.xyz/bug-bounties");
  assert.equal(stored.sherlockResolved, true);
  assert.equal(stored.platformIndexBackfill, true);
  assert.equal(seen.some((url) => url.includes("/bug_bounties?page=")), true);
  const again = seen.length;
  await refreshLeadRewards(env, env.GUILD_FETCH);
  stored = (await readLeadJobs(kv))[0];
  assert.equal(stored.platformIndexBackfill, true);
  assert.equal(seen.length, again);
});
