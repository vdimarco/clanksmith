import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { handleGuild } from "../guild.mjs";
import { GuildBook, emptyBook } from "./book.mjs";
import { sha256Hex } from "./proof.mjs";

const base = "https://clanksmith.com/guild/";
const id = "11111111-1111-4111-8111-111111111111";
const now = Date.now();

function fixture() {
  const state = emptyBook();
  for (const name of ["one", "two"]) {
    state.members.push({
      id: name, handle: name, email: name + "@example.org", status: "active", workLimit: 1,
      pendingSampleOptIn: true, workerKey: sha256Hex("worker-" + name),
      onboardingPractice: { status: "submitted", result: "practice-only-" + name, claimId: "practice-" + name },
    });
    state.sessions.push({ memberId: name, tokenHash: sha256Hex(name), expiresAt: now + 3600000 });
    state.claims.push({
      memberId: name, id: "draft-" + name, jobId: "test-job-" + name, title: "title-" + name, workResult: "saved-" + name,
      workerId: id, automatic: true, claimedAt: now - 3000, submittedAt: now - 1000, status: "submitted", workAuthor: "openai-responses",
    });
  }
  const book = new GuildBook(state);
  const env = { GUILD_BOOK: book, X_REVIEW_TOKEN: "owner", FAIRGAME_ROUTE: sha256Hex("fairgame:v1:two:" + id) };
  const get = (path, headers = {}, method = "GET") => handleGuild(new Request(base + path, { headers, method }), env);
  return { book, get, env };
}

test("an open member dashboard sees only its own activity marker and requires a current sign-in", async () => {
  const { book, get } = fixture();
  const path = "dashboard/activity";
  assert.equal((await get(path)).status, 401);
  const headers = { cookie: "guild_session=one" };
  assert.equal((await get(path, headers, "POST")).status, 405);
  const page = await (await get("dashboard", headers)).text();
  assert.match(page, /saved-one/);
  assert.doesNotMatch(page, /saved-two|practice-only-two|\/admin\/workers/);
  const before = structuredClone(book.state);
  const signal = await get(path, headers);
  assert.equal(signal.headers.get("cache-control"), "no-store");
  const initial = await signal.json();
  assert.deepEqual(Object.keys(initial), ["snapshot"]);
  assert.match(initial.snapshot, /^[a-f0-9]{64}$/);
  assert.ok(page.includes(initial.snapshot));
  assert.deepEqual(book.state, before);
  book.state.claims[1].status = "rejected";
  book.member("two").lastPairedWorkPoll = now;
  assert.deepEqual(await (await get(path, headers)).json(), initial);
  book.state.claims[0].status = "accepted";
  assert.notDeepEqual(await (await get(path, headers)).json(), initial);
  book.state.sessions[0].expiresAt = now - 1;
  assert.equal((await get(path, headers)).status, 401);
});

test("only the owner sees combined claims and the owner activity indicator, without consuming member notices", async () => {
  const { book, get } = fixture();
  const path = "admin/workers";
  const cookie = "guild_session=one";
  const auth = { authorization: "Bearer owner" };
  book.state.claims[0].grade = { score: 0, source: "model", rationale: "<script>bad</script>" };
  book.state.claims[0].reworkClosed = "returned";
  book.state.claims[1].proof = { kernel: "pending", static: "pass" };
  const before = structuredClone(book.state);
  assert.equal((await get(path, auth, "POST")).status, 405);
  assert.equal((await get(path, { authorization: "Bearer other" })).status, 401);
  assert.equal((await get(path + "/activity", { cookie })).status, 401);
  assert.doesNotMatch(await (await get(path, { cookie })).text(), /saved-one|saved-two/);
  const page = await get(path, auth);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /saved-one/);
  assert.match(html, /saved-two/);
  assert.match(html, /Model grade 0\/100. &lt;script&gt;/);
  assert.match(html, /previous rework ended/);
  assert.match(html, /record the kernel result/);
  assert.doesNotMatch(html, /example\.org|practice-only-|11111111-1111/);
  const signal = await (await get(path + "/activity", auth)).json();
  assert.deepEqual(Object.keys(signal), ["snapshot"]);
  assert.ok(html.includes(signal.snapshot));
  assert.deepEqual(book.state, before);
  book.state.claims[1].status = "accepted";
  assert.notDeepEqual(await (await get(path + "/activity", auth)).json(), signal);
  const ownerHome = await (await get("dashboard", { cookie, ...auth })).text();
  assert.match(ownerHome, /\/guild\/admin\/workers/);
  assert.doesNotMatch(ownerHome, /saved-two/);
});

test("only the last paired poll supplies the waiting status, including for a legacy worker", async () => {
  const { book, env } = fixture();
  const member = book.member("two");
  const poll = await book.nextWork({ memberId: "two", workerId: id, jobs: [], now, pairedWorker: true, railwayWorker: true, draftOnly: true });
  assert.equal(poll.ok, true);
  assert.equal(member.pairedActivity.railway, true);
  assert.equal(member.pairedActivity.state, poll.state);
  const legacy = { now, route: env.FAIRGAME_ROUTE };
  const worker = async () => (await book.workerOverview(legacy)).workers.find(w => w.handle === "two");
  assert.equal((await worker()).railwayWorker, true);
  await book.nextWork({ memberId: "two", jobs: [], now: now + 1, pairedWorker: false, railwayWorker: true });
  member.lastWait = { reason: "sample-other-wait" };
  const dash = await book.dashboard({ memberId: "two", jobs: [], now: now + 2 });
  assert.equal(dash.railwayWorker, true);
  assert.equal(dash.lastPairedWorkPoll, now);
  assert.equal(dash.waitReason, poll.reason || "");
  delete member.pairedActivity;
  assert.equal((await worker()).railwayWorker, true);
  legacy.route = sha256Hex("fairgame:v1:one:" + id);
  assert.equal((await worker()).railwayWorker, false);
  member.lastPairedWorkPoll++;
  assert.equal((await worker()).railwayWorker, false);
});

test("a scheduled Guild wait reaches the correct dashboards and expires without a new poll", async () => {
  const { book, get } = fixture();
  const worker = book.member("two");
  const at = now - 3600000;
  const until = now + 600000;
  worker.lastPairedWorkPoll = at;
  worker.lastWorkPoll = now;
  worker.pairedActivity = { at, state: "waiting", railway: true, reason: "paid_draft_pause", cooldownUntil: until };
  const owner = { authorization: "Bearer owner", cookie: "guild_session=one" };
  const member = { cookie: "guild_session=two" };
  const page = async (headers, path = "dashboard") => (await get(path, headers)).text();
  const admin = await page(owner, "admin/workers");
  assert.match(admin, /data-monitor="waiting">Waiting/);
  for (const html of [admin, await page(owner), await page(member)]) {
    assert.match(html, /Paid drafts paused until [^<]+ ET/);
    assert.ok(html.includes('data-poll="' + at + '"'));
    assert.ok(html.includes('data-draft-wait="' + until + '"'));
  }
  assert.doesNotMatch(await page({ cookie: "guild_session=one" }), /data-draft-wait|Paid drafts paused/);
  const dash = time => book.dashboard({ memberId: "two", jobs: [], now: time });
  const before = await dash(now);
  const after = await dash(until);
  assert.notEqual(before.activitySnapshot, after.activitySnapshot);
  assert.equal(after.pairedCooldownUntil, undefined);
  worker.pairedActivity.reason = "draft_cooldown";
  assert.match(await page(member), /New drafts on hold until/);
  worker.workLimit = 0;
  assert.doesNotMatch(await page(member), /data-draft-wait/);
  assert.doesNotMatch(await page(owner, "admin/workers"), /data-draft-wait|data-monitor="waiting"/);
});

test("the dashboard clock keeps a scheduled wait distinct from a recent poll until the deadline", () => {
  const script = readFileSync(new URL("../../site/guild-dashboard.js", import.meta.url), "utf8");
  const update = script.slice(script.indexOf("function updateTimes()"), script.indexOf("const route ="));
  const badge = { dataset: { monitor: "waiting" }, textContent: "Waiting" };
  const hold = { dataset: { draftWait: String(now + 1000) }, removeAttribute() { delete this.dataset.draftWait; } };
  const monitor = { querySelector: key => key === "[data-monitor]" ? badge : hold.dataset.draftWait && hold };
  const time = { dataset: { poll: String(now - 3600000) }, closest: key => key === ".worker-monitor" ? monitor : null };
  const total = {};
  const document = { querySelectorAll: key => key === "[data-draft-wait]" ? [hold] : [time], getElementById: () => total };
  const render = at => runInNewContext(update + "\nupdateTimes()", { document, Date: { now: () => at } });
  render(now);
  assert.equal(total.textContent, 0);
  assert.equal(badge.textContent, "Waiting");
  render(now + 1000);
  assert.equal(badge.dataset.monitor, "idle");
  assert.match(hold.textContent, /pause ended/);
});

test("Doctor separates paired activity from MCP and ignores a stale worker route", async () => {
  const desk=new GuildBook();
  const now=Date.now();
  const member={id:"railway",handle:"member-one",status:"active",lastMcpRequest:now,workerKey:"paired",lastPairedWorkPoll:now-4000,
    pairedActivity:{at:now-4000,railway:true,state:"waiting",reason:"no_eligible_work"}};
  desk.state.members.push(member);
  const status=()=>desk.doctorStatus({memberId:member.id,jobs:[],now});
  const sample=await status();
  assert.equal(sample.accountLabel,"member-one");
  assert.equal(sample.agent.railwayWorker,true);
  assert.equal(sample.agent.pairedReason,"no_eligible_work");
  member.lastPairedWorkPoll++;
  member.handle="private@example.org";
  const fresh=await status();
  assert.equal(fresh.agent.railwayWorker,false);
  assert.equal(fresh.agent.pairedReason,"");
  assert.equal(fresh.accountLabel,"");
});

test("the owner shortcut combines live counts without sending another membership's drafts to the personal page", async () => {
  const {book,get,env}=fixture();
  const worker=book.member("two");
  worker.lastPairedWorkPoll=now;
  worker.pairedActivity={at:now,state:"waiting",railway:true,reason:"no_eligible_work"};
  const headers={cookie:"guild_session=one",authorization:"Bearer owner"};
  const owner=await book.workerOverview({now,summaryOnly:true,route:env.FAIRGAME_ROUTE});
  assert.deepEqual(owner.summary,{drafts:2,review:2,active:0,
    railway:{handle:"two",drafts:1,review:1,active:0,lastPoll:now,state:"waiting",reason:"no_eligible_work"}});
  assert.equal(owner.claims,undefined);
  const page=await (await get("dashboard",headers)).text();
  const signal=async()=> (await (await get("dashboard/activity",headers)).json()).snapshot;
  const before=await signal();
  assert.ok(page.includes(before));
  assert.doesNotMatch(page,/saved-two|practice-only-two|two@example/);
  book.state.claims[1].status="accepted";
  assert.notEqual(await signal(),before);
});

test("an unchanged score with new evidence refreshes both dashboards and only its own membership", async () => {
  const { book } = fixture();
  const claim = book.state.claims[0];
  claim.grade = { source: "heuristic", score: 75 };
  const read = async () => ({
    owner: (await book.workerOverview({ now, activityOnly: true })).snapshot,
    mine: (await book.dashboardActivity({ memberId: "one", now })).snapshot,
    other: (await book.dashboardActivity({ memberId: "two", now })).snapshot,
  });
  let before = await read();
  async function changed() {
    const after = await read();
    assert.notEqual(after.owner, before.owner);
    assert.notEqual(after.mine, before.mine);
    assert.equal(after.other, before.other);
    before = after;
  }
  const grade = { score: 75, source: "model", model: "example", rationale: "Initial review", briefUsed: false };
  for (const patch of [{}, { briefUsed: true }, { model: "another" }, { rationale: "Updated review" }]) {
    Object.assign(grade, patch);
    assert.equal((await book.saveGrade({ claimId: claim.id, grade, now })).ok, true);
    await changed();
  }
  claim.proof = { kernel: "pending" };
  before = await read();
  assert.equal((await book.attachWriteupGrade({ claimId: claim.id, grade })).ok, true);
  await changed();
});

test("heuristic and verified scores never credit the attempted model, including historical fallback metadata", async () => {
  const { book } = fixture();
  const claim = book.state.claims[0];
  const fallback = { score: 70, source: "heuristic", model: "unavailable-model", briefUsed: true };
  claim.grade = { ...fallback };
  const original = structuredClone(claim);
  const overview = await book.workerOverview({ now });
  assert.deepEqual(claim, original);
  assert.equal(overview.claims[0].grade.model, undefined);
  const saved = await book.saveGrade({ claimId: claim.id, grade: fallback, keepHistory: true, now });
  assert.equal(saved.ok, true);
  claim.proof = { kernel: "pending" };
  const attachment = await book.attachWriteupGrade({ claimId: claim.id, grade: fallback });
  assert.equal(attachment.ok, true);
  for (const grade of [saved.grade, saved.previous, attachment.writeupGrade]) {
    assert.equal(grade.source, "heuristic");
    assert.equal(grade.model, undefined);
    assert.equal(grade.briefUsed, undefined);
  }
  const verified = await book.saveGrade({ claimId: claim.id, grade: { ...fallback, source: "verified" }, now });
  assert.equal(verified.grade.model, undefined);
  assert.equal(verified.grade.briefUsed, undefined);
});

test("legacy practice claims stay out of owner records, totals and the activity signal", async () => {
  const { book } = fixture();
  const original = await book.workerOverview({ now });
  book.state.claims.push(
    { id: "legacy", kind: "practice", memberId: "one", status: "submitted", workResult: "Hidden" },
    { id: "older", practice: true, memberId: "two", status: "open", workResult: "Hidden" },
  );
  const summary = await book.workerOverview({ now, summaryOnly: true });
  assert.equal(summary.summary.drafts, 2);
  assert.equal(summary.summary.review, 2);
  assert.equal(summary.summary.active, 0);
  assert.equal(summary.snapshot, original.activitySnapshot);
  assert.deepEqual(await book.workerOverview({ now }), original);
});
