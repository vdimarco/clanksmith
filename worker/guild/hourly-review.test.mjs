import assert from "node:assert/strict";
import test from "node:test";
import { handleGuild } from "../guild.mjs";
import { emptyBook, GuildBook } from "./book.mjs";
import { proofTarget, sha256Hex, verifyProofReceipt } from "./proof.mjs";

const token = "ghr_" + "a".repeat(64);
const held = Array.from({ length: 9 }, () => crypto.randomUUID());
const brief = "Check the menu layout on a local checkout. Record the file, test command, and results in a private draft.";
const text = "Reviewed src/components/Menu.tsx at commit abc1234 on a local checkout. I ran npm test -- Menu. 4 passed. Expected the menu to close. Actual: it closed.";
const note = "Accepted the private menu layout report for the documented local checks.";

function draft(overrides = {}) {
  return {
    id: crypto.randomUUID(), memberId: "one", workerId: "fixture", handle: "Ada",
    automatic: true, status: "submitted", claimedAt: Date.now() - 7200000,
    submittedAt: Date.now() - 3600000, submissionRevision: 1,
    sourceJobId: "gh-expensify-1234", jobId: "draft-gh-expensify-1234", title: "Menu layout",
    payLine: "Private draft for review", amount: "", currency: "", reviewBrief: brief, workResult: text,
    grade: { score: 83, source: "model", model: "fixture", flags: [] },
    autoReview: { action: "hold", reasons: ["score below the automatic threshold"], applied: false },
    ...overrides,
  };
}

function fixture(...claims) {
  const state = emptyBook();
  state.members.push({ id: "one", handle: "Ada", email: "private@example.org", status: "active", workLimit: 1 });
  state.claims.push(...claims);
  // Simulate a cold start using only the last serialized state saved by GuildBook.run.
  let saved = JSON.stringify(state);
  const env = {
    GUILD_HOURLY_HASH: sha256Hex(token),
    GUILD_HOURLY_HOLDS: held.map(id => sha256Hex(id)).join(","),
  };
  function restart() {
    env.GUILD_BOOK = new GuildBook(JSON.parse(saved), { persist: value => { saved = JSON.stringify(value); } });
  }
  restart();
  async function post(body, key = token) {
    const response = await handleGuild(new Request("https://clanksmith.com/guild/hourly-review", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify(body),
    }), env);
    const result = await response.json();
    if (!response.ok) assert.notEqual(result.ok, true);
    return result;
  }
  async function reserve() {
    const result = await post({ op: "reserve" });
    assert.equal(result.ok, true);
    return result.row;
  }
  return { env, restart, post, reserve };
}

test("hourly review requires its own token and the complete owner hold list", async () => {
  const { env, post } = fixture(draft());
  assert.notEqual((await post({ op: "reserve" }, "ghr_" + "b".repeat(64))).ok, true);
  env.GUILD_HOURLY_HOLDS = held.slice(1).map(id => sha256Hex(id)).join(",");
  assert.notEqual((await post({ op: "reserve" })).ok, true);
  assert.equal(env.GUILD_BOOK.state.claims[0].status, "submitted");
});

test("only unpaid private submissions with a saved brief and revision can leave the queue", async () => {
  const eligible = draft({ autoReview: undefined });
  const other = [
    ...held.map(id => ({ id })), { amount: "0.01" }, { currency: "USD" }, { commissioned: true },
    { payLine: "10 CAD agreed fee" }, { requiresSpecialistReview: true, reworkClosed: "stalled" },
    { specialistReview: true }, { ownerHold: "Manual review" }, { autoReview: { action: "hold", undone: true } },
    { automatic: false, jobId: "gh-expensify-1234" }, { practice: true }, { revisionRequest: { queuedAt: Date.now() } },
    { reviewQueued: true }, { status: "open" }, { status: "accepted" }, { status: "rejected" },
    { reviewBrief: "" }, { submissionRevision: 0 }, { workResult: "" },
  ].map(overrides => draft({ ...overrides, workResult: overrides.workResult ?? "Hidden draft" }));
  const { env, post, reserve } = fixture(...other, eligible);
  const inspected = await post({ op: "inspect" });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.eligible, 1);
  assert.ok(inspected.protected >= held.length);
  assert.doesNotMatch(JSON.stringify(inspected), /Hidden draft|Menu\.tsx|private@example/);
  const row = await reserve();
  assert.equal(row.id, eligible.id);
  assert.equal(row.sourceJobId, eligible.sourceJobId);
  assert.equal(row.brief, brief);
  assert.equal(row.text, text);
  assert.doesNotMatch(JSON.stringify(row), /Hidden draft|private@example/);
  assert.equal(await reserve(), null);
  const forged = { id: held[0], lease: row.lease };
  assert.notEqual((await post({ op: "commit", ...forged, action: "reject", note })).ok, true);
  assert.notEqual((await post({ op: "receipt", ...forged })).ok, true);
  assert.equal(env.GUILD_BOOK.state.claims[0].status, "submitted");
  assert.deepEqual(env.GUILD_BOOK.state.ledger, []);
});

test("a lease cannot act on another private claim or authorize a payout", async () => {
  const { env, post, reserve } = fixture(draft(), draft({ sourceJobId: "gh-expensify-2345", jobId: "draft-gh-expensify-2345" }));
  const first = await reserve();
  const second = await reserve();
  assert.notEqual(first.id, second.id);
  const wrong = { id: second.id, lease: first.lease };
  assert.notEqual((await post({ op: "commit", ...wrong, action: "reject", note })).ok, true);
  assert.notEqual((await post({ op: "commit", id: first.id, lease: first.lease, action: "pay", note })).ok, true);
  assert.deepEqual(env.GUILD_BOOK.state.claims.map(c => c.status), ["submitted", "submitted"]);
  assert.deepEqual(env.GUILD_BOOK.state.ledger, []);
});

test("an uncertain submission stays with the owner without being reviewed again after restart", async () => {
  const { env, restart, post, reserve } = fixture(draft());
  const { id, lease } = await reserve();
  const held = await post({ op: "commit", id, lease, action: "hold", note: "The reported results need owner confirmation." });
  assert.equal(held.ok, true);
  restart();
  assert.equal(await reserve(), null);
  assert.equal(env.GUILD_BOOK.state.claims[0].status, "submitted");
  assert.deepEqual(env.GUILD_BOOK.state.ledger, []);
});

test("concurrent reservations survive restart and a repeated approval has a single private receipt", async () => {
  const { env, restart, post, reserve } = fixture(draft());
  const results = await Promise.all([reserve(), reserve()]);
  assert.equal(results.filter(Boolean).length, 1);
  const { id, lease } = results.find(Boolean);
  assert.ok(lease);
  restart();
  assert.equal(await reserve(), null);
  const args = { memberId: "one", now: Date.now(), jobs: [] };
  for (const view of [await env.GUILD_BOOK.dashboard(args), await env.GUILD_BOOK.agentView(args)]) {
    assert.equal(view.claims[0].id, id);
    assert.equal(JSON.stringify(view).includes(lease), false);
  }
  const commit = { op: "commit", id, lease, action: "accept", note };
  const accepted = await post(commit);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.status, "accepted");
  const first = JSON.stringify(env.GUILD_BOOK.state.claims[0]);
  restart();
  await post(commit);
  await post({ ...commit, action: "reject", note: "Conflicting decision." });
  const receipt = await post({ op: "receipt", id, lease });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.action, "accept");
  assert.equal(receipt.status, "accepted");
  assert.equal(receipt.note, note);
  assert.equal(receipt.ledgerClear, true);
  assert.equal(JSON.stringify(env.GUILD_BOOK.state.claims[0]), first);
  assert.deepEqual(env.GUILD_BOOK.state.ledger, []);
  assert.equal(await reserve(), null);
});

test("a changed draft, revision, fee, ledger, or owner hold invalidates a pending decision", async () => {
  for (const change of [
    c => { c.workResult += " Changed."; }, c => { c.submissionRevision++; },
    c => { c.reviewBrief = "Updated instructions."; }, c => { c.manualHold = true; },
    c => { c.amount = "1"; c.currency = "CAD"; }, c => { c.requiresSpecialistReview = true; },
    (c, state) => state.ledger.push({ claimId: c.id, status: "owed" }),
  ]) {
    const { env, post, reserve } = fixture(draft());
    const { id, lease } = await reserve();
    const state = env.GUILD_BOOK.state;
    change(state.claims[0], state);
    const ledger = structuredClone(state.ledger);
    assert.notEqual((await post({ op: "commit", id, lease, action: "accept", note })).ok, true);
    assert.equal(env.GUILD_BOOK.state.claims[0].status, "submitted");
    assert.deepEqual(env.GUILD_BOOK.state.ledger, ledger);
  }
});

test("a private draft can be returned once and the revised submission requires its own decision", async () => {
  const { env, post, reserve } = fixture(draft());
  const first = await reserve();
  const request = { op: "commit", id: first.id, lease: first.lease, action: "rework",
    note: "Add a keyboard check and report the exact local test result." };
  const returned = await post(request);
  assert.equal(returned.ok, true);
  assert.equal(returned.status, "open");
  assert.equal(await reserve(), null);
  const book = env.GUILD_BOOK;
  const saved = await book.finishWork({ memberId: "one", claimId: first.id, workerId: "fixture",
    now: Date.now(), result: text + " The Escape key closed the menu in the local keyboard test." });
  assert.equal(saved.ok, true);
  assert.equal(saved.submissionRevision, 2);
  const next = await reserve();
  assert.equal(next.id, first.id);
  assert.notEqual(next.lease, first.lease);
  assert.equal(next.returned, true);
  assert.notEqual((await post({ ...request, lease: next.lease })).ok, true);
  assert.equal(book.state.claims[0].status, "submitted");
  assert.deepEqual(book.state.ledger, []);
});

test("served grader rework that expires without replacement can only be rejected or held", async () => {
  const { env, reserve, post } = fixture(draft({ autoReview: undefined, grade: { score: 25 } }));
  const book = env.GUILD_BOOK;
  const now = Date.now() - 45 * 60000;
  const [expected] = await book.autoReviewQueue({ now });
  const result = await book.applyAutoReview({ claimId: expected.id, expected, action: "rework",
    note: "The report is missing the local test output.", now });
  assert.equal(result.ok, true);
  const served = await book.nextWork({ memberId: "one", workerId: "fixture", jobs: [], now: now + 100 });
  assert.equal(served.claimId, expected.id);
  book.expire(Date.now());
  const row = await reserve();
  assert.equal(row?.expired, true);
  const commit = { op: "commit", id: row.id, lease: row.lease, note: "The rework deadline passed without a revised report." };
  for (const action of ["accept", "rework"]) assert.notEqual((await post({ ...commit, action })).ok, true);
  assert.equal((await post({ ...commit, action: "reject" })).status, "rejected");
  assert.deepEqual(book.state.ledger, []);
});

test("an assignment conflict earns only triage credit and never becomes a delivery task", async () => {
  const { env, post, reserve } = fixture(draft({
    reviewBrief: "Flag the issue if it is already assigned to someone else.",
    workResult: "Issue #1234 was already assigned to another contributor. No implementation or tests were attempted.",
  }));
  const { id, lease } = await reserve();
  const input = { op: "commit", id, lease, note: "Confirmed that the issue is already assigned." };
  assert.notEqual((await post({ ...input, action: "accept" })).ok, true);
  const result = await post({ ...input, action: "triage" });
  assert.equal(result.status, "accepted");
  const book = env.GUILD_BOOK;
  assert.equal(book.state.claims[0].reviewScope, "triage");
  assert.match(book.state.claims[0].note, /triage credit only/i);
  const admin = await book.adminState({ jobs: [], now: Date.now() + 30 * 86400000 });
  assert.deepEqual(admin.overview.delivery.ownerQueue, []);
  assert.deepEqual(book.state.ledger, []);
});

test("only an exact verified template can record a kernel pass alongside approval", async () => {
  const sourceJobId = "math-proof-double-add";
  const target = proofTarget(sourceJobId);
  for (const tactic of ["omega", "omega "]) {
    const solutionLean = target.challenge.replace("  sorry\n", "  " + tactic + "\n");
    const workResult = JSON.stringify({
      protocol: "clanksmith-proof-v1", jobId: sourceJobId, polarity: "proof",
      mathlib: "none", toolchain: "leanprover/lean4:v4.36.0", challengeSha256: target.challengeSha256,
      solutionLean, solutionSha256: sha256Hex(solutionLean),
      writeup: "The arithmetic identity follows directly from the local arithmetic solver.",
    });
    const proof = verifyProofReceipt(workResult, sourceJobId).record;
    assert.equal(proof.kernel, "pending");
    const { env, post, reserve } = fixture(draft({ sourceJobId, jobId: "draft-" + sourceJobId,
      researchKind: "proof", reviewBrief: target.job.workBrief, workResult, proof }));
    const { id, lease } = await reserve();
    const result = await post({ op: "commit", id, lease, action: "accept", note: "The locked statement and proof match." });
    const claim = env.GUILD_BOOK.state.claims[0];
    const matches = tactic === "omega";
    assert.equal(result.ok, matches);
    assert.equal(claim.status, matches ? "accepted" : "submitted");
    assert.equal(claim.proof.kernel, matches ? "pass" : "pending");
    assert.deepEqual(env.GUILD_BOOK.state.ledger, []);
  }
});
