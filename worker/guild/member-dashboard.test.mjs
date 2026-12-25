import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { GuildBook, emptyBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { adminWorkersPage, renderClaimReview, renderMemberDashboard } from "./pages.mjs";

const origin = "https://clanksmith.com";
const dash = { member: { handle: "Member" }, workLimit: 2, workStarts: 1, claims: [] };

const reviewed = {
  id: "example", handle: "Sample", title: "Compare two plans", status: "submitted",
  workResult: "Illustrative plan", reviewBrief: "Describe the comparison. <brief>",
  grade: { score: 90, source: "verified", rationale: "Verification passed. <result>" },
  nexus: { state: "complete", score: 75, fit: 30, evidence: 30, clarity: 15, model: "sample/model",
    reason: "The comparison omits the scope of the evidence. <reason>", recommendation: "revise",
    next: "State the limits of the evidence." },
};

test("both dashboards and the individual claim show the two rationales against the saved brief", () => {
  const claims = [reviewed];
  const member = renderMemberDashboard({ dash: { ...dash, claims, ownerAccess: true, nexusEnabled: true } });
  const owner = adminWorkersPage({ claims, nexusEnabled: true });
  const claim = renderClaimReview({ state: { claims }, claim: reviewed });
  for (const html of [member, owner, claim]) {
    assert.match(html, /Guild <b>90\/100<\/b> · Machine check/);
    assert.match(html, /Nexus <b>75\/100<\/b>/);
    assert.match(html, /Score gap · -15 pts/);
    assert.match(html, /15 points below the Guild grade/);
    assert.match(html, /Verification passed\. &lt;result&gt;/);
    assert.match(html, /The comparison omits the scope of the evidence\. &lt;reason&gt;/);
    assert.match(html, /Brief fit 30\/40 · Evidence 30\/40 · Clarity 15\/20/);
    assert.match(html, /Revise\.<\/strong> State the limits of the evidence/);
    assert.match(html, /Nexus assesses how well the writing addresses the brief/);
    assert.match(html, /Nexus is advisory/);
    assert.match(html, /Saved assignment brief/);
    assert.match(html, /Describe the comparison/);
    assert.doesNotMatch(html, /<brief>|<reason>|<result>/);
  }
  for (const html of [member, claim, adminWorkersPage({ claims })]) {
    assert.doesNotMatch(html, /action="\/guild\/admin\/nexus"/);
  }
  assert.match(owner, /<form method="post" action="\/guild\/admin\/nexus"><button[^>]*>Review pending with Nexus<\/button><\/form>/);
  assert.match(owner, /All work history · 1 reviewed/);
  const blank = { ...reviewed, reviewBrief: "   ", nexus: { state: "missing_brief" } };
  assert.doesNotMatch(renderClaimReview({ state: { claims: [blank] }, claim: blank }), /Saved assignment brief/);
  assert.match(owner, /href="#disagreements">1 score gap<\/a>/);
  assert.match(owner, /href="\/guild\/admin\/nexus">View progress<\/a>/);
  assert.match(owner, /across all workers, regardless of filters/);
  assert.match(owner, /sends the saved brief and draft to Fireworks and uses credits/);
});

test("score gaps flag both directions at 15 points, including archived and zero grades", () => {
  const claims = [60, 61, 75, 89, 90, 0].map((score, i) => ({
    ...reviewed, id: "score-" + score, status: "accepted",
    grade: { score, source: i ? "model" : "heuristic" },
    nexus: { ...reviewed.nexus, recommendation: "ready_for_review", next: "none" },
  }));
  for (const html of [renderMemberDashboard({ dash: { ...dash, claims } }), adminWorkersPage({ claims })]) {
    assert.match(html, /data-filter="disagreements"[^>]*>Score gaps <span>3<\/span>/);
    assert.equal((html.match(/ data-disagreement/g) || []).length, 3);
    assert.match(html, /Score gap · \+15 pts/);
    assert.match(html, /Score gap · -15 pts/);
    assert.match(html, /Score gap · \+75 pts/);
    assert.match(html, /class="gap">\+14 pts/);
    assert.match(html, /class="gap">-14 pts/);
    assert.match(html, /Both scores match/);
    assert.match(html, /Heuristic grade 60\/100/);
    assert.match(html, /Model grade 0\/100/);
    assert.doesNotMatch(html, /Ready for review\.<\/strong> none/);
  }
});

test("opposing recommendations require explicit peer and Nexus verdicts, independently of score distance", () => {
  const ready = { ...reviewed.nexus, recommendation: "ready_for_review", next: "none" };
  const claims = [
    { ...reviewed, id: "aligned", reviewText: "REVISE\nAdd scope." },
    { ...reviewed, id: "opposed", grade: { score: 75 }, reviewText: "READY\r\nComplete." },
    { ...reviewed, id: "other", nexus: ready, reviewText: "REVISE\nClarify." },
    { ...reviewed, id: "unknown", nexus: { ...ready, recommendation: "needs_context" }, reviewText: "REVISE\nClarify." },
    { ...reviewed, id: "plain", reviewText: "Draft reads READY." },
    { ...reviewed, id: "missing", nexus: { state: "missing_brief" } },
    { ...reviewed, id: "stale", nexus: { ...ready, state: "unavailable" }, reviewText: "REVISE\nClarify." },
  ];
  for (const html of [renderMemberDashboard({ dash: { ...dash, claims } }), adminWorkersPage({ claims })]) {
    assert.match(html, /id="finding-filter"/);
    assert.match(html, /id="claim-aligned"[^>]*data-disagreement data-findings="revise"/);
    assert.match(html, /id="claim-opposed"[^>]*data-draft data-findings="opposed revise"/);
    assert.match(html, /id="claim-other"[^>]*data-disagreement data-findings="opposed revise"/);
    assert.match(html, /id="claim-unknown"[^>]*data-findings="revise context"/);
    assert.match(html, /id="claim-missing"[^>]*data-findings="missing_brief"/);
    assert.match(html, /id="claim-stale"[^>]*data-findings="revise unavailable"/);
    assert.equal((html.match(/data-findings="opposed/g) || []).length, 2);
    assert.match(html, /The independent reviewer marked the draft ready for review. Nexus suggested changes/);
    assert.match(html, /The independent reviewer asked for changes. Nexus marked the draft ready for review/);
  }
});

test("Guild grade context follows the stored model input even when the brief is available now", () => {
  for (const briefUsed of [undefined, false, true]) {
    const claim = { ...reviewed, grade: { score: 82, source: "model", briefUsed } };
    const claims = [claim];
    for (const html of [renderMemberDashboard({ dash: { ...dash, claims } }), adminWorkersPage({ claims }),
      renderClaimReview({ state: { claims }, claim })]) {
      assert.match(html, briefUsed ? /Guild read the brief and draft/ : /Guild read the draft only/);
      assert.doesNotMatch(html, briefUsed ? /Guild read the draft only/ : /Guild read the brief and draft/);
    }
  }
});

test("member refresh distinguishes memberships with the same handle without exposing raw IDs", () => {
  const identity = id => {
    const html = renderMemberDashboard({ dash: { ...dash, member: { handle: "Sample", id } } });
    assert.ok(!html.includes(id));
    return html.match(/data-view="([a-f0-9]{20})"/)[1];
  };
  assert.equal(identity("example-one"), identity("example-one"));
  assert.notEqual(identity("example-one"), identity("example-two"));
});

test("a failed model attempt does not claim credit for a fallback grade or supply a missing proof score", () => {
  const claim = {
    ...reviewed, grade: { source: "heuristic", score: 75, model: "failed-provider", briefUsed: true },
    gradeHistory: [{ score: null, at: 1, source: "model" }],
    proof: { kernel: "pending", writeupGrade: { source: "heuristic", score: null } },
  };
  const claims = [claim];
  const detail = renderClaimReview({ state: { claims }, claim });
  for (const html of [renderMemberDashboard({ dash: { ...dash, claims } }), adminWorkersPage({ claims }), detail]) {
    assert.match(html, /Heuristic grade/);
    assert.doesNotMatch(html, /failed-provider|Guild read the brief|Earlier grade null|Write-up grade/);
  }
  assert.match(detail, /No model produced this score/);
  assert.match(detail, /The short write-up has no separate model grade/);
  claim.proof.writeupGrade.score = 0;
  assert.match(renderClaimReview({ state: { claims }, claim }), /Write-up grade 0 of 100/);
});

test("missing or restricted reviews do not leak a stale review or count as zero", () => {
  const states = ["missing_brief", "private", "restricted", "pending", "running", "unavailable", "complete"];
  const claims = states.map(state => ({
    ...reviewed, id: state, reviewBrief: ["private", "restricted", "missing_brief"].includes(state) ? "Withheld brief" : "",
    nexus: { ...reviewed.nexus, state, score: state === "complete" ? null : 0 },
  }));
  claims.push({ ...reviewed, id: "legacy", nexus: undefined });
  const owner = adminWorkersPage({ claims, nexusEnabled: true });
  assert.match(owner, /0 reviewed · 1 pending · 1 running/);
  for (const html of [renderMemberDashboard({ dash: { ...dash, claims } }), owner]) {
    assert.doesNotMatch(html, / data-disagreement|Withheld brief|Nexus <b>|The comparison omits|class="gap"/);
    for (const label of ["No saved brief", "Private", "Restricted", "Pending", "Reviewing", "Unavailable"]) {
      assert.ok(html.includes("Nexus · " + label));
    }
  }
});

test("prizes are discoverable without enrolling the member or exposing Atlas", () => {
  const html = renderMemberDashboard({ dash: { ...dash, allowResearch: true, member: { handle: 'A"><script>broken</script>' } } });
  assert.match(html, /id="prizes"/);
  assert.match(html, /Rule 30/);
  assert.match(html, /Vesuvius Challenge/);
  assert.match(html, /Opt in to Skunkworks/);
  assert.match(html, /unpaid plan/);
  assert.match(html, /agent credits/);
  assert.equal((html.match(/name="enabled" value="on"/g)||[]).length, 3);
  assert.doesNotMatch(html, /127\.0\.0\.1|localhost|<script>broken/);
  const joined = renderMemberDashboard({ dash: { ...dash, workLimit: 0, prizeProjects: ["first-letters"] }, notice: "prize-saved" });
  assert.match(joined, /Opt out of Vesuvius Challenge/);
  assert.match(joined, /Opt in to Rule 30/);
  assert.match(joined, /Opted in · work paused/);
  assert.match(joined, /Prize preferences saved/);
});

test("each work item has one permanent anchor and review links stay private", () => {
  const html = renderMemberDashboard({ dash: { ...dash, claims: [
    { id: "a", title: "Open", status: "open", note: "Return to review" },
    { id: "b", title: "Plan", status: "submitted", workResult: "<script>alert(1)</script>", prizeProject: "first-letters" },
    { id: "c", title: "Test", status: "rejected", note: "Try elsewhere" },
  ] } });
  for (const id of ["a","b","c"]) assert.equal(html.split('id="claim-' + id + '"').length, 2);
  assert.match(html, /href="#claim-b"/);
  assert.doesNotMatch(html, /<script>alert|Opt in to Vesuvius/);
  assert.match(html, /&lt;script&gt;alert/);
  for (const name of ["active", "review", "closed"]) assert.match(html, new RegExp('data-group="' + name + '"'));
});

test("reminder changes from an older tab cannot resume a paused worker or change project consent", async () => {
  const state = emptyBook();
  state.members.push({ id:"member", status:"active", workLimit:0, workLimitBeforePause:3, prizeProjects:["first-letters"] });
  state.sessions.push({ memberId:"member", tokenHash:createHash("sha256").update("demo").digest("hex"), expiresAt:Date.now()+60000 });
  const book = new GuildBook(state);
  const save = (fields, source=origin) => handleGuild(new Request(origin+"/guild/reminders", {
    method:"POST", headers:{ cookie:"guild_session=demo",origin:source },body:new URLSearchParams(fields),
  }), { GUILD_BOOK:book });
  const enabled = [["nudges","off"], ["nudges","on"], ["limit","continuous"]];
  assert.equal((await save(enabled, "https://other.example")).status,403);
  assert.equal((await save({})).status,400);
  const response=await save(enabled);
  assert.equal(response.status,303);
  assert.equal(response.headers.get("location"),origin+"/guild/dashboard?notice=reminders#reminders");
  const member=book.member("member");
  assert.equal(member.nudgeOptIn,true);
  assert.equal(member.workLimit,0);
  assert.equal(member.workLimitBeforePause,3);
  assert.deepEqual(member.prizeProjects,["first-letters"]);
  assert.equal((await save({nudges:"off"})).status,303);
  assert.equal(book.member("member").nudgeOptIn,false);
  assert.equal(book.member("member").workLimit,0);
});

test("project choices identify the signed-in membership and explain missing worker activity", () => {
  const paired = { ...dash, member: { handle: "sample & team" }, workerPaired: true };
  const html = renderMemberDashboard({ dash: paired });
  assert.match(html, /Signed in as <a href="\/guild#profile">sample &amp; team<\/a>/);
  assert.match(html, /No worker has checked in for sample &amp; team/);
  for (const change of [{ workerPaired: false }, { lastWorkPoll: Date.now() }, { lastMcpRequest: Date.now() }]) {
    const checked = renderMemberDashboard({ dash: { ...paired, ...change } });
    assert.doesNotMatch(checked, /No worker has checked in/);
  }
});

test("use the paired poll, trusted host label and an opaque activity marker for the signed-in account", () => {
  const paired = { ...dash, workerPaired: true, lastWorkPoll: Date.now(), lastMcpRequest: Date.now(),
    workerPairingId: "1234abcd", pairedState: "waiting", activitySnapshot: 'mock"><script>unsafe</script>' };
  const ordinary = renderMemberDashboard({ dash: paired });
  assert.match(ordinary, /Paired worker · 1234abcd · No check-in yet/);
  assert.match(ordinary, /data-recent="false"/);
  assert.match(ordinary, /href="\/guild\/switch">Switch account/);
  assert.match(ordinary, /data-activity="mock&quot;&gt;&lt;script/);
  assert.match(ordinary, /id="refresh-activity" hidden>New activity · Refresh/);
  assert.doesNotMatch(ordinary, /Railway|<script>unsafe/);
  const railway = renderMemberDashboard({ dash: { ...paired, lastPairedWorkPoll: Date.now() - 3 * 60000,
    railwayWorker: true, waitReason: "no_eligible_work" } });
  assert.match(railway, /Railway worker · 1234abcd · Last poll <time[^>]+>3 min ago/);
  assert.match(railway, /No eligible work at the last poll/);
  const held = renderMemberDashboard({ dash: { ...paired, waitReason: "draft_cooldown",
    waitMessage: "Please wait for <later>. Call next_guild_work again." } });
  assert.match(held, /Please wait for &lt;later&gt;/);
  assert.doesNotMatch(held, /next_guild_work/);
});

test("draft history includes practice, prior versions, active rework and saved results across outcomes", () => {
  const html = renderMemberDashboard({ dash: { ...dash, practice: { claimId: "practice-test", result: "Sample <plan>" }, claims: [
    { id: "edit", title: "Open", status: "open", note: "Revise this", workResult: "Initial attempt" },
    { id: "saved", title: "Accepted", status: "accepted", workResult: "Edited example",
      workAuthor: "openai-responses", railwayWorker: true, versions: [{ result: "Earlier example", source: "Owner", feedback: "Please revise" }] },
    { id: "closed", title: "Declined", status: "rejected", workResult: "Not accepted" },
    { id: "failed", title: "Stopped", status: "failed", note: "interrupted" },
    { id: "manual", title: "Manual", status: "submitted", deliverableUrl: "https://example.org/result" },
    { id: "bad-link", title: "Unsafe", status: "accepted", deliverableUrl: "javascript:alert(1)" },
    { id: "summary", title: "Verification", status: "pending_verification", researchKind: "proximity", workResult: "Example receipt" },
  ] } });
  assert.match(html, /id="work-search" aria-label="Search work history"/);
  assert.match(html, /data-filter="drafts"[^>]*>Drafts <span>4/);
  assert.match(html, /id="claim-practice-test"[^>]+data-draft/);
  assert.match(html, /id="practice-result"/);
  assert.match(html, /Sample &lt;plan&gt;/);
  assert.match(html, /Railway · OpenAI Responses/);
  assert.match(html, /Earlier example/);
  assert.match(html, /<pre class="draft-text">Edited example/);
  assert.match(html, /href="https:\/\/example.org\/result"/);
  assert.match(html, /<pre class="receipt-text">Example receipt/);
  assert.doesNotMatch(html, /javascript:alert/);
  const legacy = renderMemberDashboard({ dash: { ...dash, practice: { result: "First try" } } });
  assert.match(legacy, /id="practice-result"[^>]+data-draft/);
});

test("review rows include the reviewer, reason, next step and retry time", () => {
  const html = renderMemberDashboard({ dash: { ...dash, claims: [
    { id: "reviewing", status: "submitted", title: "Review", reviewStatus: { owner: "independent",
      reason: "Awaiting <review>", nextAction: "No action required.", retryAt: Date.UTC(2026, 0, 6, 20) } },
    { id: "grading", status: "submitted", title: "Grading", reviewStatus: { owner: "grader" } },
    { id: "revision", status: "submitted", title: "Another round", revisionRequest: { queuedAt: 1 } },
  ] } });
  assert.match(html, /data-filter="review"[^>]*>In review <span>3/);
  assert.match(html, /Independent review/);
  assert.match(html, /Awaiting &lt;review&gt; No action required. Next attempt 2026-01-06 15:00 ET/);
  assert.match(html, /Automatic grading/);
  assert.match(html, /Revision queued/);
  assert.doesNotMatch(html, /queued for Codex/);
});

test("routine benchmark receipts have unique links outside the draft and human review counts", () => {
  const workResult = JSON.stringify({ protocol: "clanksmith-3sat-v1", variables: 6, clauses: 18, seed: 2,
    instances: 64, decisionsCrossChecked: 64, satisfiable: 33, unsatisfiable: 31, certificatesChecked: 33,
    formulaAndModelCountSha256: "a".repeat(64) });
  const html = renderMemberDashboard({ dash: { ...dash, claims: [
    { id: "batch", status: "submitted", title: "Sample batch", sourceJobId: "math-3sat-6-18-2", workResult },
  ] } });
  assert.match(html, /<details id="sat-receipts">/);
  assert.match(html, /class="benchmark" id="claim-batch"/);
  assert.equal(html.split('id="claim-batch"').length, 2);
  assert.match(html, /clanksmith-3sat-v1/);
  assert.match(html, /data-filter="drafts"[^>]*>Drafts <span>0/);
  assert.match(html, /data-filter="review"[^>]*>In review <span>0/);
});

test("only the owner sees a link from the member dashboard to the combined worker view", () => {
  const link = /href="\/guild\/admin\/workers">View all workers and drafts/;
  for (const ownerAccess of [false, null, "true", undefined])
    assert.doesNotMatch(renderMemberDashboard({ dash: { ...dash, ownerAccess } }), link);
  assert.match(renderMemberDashboard({ dash: { ...dash, ownerAccess: true } }), link);
});

test("owner overview separates personal controls, all workers and the current Railway account", () => {
  const ownerSummary = { drafts: 22, review: 13, active: 2,
    railway: { handle: "Sample <worker>", drafts: 6, review: 4, active: 0, lastPoll: Date.now() - 120000,
      state: "waiting", reason: "no_eligible_work", memberId: "opaque-account" } };
  const fixture = { ...dash, practice: { result: "Private sample" }, ownerSummary };
  const render = fields => renderMemberDashboard({ dash: { ...fixture, ...fields } });
  for (const ownerAccess of [null, false, "true"]) {
    assert.doesNotMatch(render({ ownerAccess }), /owner-summary|workers#railway|Sample &lt;worker|22 drafts/);
  }
  const html = render({ ownerAccess: true });
  assert.ok(html.indexOf("owner-summary") < html.indexOf('class="totals"'));
  assert.match(html, /0 drafts excluding practice/);
  assert.match(html, /Pause my work/);
  assert.match(html, /My work settings/);
  assert.match(html, /href="\/guild\/admin\/workers#drafts">22 drafts/);
  assert.match(html, /href="\/guild\/admin\/workers#in-review">13 in review/);
  assert.match(html, /href="\/guild\/admin\/workers#open-claims">2 active/);
  assert.match(html, /href="\/guild\/admin\/workers#railway">View Railway work<\/a> · Sample &lt;worker&gt;/);
  assert.match(html, /6 drafts · 4 in review · 0 active/);
  assert.match(html, /Last poll <time[^>]+>2 min ago/);
  assert.match(html, /No eligible work at the last poll/);
  assert.doesNotMatch(html, /opaque-account|<worker>|Connect an agent to get started/);
  const unavailable = render({ ownerAccess: true, ownerSummary: { ...ownerSummary, drafts: null } });
  assert.match(unavailable, /View all workers and drafts/);
  assert.doesNotMatch(unavailable, /owner-summary|workers#railway/);
  const unpaired = render({ ownerAccess: true, ownerSummary: { ...ownerSummary, railway: null } });
  assert.match(unpaired, /22 drafts/);
  assert.doesNotMatch(unpaired, /workers#railway/);
});

test("the Railway filter relies on a current roster match, never a handle or an older draft", () => {
  const claims = [{ memberId: "other", handle: "Railway", railwayWorker: true, id: "old", status: "accepted" }];
  assert.doesNotMatch(adminWorkersPage({ claims }), /data-railway/);
  const html = adminWorkersPage({ claims, workers: [
    { memberId: "other", handle: "Railway", railwayWorker: "true" },
    { memberId: "current", handle: "Worker", railwayWorker: true },
  ] });
  assert.equal(html.match(/ data-railway/g).length, 1);
  assert.match(html, /<option value="[a-f0-9]+" data-railway>Worker · Railway<\/option>/);
  assert.match(html, /id="railway-unavailable"[^>]*hidden>No current Railway account/);
});

test("owner worker view separates polling from active work, and skips practice and private fields", () => {
  const now = Date.UTC(2026, 0, 6, 20);
  const paired = now - 1200000;
  const html = adminWorkersPage({
    activitySnapshot: "demo-marker",
    workers: [
      { memberId: "first-member", handle: "sample & co", lastPairedWorkPoll: paired, lastWorkPoll: now,
        workerPaired: true, railwayWorker: true, workLimit: 2, pairedActivity: { at: paired, state: "waiting", reason: "no_eligible_work" } },
      { memberId: "next-member", handle: "sample & co", lastWorkPoll: now, workLimit: "continuous" },
      { memberId: "other-member", handle: "Another", workerPaired: true, lastWorkPoll: now, workLimit: 0 },
    ],
    claims: [
      { id: "saved&draft", memberId: "first-member", title: "Fixture", status: "submitted", workResult: "Line <three>",
        reviewStatus: { owner: "independent", reason: "Review queued.", nextAction: "Wait for the reviewer.", escalateAt: now + 3600000 },
        workerId: "raw-worker", email: "private@example.invalid" },
      { id: "held", memberId: "other-member", status: "open", title: "Sample assignment" },
      { id: "practice", memberId: "first-member", practice: true, workResult: "Excluded sample" },
    ],
  }, now);
  assert.match(html, /href="\/guild\/admin\/workers" aria-current="page">Workers/);
  assert.match(html, /data-activity="demo-marker"/);
  assert.match(html, /id="refresh-workers"/);
  assert.match(html, /id="worker-filter"/);
  assert.match(html, /id="recent-polls">1</);
  assert.match(html, /Railway · <time[^>]*>20 min ago/);
  assert.match(html, /No eligible work at the last poll/);
  assert.match(html, /data-monitor="recent">Monitoring/);
  assert.match(html, /data-monitor="active">1 active/);
  assert.match(html, /sample &amp; co/);
  assert.equal(new Set([...html.matchAll(/data-pick-worker="([^"]+)"/g)].map(m => m[1])).size, 3);
  assert.match(html, /href="\/guild\/admin\/claim\?id=saved%26draft"/);
  assert.match(html, /Line &lt;three&gt;/);
  assert.match(html, /Wait for the reviewer. Owner review available after 2026-01-06 16:00 ET/);
  assert.doesNotMatch(html, /Excluded sample|first-member|other-member|next-member|private@example|raw-worker|<form|<script type="module" src="\/guild.js"/);
});

test("historical claims still appear when the account no longer polls", () => {
  const html = adminWorkersPage({ workers: [], claims: [
    { id: "archive", title: "Sample", handle: "older", status: "submitted", workResult: "Example text" },
  ] });
  assert.match(html, /<option[^>]+>older<\/option>/);
  assert.match(html, /No poll recorded/);
  assert.match(html, /Open the claim to make a decision/);
  assert.match(html, /Saved drafts<\/span><strong>1/);
});
