import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";

const now = Date.UTC(2026, 11, 28);
const memberId = "member", workerId = "11111111-1111-4111-8111-111111111111";
const issue = "https://github.com/example/editor/issues/123";
const offer = {
  id: "lead-0123456789abcdef", kind: "code_bounty", draftCompatible: true, testMode: "local",
  title: "Restore tab order", payer: "Example", payerScore: 3, amount: "800", currency: "USD",
  programUrl: issue, sourceUrl: issue, payLine: "800 USD posted reward", validUntil: now + 45 * 60000,
  workBrief: "Write a private text proposal for Guild review using only this brief. Propose a keyboard test.",
};

function fixture() {
  const book = new GuildBook();
  book.state.members.push({ id: memberId, handle: "example", status: "active", workLimit: 1 });
  return book;
}

test("private assignment keeps its fixed quote and issue for delivery without creating a payable amount", async () => {
  const desk = fixture();
  const next = await desk.nextWork({ memberId, workerId, pairedWorker: true, draftOnly: true, railwayWorker: true,
    feedEnabled: true, fairGameJobs: [offer], jobs: [], now });
  assert.equal(next.fairGame, true);
  const { claimId, attemptId } = next;
  const result = "Reproduction steps for a local test. Open two synthetic tabs. Press Tab. Expected focus on the second tab. No tests run.";
  const delivery = await desk.finishWork({ memberId, workerId, claimId, attemptId, now: now + 1,
    author: "openai-responses", pairedWorker: true, result });
  assert.equal(delivery.ok, true);
  await desk.saveGrade({ claimId, grade: { score: 90, source: "model" }, now: now + 2 });
  const accepted = await desk.review({ claimId, decision: "accept", now: now + 3 });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.ledger, undefined);
  const book = new GuildBook(structuredClone(desk.state));
  const [stored] = book.state.claims;
  assert.deepEqual(stored.listingQuote, { amount: "800", currency: "USD" });
  assert.equal(stored.payerScore, 3);
  assert.equal(stored.amount, null);
  assert.equal(stored.currency, null);
  const later = now + 3600000;
  const member = await book.dashboard({ memberId, now: later, jobs: [] });
  const changed = { ...offer, payerScore: 1, amount: "50", payLine: "50 USD posted reward", sourceUrl: "https://github.com/example/editor" };
  for (const jobs of [[], [changed]]) {
    const view = await book.adminState({ jobs, now: later });
    const [row] = view.overview.delivery.ownerQueue;
    assert.equal(row.ev, 432); // 800 × 0.9 grade × 0.75 payer × 0.8 accepted
    assert.equal(view.claims[0].ev, row.ev);
    assert.equal(row.maxReward, 800);
    assert.equal(row.currency, "USD");
    assert.equal(row.targetUrl, issue);
    for (const claim of [accepted.claim, member.claims[0], view.claims[0]]) {
      assert.equal(claim.listingQuote, undefined);
      assert.equal(claim.payerScore, undefined);
      assert.equal(claim.offerMark, undefined);
    }
  }
  await book.recordUpstreamLink({ memberId, claimId, url: "https://example.org/receipt", now: later });
  const { ownerQueue, awaitingOutcome } = (await book.adminState({ jobs: [], now: later })).overview.delivery;
  assert.equal(ownerQueue.length, 0);
  assert.equal(awaitingOutcome[0].maxReward, 800);
  assert.equal(awaitingOutcome[0].currency, "USD");
  assert.equal(awaitingOutcome[0].ev, 432);
  assert.equal(book.state.ledger.length, 0);
});

test("a capped listing does not become a fixed quote on a private proposal", async () => {
  const book = fixture();
  const next = await book.nextWork({ memberId, workerId, pairedWorker: true, draftOnly: true, jobs: [
    { ...offer, payLine: "Up to 800 USD" },
  ], now });
  assert.equal(next.state, "assigned");
  const [stored] = book.state.claims;
  assert.equal(stored.listingQuote, undefined);
  assert.equal(stored.amount, null);
  assert.equal(stored.currency, null);
});

test("delivery recovers a legacy posted reward and excludes test members from both owner queues", async () => {
  const book = fixture();
  book.state.members.push({ id: "preview", previewOnly: true, status: "active" });
  const draft = { memberId, status: "accepted", reviewedAt: now, payer: "Example", sourceJobId: offer.id,
    payLine: "Private draft for review", offerMark: "800 USD posted reward|800|USD\nprivate\n", url: issue };
  book.state.claims.push(
    { ...draft, id: "real" },
    { ...draft, id: "test", memberId: "preview" },
    { ...draft, id: "linked-test", memberId: "preview", deliverableUrl: "https://example.org/receipt" },
  );
  const view = await book.adminState({ jobs: [], now });
  const { ownerQueue, awaitingOutcome } = view.overview.delivery;
  assert.deepEqual(ownerQueue.map(c => c.id), ["real"]);
  assert.equal(ownerQueue[0].targetUrl, issue);
  assert.equal(ownerQueue[0].maxReward, 800);
  assert.equal(ownerQueue[0].currency, "USD");
  assert.deepEqual(awaitingOutcome, []);
  assert.equal(view.claims.filter(c => c.evNote === "test_work" && c.ev === 0).length, 2);
  assert.equal(view.outcomes.pending, 1);
});

test("both member pages identify a test ledger while retaining its original records", async () => {
  const { renderDashboard, renderMemberDashboard } = await import("./pages.mjs");
  const book = fixture();
  for (const handle of ["member", "clanksmith_qa"]) {
    book.state.members[0].handle = handle;
    const dash = await book.dashboard({ memberId, jobs: [], now });
    assert.equal(Boolean(dash.testLedger), handle !== "member");
    for (const render of [renderDashboard, renderMemberDashboard]) {
      const page = render({ dash, origin: "https://clanksmith.com" });
      assert.equal(page.includes("Its ledger may include simulated payments."), handle !== "member");
    }
  }
});

test("a qualified private proposal can serve its exact checkout-only twin once on the paired poll", async () => {
  const { importLeads, leadOffer } = await import("./leads.mjs");
  const { qualify } = await import("../fairgame/qualify.mjs");
  const lead = { url: issue, title: "Restore tab order", kind: "code_bounty", payer: "example/editor",
    payerScore: 2, reward: "800 USD posted reward", currency: "USD" };
  const [original] = (await importLeads([], [lead], now)).jobs.map(leadOffer);
  assert.equal(original.draftCompatible, false);
  const date = new Date(now - 86400000).toISOString();
  const row = { repo: "example/editor", number: 123, title: lead.title, labels: ["ui", "💎 Bounty"],
    body: "Bounty: $800. Add a test for two open tabs.", pushedAt: date, updatedAt: date, lastPaidAt: date, paidCount: 2,
    crowd: { attempts: 0, claims: 0, openPrs: 0, mergedPrs: 0, recent: { attempts: 0, claims: 0, openPrs: 0 } },
    reward: { amount: 800, currency: "USD" } };
  const verdict = { payer_real: "yes", still_open: "yes", agent_can_do: "yes", proposal_allowed: "yes",
    reward: 800, currency: "USD", effort_hours: 4, category: "ui" };
  const { offers } = await qualify({ AI: { run: async () => ({ response: JSON.stringify(verdict) }) } }, [row], now);
  assert.equal(offers[0].id, original.id);
  const poll = { now, memberId, workerId, pairedWorker: true, railwayWorker: true,
    draftOnly: true, jobs: [original], fairGameJobs: offers };
  const book = fixture();
  const next = await book.nextWork(poll);
  assert.equal(next.fairGame, true);
  assert.equal(next.job.workBrief, offers[0].workBrief);
  assert.equal((await book.nextWork({ ...poll, now: now + 1 })).claimId, next.claimId);
  assert.equal(book.state.claims.length, 1);
  assert.equal(original.draftCompatible, false);
  for (const conflict of [{ amount: "700" }, { testMode: "live" }, { validUntil: now - 1 }, { id: "another" }]) {
    const held = await fixture().nextWork({ ...poll, jobs: [{ ...original, ...conflict }] });
    assert.equal(held.state, "waiting");
  }
  for (const key of ["closedJobs", "liveTargets"]) {
    const stopped = fixture();
    stopped.state[key] = { [original.id]: { at: now } };
    assert.equal((await stopped.nextWork(poll)).state, "waiting");
  }
});
