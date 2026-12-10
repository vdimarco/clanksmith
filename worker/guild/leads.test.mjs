import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { GuildBook } from "./book.mjs";
import { guildJobs, handleGuild } from "../guild.mjs";
import {
  LEAD_RULES,
  canonicalUrl,
  gateLead,
  importLeads,
  programKey,
  workBriefFor,
} from "./leads.mjs";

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

test("program pages and reposts dedupe to one job", async () => {
  assert.equal(canonicalUrl("https://www.Immunefi.com/bug-bounty/acme/information/?utm_source=x"), "https://immunefi.com/bug-bounty/acme/information");
  assert.equal(programKey("https://immunefi.com/bug-bounty/acme/information/"), programKey("https://immunefi.com/bug-bounty/acme/scope"));
  assert.equal(programKey("https://hackenproof.com/programs/wallet"), programKey("https://hackenproof.com/companies/acme/programs/wallet"));
  assert.equal(programKey("https://bugcrowd.com/engagements/wallet"), programKey("https://www.bugcrowd.com/wallet"));
  assert.equal(programKey("https://app.intigriti.com/researcher/programs/acme/wallet/detail"), programKey("https://www.intigriti.com/programs/acme/wallet"));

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
  assert.ok(offer.validUntil > NOW);
  for (const rule of LEAD_RULES) assert.ok(offer.workBrief.includes(rule));

  const member = await book.upsertJoin({ email: "lead@example.com", handle: "lead", now: 1 });
  await book.saveLink({ memberId: member.member.id, tokenHash: "g", expiresAt: 50, now: 1 });
  await book.consumeLink({ tokenHash: "g", sessionHash: "s", sessionExpires: 100, agentTokenHash: "a", agentToken: "gld_test", now: 2 });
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
