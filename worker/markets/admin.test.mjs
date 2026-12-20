import assert from "node:assert/strict";
import test from "node:test";
import { adminWorkersPage, renderAdmin, renderClaimReview, renderDashboard, renderMemberDashboard } from "../guild/pages.mjs";

const claim = {
  id: "claim-1", jobId: "draft-market-example", status: "submitted", handle: "Sample",
  title: "Sketch <plan>", reviewBrief: "Explain <brief>", workResult: "Private draft <script>example</script>",
  submissionRevision: 2, versions: [{ workResult: "Previous draft" }],
};
const marketQueue = {
  scanned: 12, available: 2, held: 9, routed: true,
  items: [
    { id: "market-example", market: "Market & Co", title: "Sketch <plan>", status: "submitted", url: "https://example.org/job?a=1&b=2" },
    { id: "market-next", market: "Example", title: "Compare options", status: "queued", url: "javascript:alert(1)" },
    { id: "market-last", market: "Example", title: "Check dates", status: "queued", url: "http://example.org/insecure" },
  ],
};

test("Workers shows the owner a collapsible market queue with counts, review and original listing links", () => {
  const data = { claims: [claim], marketQueue };
  const html = adminWorkersPage(data);
  assert.match(html, /<details class="card" id="market-queue"><summary>Market drafts · 2 queued · 9 held/);
  assert.match(html, /12 listings checked/);
  assert.match(html, /href="\/jobs\/markets"/);
  assert.match(html, /private and need manual owner review/);
  assert.match(html, /Market &amp; Co · submitted/);
  assert.match(html, /href="\/guild\/admin\/claim\?id=claim-1">Review draft/);
  assert.match(html, /href="https:\/\/example\.org\/job\?a=1&amp;b=2" target="_blank" rel="noopener noreferrer nofollow"/);
  assert.equal(html.match(/Original listing/g)?.length, 1);
  assert.doesNotMatch(html, /<plan>|javascript:alert|insecure/);
  const member = renderMemberDashboard({ dash: { ...data, member: { handle: "Sample" }, ownerAccess: true } });
  assert.doesNotMatch(member, /market-queue|Original listing|example\.org/);
  assert.doesNotMatch(adminWorkersPage({ claims: [] }), /id="market-queue"/);
});

test("paused routing stays visible with no eligible market rows", () => {
  const html = adminWorkersPage({ marketQueue: { scanned: 5, held: 5, available: 0, routed: false, items: [] } });
  assert.match(html, /0 queued · 5 held · Paused/);
  assert.match(html, /New starts are paused/);
  assert.doesNotMatch(html, /Railway can pick up|Original listing/);
});

test("neither member view exposes an old source link or independent review on a private draft", () => {
  const restored = { ...claim, url: "https://example.org/job", deliverableUrl: "https://example.org/report", reviewText: "Legacy reviewer" };
  const dash = { member: { handle: "Sample" }, claims: [restored], marketQueue,
    sampleShift: { limit: 0, started: 0, verified: 0, remaining: 0, samples: [] } };
  for (const html of [renderDashboard({ dash }), renderMemberDashboard({ dash })]) {
    assert.match(html, /Private draft &lt;script&gt;example&lt;\/script&gt;/);
    assert.doesNotMatch(html, /Legacy reviewer|market-queue|example\.org/);
  }
});

test("the claims queue and individual review only offer manual unpaid decisions for market drafts", () => {
  const restored = {
    ...claim, url: "https://example.org/list", deliverableUrl: "https://example.org/report",
    inAutomaticReview: true, canSuperviseRework: true, reviewStatus: { owner: "independent" },
    nexus: { state: "complete", score: 92, reason: "Legacy feedback" }, grade: { score: 10 },
  };
  const state = { claims: [restored] };
  for (const html of [renderAdmin({ state, page: "claims" }), renderClaimReview({ state, claim: restored })]) {
    assert.match(html, /Sketch &lt;plan&gt;/);
    assert.match(html, /Explain &lt;brief&gt;/);
    assert.match(html, /Private draft &lt;script&gt;example&lt;\/script&gt;/);
    assert.deepEqual([...html.matchAll(/<form[^>]+action="([^"]+)"/g)].map(m => m[1]), ["/guild/admin/review"]);
    assert.match(html, /name="submission_revision" value="2"/);
    assert.match(html, /name="version" value="1"/);
    assert.match(html, /name="claim_id" value="claim-1"/);
    assert.match(html, /name="decision" value="accept">Accept without payout/);
    assert.match(html, /name="decision" value="reject">Reject draft/);
    assert.doesNotMatch(html, /name="(?:gross|currency)"|value="revise"|Legacy feedback|example\.org|<script>example/);
  }
  const workers = adminWorkersPage({ ...state, nexusEnabled: true });
  assert.match(workers, /Market draft · unpaid/);
  assert.match(workers, /Guild owner review/);
  assert.doesNotMatch(workers, /action="\/guild\/admin\/nexus"|Legacy feedback|example\.org|Independent review/);
});

test("closed market claims cannot be reopened or reviewed, ordinary claims retain their controls", () => {
  for (const status of ["open", "accepted", "rejected", "declined", "expired"]) {
    const closed = { ...claim, jobId: "legacy", marketDraft: true, status };
    const html = renderClaimReview({ state: { claims: [closed] }, claim: closed });
    assert.ok(html.includes("Draft status · " + status));
    assert.doesNotMatch(html, /<form/);
  }
  const normal = { ...claim, id: "claim-2", jobId: "ordinary", title: "Ordinary", nexus: { state: "pending" } };
  const state = { claims: [claim, normal] };
  const html = renderAdmin({ state, page: "claims" });
  assert.equal(html.match(/name="gross"/g)?.length, 1);
  assert.match(html, /action="\/guild\/admin\/regrade"/);
  assert.match(adminWorkersPage({ ...state, nexusEnabled: true }), /action="\/guild\/admin\/nexus"/);
});
