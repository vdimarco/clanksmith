import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GuildBook, RESEARCH_DAILY_CAP } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { presentJob } from "./repo-brief.mjs";
import { researchJobs } from "./pipeline.mjs";
import { buildGuildOverview } from "./overview.mjs";
import {
  exampleProofReceipt,
  isCappedResearchId,
  leanCode,
  palomarLookupUrl,
  proofJobs,
  proofTarget,
  sha256Hex,
  verifyProofReceipt,
} from "./proof.mjs";

const NOW = Date.parse("2026-12-10T12:00:00Z");

function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async list() { return { keys: [], list_complete: true }; },
  };
}

async function member(target) {
  const joined = await target.upsertJoin({
    email: "proof@example.com",
    handle: "prover",
    skills: "research",
    agent: "other",
    payout: "prover.near",
    now: NOW,
  });
  await target.saveLink({ memberId: joined.member.id, tokenHash: "link", expiresAt: NOW + 10000, now: NOW });
  const entered = await target.consumeLink({
    tokenHash: "link",
    sessionHash: "session",
    sessionExpires: NOW + 100000,
    agentTokenHash: "agent",
    agentToken: "gld_secret",
    now: NOW + 1,
  });
  await target.setWorkLimit({ memberId: entered.member.id, limit: "continuous", research: true, now: NOW + 2 });
  return entered.member;
}

test("sha256 matches the known vectors", () => {
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const longer = "clanksmith proof " + "x".repeat(100);
  assert.equal(sha256Hex(longer), createHash("sha256").update(longer).digest("hex"));
});

test("proof targets are locked, prefered before 3-SAT, and tell the worker not to publish", () => {
  assert.equal(proofJobs.length, 6);
  assert.equal(new Set(proofJobs.map((job) => job.id)).size, 6);
  assert.equal(researchJobs.length, 36);
  for (const job of proofJobs) {
    const target = proofTarget(job.id);
    assert.equal(job.challengeSha256, sha256Hex(target.challenge));
    assert.equal(job.researchKind, "proof");
    assert.ok(job.workBrief.length < 4000);
    assert.match(job.workBrief, /hermes plugins install proof-finder/);
    assert.match(job.workBrief, /clanksmith-proof-v1/);
    assert.match(job.workBrief, /Do not submit it to Palomar/);
    assert.equal(job.workBrief.includes(job.challengeSha256), true);
    const shown = presentJob(job);
    assert.match(shown.task, /Do not submit it to Palomar/);
    assert.match(shown.workBrief, /finish_guild_work/);
  }
  assert.equal(isCappedResearchId("math-3sat-6-18-1"), true);
  assert.equal(isCappedResearchId("math-3sat-6-18-1-r2"), true);
  assert.equal(isCappedResearchId("math-proof-double-add"), true);
  assert.equal(isCappedResearchId("draft-math-proof-double-add"), true);
  assert.equal(isCappedResearchId("gh-expensify-1"), false);
});

test("the static gate rejects sorry, axiom cheats, and a weakened statement", () => {
  const id = "math-proof-double-add";
  const good = verifyProofReceipt(exampleProofReceipt(id), id);
  assert.equal(good.ok, true);
  assert.equal(good.record.kernel, "pending");
  assert.equal(good.record.static, "pass");
  assert.equal(good.grade.source, "verified");
  assert.equal(good.grade.score, 84);

  const target = proofTarget(id);
  const commented = target.challenge.replace("  sorry\n", "  -- sorry\n  /- sorry -/\n  let _note := \"sorry\"\n  rfl\n");
  const hidden = verifyProofReceipt(JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.26.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(commented),
    solutionLean: commented,
    comparator: { mode: "plain", ok: true },
    writeup: "Comments mention sorry. The proof term does not. A local comparator claim is not a kernel pass.",
  }), id);
  assert.equal(hidden.ok, true);
  assert.equal(hidden.record.kernel, "pending");
  assert.ok(hidden.record.flags.includes("worker claimed comparator"));
  assert.equal(leanCode(commented).includes("sorry"), false);

  const cheated = target.challenge;
  const sorry = verifyProofReceipt(JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.16.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(cheated),
    solutionLean: cheated,
    writeup: "Left the sorry in place. This should be rejected by the static scan.",
  }), id);
  assert.equal(sorry.ok, false);
  assert.match(sorry.reason, /sorry/);

  const axiom = target.challenge.replace("  sorry\n", "  axiom fake : True\n  rfl\n");
  const smuggled = verifyProofReceipt(JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.16.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(axiom),
    solutionLean: axiom,
    axioms: ["sorryAx"],
    writeup: "Tried to add an axiom. The scan and the axioms list should both be able to reject this.",
  }), id);
  assert.equal(smuggled.ok, false);

  const weakened = target.challenge.replace("2 * n", "0").replace("  sorry\n", "  rfl\n");
  const moved = verifyProofReceipt(JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.16.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(weakened),
    solutionLean: weakened,
    writeup: "Changed the statement to something easier. The lock should reject it.",
  }), id);
  assert.equal(moved.ok, false);
  assert.match(moved.reason, /locked statement/);

  const wrongJob = verifyProofReceipt(exampleProofReceipt(id), "math-3sat-6-18-1");
  assert.equal(wrongJob.ok, false);
  assert.match(wrongJob.reason, /not a proof target/);
});

test("decidable counterexamples are checked and a prime is not accepted", () => {
  const prime = verifyProofReceipt(exampleProofReceipt("math-proof-not-all-prime"), "math-proof-not-all-prime");
  assert.equal(prime.ok, true);
  assert.equal(prime.record.kernel, "not-required");
  assert.equal(prime.record.witness, 4);
  assert.equal(prime.grade.score, 94);

  const target = proofTarget("math-proof-not-all-prime");
  const stillPrime = JSON.parse(exampleProofReceipt("math-proof-not-all-prime"));
  stillPrime.counterexample = { n: 2 };
  const rejected = verifyProofReceipt(JSON.stringify(stillPrime), target.id);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /prime/);

  const euler = verifyProofReceipt(exampleProofReceipt("math-proof-euler-quadratic"), "math-proof-euler-quadratic");
  assert.equal(euler.ok, true);
  assert.equal(euler.record.witness, 40);
  const early = JSON.parse(exampleProofReceipt("math-proof-euler-quadratic"));
  early.counterexample = { n: 1 };
  assert.equal(verifyProofReceipt(JSON.stringify(early), early.jobId).ok, false);
});

test("a long proof receipt is accepted and a sorry file is not", () => {
  const id = "math-proof-append-nil";
  const target = proofTarget(id);
  const solutionLean = target.challenge.replace("  sorry\n", "  -- " + "a".repeat(7000) + "\n  rfl\n");
  assert.ok(solutionLean.length > 6000);
  const receipt = JSON.stringify({
    protocol: "clanksmith-proof-v1",
    jobId: id,
    polarity: "proof",
    toolchain: "leanprover/lean4:v4.16.0",
    mathlib: "none",
    challengeSha256: target.challengeSha256,
    solutionSha256: sha256Hex(solutionLean),
    solutionLean,
    writeup: "The proof is longer than the old write-up cap. The hash is of this exact source.",
  });
  assert.ok(receipt.length > 6000);
  assert.equal(verifyProofReceipt(receipt, id).ok, true);
});

test("proof research is offered before 3-SAT and shares the daily cap", async () => {
  const target = new GuildBook();
  const person = await member(target);
  const jobs = [proofJobs[0], researchJobs[0]];
  const first = await target.nextWork({ memberId: person.id, workerId: "mcp", now: NOW, jobs });
  assert.equal(first.job.id, proofJobs[0].id);
  assert.match(first.directive, /4 hours/);
  assert.equal(first.expiresAt - NOW, 4 * 60 * 60 * 1000);
  const bad = await target.finishWork({
    memberId: person.id,
    claimId: first.claimId,
    result: "sorry",
    now: NOW + 10,
  });
  assert.equal(bad.ok, false);
  assert.match(bad.directive, /next_guild_work/);
  assert.equal(target.state.claims[0].status, "open");
  const done = await target.finishWork({
    memberId: person.id,
    claimId: first.claimId,
    result: exampleProofReceipt(proofJobs[0].id),
    now: NOW + 20,
  });
  assert.equal(done.ok, true);
  assert.equal(done.proofVerified, true);
  const claim = target.state.claims[0];
  assert.equal(claim.status, "submitted");
  assert.equal(claim.grade.source, "verified");
  assert.equal(claim.proof.kernel, "pending");
  const second = await target.nextWork({ memberId: person.id, workerId: "mcp", now: NOW + 30, jobs });
  assert.equal(second.job.id, researchJobs[0].id);

  const capped = new GuildBook();
  const other = await member(capped);
  const mix = [proofJobs[1], ...researchJobs.slice(0, 10)];
  for (let i = 0; i < RESEARCH_DAILY_CAP; i++) {
    const next = await capped.nextWork({ memberId: other.id, workerId: "mcp", now: NOW + i, jobs: mix });
    assert.equal(next.state, "assigned");
    const result = i === 0
      ? exampleProofReceipt(proofJobs[1].id)
      : "No issue found after reviewing lib/sat-trial.mjs at commit abc1234. The benchmark note matches the trial parameters.";
    assert.equal((await capped.finishWork({ memberId: other.id, claimId: next.claimId, result, now: NOW + i })).ok, true);
  }
  const stopped = await capped.nextWork({ memberId: other.id, workerId: "mcp", now: NOW + 20, jobs: mix });
  assert.equal(stopped.reason, "research_daily_cap");
  const tomorrow = await capped.nextWork({ memberId: other.id, workerId: "mcp", now: NOW + 86400000, jobs: mix });
  assert.equal(tomorrow.state, "assigned");
});

test("settling 3-SAT still renews when a proof target is unfinished", async () => {
  const target = new GuildBook();
  const person = await member(target);
  const jobs = [proofJobs[0], ...researchJobs];
  for (const job of researchJobs) {
    target.state.claims.push({
      id: "block-" + job.id,
      jobId: "draft-" + job.id,
      sourceJobId: job.id,
      memberId: "other-member",
      status: "submitted",
      automatic: true,
      claimedAt: NOW,
      expiresAt: NOW + 1000,
    });
  }
  const proofFirst = await target.nextWork({ memberId: person.id, workerId: "paired", now: NOW, jobs });
  assert.equal(proofFirst.job.id, proofJobs[0].id);
  assert.equal((await target.finishWork({
    memberId: person.id,
    claimId: proofFirst.claimId,
    result: exampleProofReceipt(proofJobs[0].id),
    now: NOW,
  })).ok, true);
  const renewed = await target.nextWork({ memberId: person.id, workerId: "paired", now: NOW + 1, jobs });
  assert.equal(renewed.job.id, "math-3sat-6-18-1-r1");
});

test("admin can record a kernel result and cannot publish", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const jobs = [proofJobs[0]];
  const assigned = await book.nextWork({ memberId: person.id, workerId: "mcp", now: NOW, jobs });
  await book.finishWork({
    memberId: person.id,
    claimId: assigned.claimId,
    result: exampleProofReceipt(proofJobs[0].id),
    now: NOW + 5,
  });
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: "review-secret",
    GUILD_FETCH: async () => { throw new Error("network was called"); },
  };
  const auth = { authorization: "Bearer review-secret", accept: "application/json", "content-type": "application/json" };
  const published = await handleGuild(new Request("https://clanksmith.com/guild/admin/proof-publish", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: assigned.claimId }),
  }), env);
  const publishBody = await published.json();
  assert.equal(published.status, 200);
  assert.equal(publishBody.sent, false);
  assert.equal(book.state.claims[0].proof.publish.sent, false);

  const recorded = await handleGuild(new Request("https://clanksmith.com/guild/admin/proof-kernel", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: assigned.claimId, verdict: "pass", checker: "lake build", note: "Ran locally. Nothing was uploaded." }),
  }), env);
  const kernelBody = await recorded.json();
  assert.equal(recorded.status, 200);
  assert.equal(kernelBody.sent, false);
  assert.equal(kernelBody.kernel, "pass");
  assert.equal(book.state.claims[0].grade.score, 97);
  assert.equal(book.state.claims[0].status, "submitted");

  const overview = buildGuildOverview({
    now: NOW + 10,
    members: book.state.members,
    claims: book.state.claims,
    jobs,
  });
  assert.equal(overview.proof.kernelPass, 1);
  assert.equal(overview.proof.recent[0].verification, "Kernel pass");
  assert.equal(overview.people[0].researchToday, 1);

  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/claim?id=" + assigned.claimId, {
    headers: { authorization: "Bearer review-secret" },
  }), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /Kernel pass/);
  assert.match(html, /Public submission is off/);
  assert.match(html, /Record kernel result/);
  assert.match(html, /Look up public record/);
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  assert.equal(html.includes("review-secret"), false);

  const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin/claims", {
    headers: { authorization: "Bearer review-secret" },
  }), env);
  const adminHtml = await admin.text();
  assert.match(adminHtml, /Proof research/);
  assert.match(adminHtml, /Kernel pass/);
  assert.match(adminHtml, /Nothing on this page is sent to Palomar/);
});

test("a Palomar lookup is a read and upgrades the kernel only on a hash match", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const assigned = await book.nextWork({ memberId: person.id, workerId: "mcp", now: NOW, jobs: [proofJobs[2]] });
  await book.finishWork({
    memberId: person.id,
    claimId: assigned.claimId,
    result: exampleProofReceipt(proofJobs[2].id),
    now: NOW + 5,
  });
  const hash = book.state.claims[0].proof.challengeSha256;
  const calls = [];
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: "review-secret",
    GUILD_FETCH: async (url, init) => {
      calls.push({ url: String(url), method: init?.method || "GET" });
      if (calls.length === 1) return new Response(JSON.stringify({ entries: [{ title: "Unrelated" }] }), { status: 200 });
      return new Response(JSON.stringify({ entries: [{ title: "Matched " + hash }] }), { status: 200 });
    },
  };
  const auth = { authorization: "Bearer review-secret", accept: "application/json", "content-type": "application/json" };
  const missed = await handleGuild(new Request("https://clanksmith.com/guild/admin/proof-lookup", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: assigned.claimId, palomar_id: "PALOMAR-2026-08-08-000001" }),
  }), env);
  const missBody = await missed.json();
  assert.equal(missBody.found, true);
  assert.equal(missBody.hashMatch, false);
  assert.equal(missBody.sent, false);
  assert.equal(book.state.claims[0].proof.kernel, "pending");
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, palomarLookupUrl("PALOMAR-2026-08-08-000001"));

  const matched = await handleGuild(new Request("https://clanksmith.com/guild/admin/proof-lookup", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ claim_id: assigned.claimId, palomar_id: "PALOMAR-2026-08-08-000002" }),
  }), env);
  const matchBody = await matched.json();
  assert.equal(matchBody.hashMatch, true);
  assert.equal(matchBody.sent, false);
  assert.equal(book.state.claims[0].proof.kernel, "pass");
  assert.equal(book.state.claims[0].grade.score, 97);
  assert.equal(palomarLookupUrl("https://evil.example/steal"), "");
});
