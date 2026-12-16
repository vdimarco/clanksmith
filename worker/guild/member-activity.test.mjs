import assert from "node:assert/strict";
import test from "node:test";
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
