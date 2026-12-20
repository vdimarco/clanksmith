import assert from "node:assert/strict";
import test from "node:test";
import { captureGuildEvent, posthogHost, flushGuildAnalytics, analyticsConfig } from "./analytics.mjs";
import { handleGuild } from "../guild.mjs";
import { GuildBook } from "./book.mjs";

test("funnel capture is a no-op without POSTHOG_KEY and never sends an email", async () => {
  assert.equal(posthogHost({}), "https://us.i.posthog.com");
  assert.equal(posthogHost({ POSTHOG_HOST: "https://eu.i.posthog.com" }), "https://eu.i.posthog.com");
  let called = 0;
  const skipped = await captureGuildEvent({}, { event: "signup_started", memberId: "m1" }, async () => { called += 1; return { ok: true }; });
  assert.equal(skipped.sent, false);
  assert.equal(called, 0);

  const book = new GuildBook();
  const calls = [];
  const env = {
    GUILD_BOOK: book,
    GUILD_DEV_LINKS: "true",
    POSTHOG_KEY: "phc_TestFunnelKey",
    POSTHOG_HOST: "https://eu.i.posthog.com",
    X_REVIEW_TOKEN: "review-secret",
    RESEND_API_KEY: "re_test",
    JOB_FORWARD_FROM: "guild@clanksmith.com",
    GUILD_FETCH: async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 200, json: async () => ({}) };
    },
    ASSETS: { fetch: async () => new Response("ok", { headers: { "content-type": "text/html" } }) },
  };
  const join = await handleGuild(new Request("https://clanksmith.com/guild/join", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "funnel@fixtures.localhost", handle: "funnel" }),
  }), env);
  assert.equal(join.status, 200);
  const memberId = book.state.members[0].id;
  const events = calls.filter((row) => String(row.url).includes("posthog.com")).map((row) => row.body);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "signup_started");
  assert.equal(events[0].distinct_id, memberId);
  assert.equal(events[0].properties.member_id, memberId);
  assert.equal(JSON.stringify(events).includes("funnel@fixtures.localhost"), false);
  assert.equal(JSON.stringify(events).includes("phc_TestFunnelKey") && events[0].api_key === "phc_TestFunnelKey", true);
  assert.doesNotMatch(JSON.stringify(events[0].properties), /@|token|secret/i);

  const again = await handleGuild(new Request("https://clanksmith.com/guild/join", {
    method: "POST",
    headers: { origin: "https://clanksmith.com", "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: "funnel@fixtures.localhost", handle: "funnel" }),
  }), env);
  assert.equal(again.status, 200);
  const signups = calls.filter((row) => row.body?.event === "signup_started");
  assert.equal(signups.length, 1);
});

test("the desk queues each funnel step by member id and does not repeat the firsts", async () => {
  const book = new GuildBook();
  const now = 5_000;
  const joined = await book.upsertJoin({ email: "steps@example.com", handle: "steps", now });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "steps-link", expiresAt: now + 10_000, now });
  await book.consumeLink({
    tokenHash: "steps-link", sessionHash: "steps-session", sessionExpires: now + 20_000,
    agentTokenHash: "steps-agent", agentToken: "gld_steps", now: now + 1,
  });
  await book.findMemberByTokenHash({ tokenHash: "steps-agent", mcpRequest: true });
  const job = { id: "job-steps", title: "Steps", url: "/jobs/job-steps", payLine: "2 ETH", amount: "2", currency: "ETH" };
  const claimed = await book.claim({ memberId: joined.member.id, job, now: now + 2 });
  const finding = "No issue found after reviewing worker/guild/book.mjs at commit abc1234. I read createClaim.";
  await book.finishWork({ memberId: joined.member.id, claimId: claimed.claim.id, result: finding, now: now + 3 });
  const accepted = await book.review({ claimId: claimed.claim.id, decision: "accept", gross: "2", currency: "ETH", now: now + 4 });
  await book.markPaid({ ledgerId: accepted.ledger.id, reference: "note", now: now + 5 });
  await book.finishWork({ memberId: joined.member.id, claimId: claimed.claim.id, result: finding, now: now + 6 });
  const events = [...await book.leaseAnalytics({now}), ...await book.leaseAnalytics({now})];
  assert.deepEqual(events.map((row) => row.event), [
    "signup_started",
    "signin_completed",
    "connector_connected",
    "first_assignment",
    "first_submission",
    "submission_passed_gate",
    "submission_approved",
    "payout_marked_paid",
  ]);
  assert.equal(events.every((row) => row.memberId === joined.member.id && !JSON.stringify(row.properties).includes("@")), true);
  assert.equal((await book.leaseAnalytics({ now: 5000 })).length, 0);
});

test("empty analytics reads skip writes and concurrent drains deliver queued events once", async () => {
  let saves = 0;
  const book = new GuildBook(undefined, { persist: async () => { saves++; } });
  assert.deepEqual(await book.leaseAnalytics({ now: 5000 }), []);
  assert.equal(saves, 0);
  const queued = [{ event: "signup_started" }, { event: "signin_completed" }];
  book.state.members.push({ id: "fixture", analytics: { queue: structuredClone(queued) } });
  const drained = await Promise.all([book.leaseAnalytics({ now: 5000 }), book.leaseAnalytics({ now: 5000 })]);
  assert.deepEqual(drained.flat().map(({ event }) => ({ event })), queued);
  const before = saves;
  assert.ok(before > 0);
  assert.deepEqual(await book.leaseAnalytics({ now: 5000 }), []);
  assert.equal(saves, before);
});

test("a failed send survives restart with the same ID and time, then clears on receipt", async () => {
  let book = new GuildBook();
  const call = (method, args) => book[method](args);
  await book.upsertJoin({email:"test@fixtures.localhost", now: Date.now()});
  const snapshots = [];
  const send = async (url, init) => {
    assert.equal(url, "https://eu.i.posthog.com/i/v0/e/");
    snapshots.push(JSON.parse(init.body));
    return new Response("", { status: snapshots.length === 1 ? 503 : 200 });
  };
  const env = { GUILD_FUNNEL_PROJECT: "true", POSTHOG_PROJECT_TOKEN: "phc_Test", POSTHOG_REGION: "eu" };
  assert.equal(analyticsConfig({ ...env, POSTHOG_REGION: "invalid" }), null);
  assert.equal(analyticsConfig({ ...env, GUILD_DEV_LINKS: "true" }), null);
  assert.equal(analyticsConfig({ ...env, POSTHOG_KEY: "explicit" }).token, "explicit");
  await flushGuildAnalytics({}, call, send);
  assert.equal(book.state.members[0].analytics.queue.length, 1);
  assert.equal(snapshots.length, 0);
  await Promise.all([flushGuildAnalytics(env, call, send), flushGuildAnalytics(env, call, send)]);
  assert.equal(snapshots.length, 1);
  book = new GuildBook(structuredClone(book.state));
  const stats = book.state.members[0].analytics;
  assert.equal(stats.queue[0].httpStatus, 503);
  assert.ok(stats.queue[0].next > Date.now());
  stats.queue[0].next = 0;
  assert.deepEqual(await flushGuildAnalytics(env, call, send), {sent:1});
  assert.ok(snapshots[0].uuid && snapshots[0].timestamp);
  assert.deepEqual(snapshots[0], snapshots[1]);
  assert.equal(stats.queue.length, 0);
  assert.equal(stats.accepted, 1);
});

test("analytics leases expire, stale receipts cannot clear retries, invalid events stop retrying", async () => {
  const book = new GuildBook();
  await book.upsertJoin({email:"retry@fixtures.localhost",now:1});
  const [first] = await book.leaseAnalytics({now:2});
  const [retry] = await book.leaseAnalytics({now:120003});
  assert.equal(first.id,retry.id);
  assert.equal(await book.finishAnalytics({now:120004, results:[{...first,status:200}]}),0);
  await book.finishAnalytics({now:120005,results:[{...retry,status:422}]});
  assert.equal(book.state.members[0].analytics.queue[0].failed,true);
  assert.deepEqual(await book.leaseAnalytics({now:99999999}),[]);
});

test("test, preview and privacy-blocked members do not emit Guild analytics", async () => {
  const book = new GuildBook();
  await book.upsertJoin({ email:"preview@fixtures.localhost", now:2, onboardingPreview:true });
  await book.upsertJoin({ email:"private@fixtures.localhost", now:2, measurement:{blocked:true} });
  await book.upsertJoin({ email:"test@fixtures.localhost", now:2, measurement:{testAddress:true} });
  assert.deepEqual(await book.leaseAnalytics({now:10}), []);
});

test("requests and verification remain distinct from Ads delivery across a PostHog failure and retries", async () => {
  const book = new GuildBook();
  const {guildAds, attributionReport} = await import("./attribution.mjs");
  const call = (method,args) => book[method](args);
  const env = { POSTHOG_KEY:"phc_Fixture" };
  const now = Date.now();
  const ad = [...guildAds.keys()][0];
  const utm = {source:"chatgpt", medium:"paid", campaign:"guild_d", content:ad};
  for (const name of ["one","two"]) {
    const { member } = await book.upsertJoin({ email:name+"@fixtures.localhost", utm, now,
      onboardingPreview:true, onboardingPaid:true, measurement:{allowed:true,landingV1:"B"} });
    if (name === "one") continue;
    await book.saveLink({memberId:member.id, tokenHash:"sample", expiresAt:now+1000, onboardingPaid:true, utm, now});
    const verified = await book.consumeLink({tokenHash:"sample",sessionHash:"session",sessionExpires:now+2000,
      agentTokenHash:"agent", agentToken:"sample",now:now+1});
    assert.equal(verified.ok,true);
  }
  const calls = [];
  const post = async (url,init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response("", {status: body.event === "signin_completed" && calls.length <= 3 ? 503 : 200});
  };
  assert.equal((await flushGuildAnalytics(env,call,post)).sent,2);
  const report = () => attributionReport(book.state,()=>[],now)[0];
  const pending = report();
  assert.deepEqual([pending.requested,pending.verified,pending.agents],[2,1,0]);
  assert.deepEqual([pending.analytics.accepted,pending.analytics.pending,pending.analytics.errors["HTTP 503"]],[2,1,1]);
  assert.equal(pending.reporting.queued,1);
  book.state.members[1].analytics.queue[0].next = 0;
  assert.equal((await flushGuildAnalytics(env,call,post)).sent,1);
  assert.equal(calls.length,4);
  assert.equal(new Set(calls.map(row => row.uuid)).size,3);
  assert.equal(calls[3].event,"signin_completed");
  assert.equal(report().analytics.pending,0);
  assert.equal(report().analytics.accepted,3);
  assert.equal(report().reporting.queued,1);
  assert.doesNotMatch(JSON.stringify(calls),/@fixtures|oppref|tokenHash/);
});

test("real workerd transport sends both queues and never follows a redirect", async t => {
  const { build } = await import("esbuild");
  const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
  const config = (await import("node:fs")).readFileSync(new URL("../wrangler.jsonc", import.meta.url),"utf8");
  const bundled = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { sendConversion } from "./worker/guild/conversions.mjs";
      import { captureGuildEvent } from "./worker/guild/analytics.mjs";
      export default { async fetch() {
        const ads = await sendConversion({id:"fixture"}, "mock", fetch, true);
        const analytics = await captureGuildEvent({POSTHOG_KEY:"phc_fixture"}, {memberId:"fixture",event:"signup_started"});
        return Response.json([ads, analytics.status, analytics.sent]);
      } };
    ` }, bundle:true, format:"esm", write:false, platform:"browser"
  });
  let redirect = false;
  const requests = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, cf:false, script:bundled.outputFiles[0].text,
    compatibilityDate:config.match(/"compatibility_date":\s*"([^"]+)"/)[1],
    compatibilityFlags:JSON.parse(config.match(/"compatibility_flags":\s*(\[[^\]]+\])/)[1]),
    outboundService: async request => {
      requests.push(new URL(request.url).hostname);
      return redirect ? Response.redirect("https://unexpected.invalid/",307) : new Response("ok",{status:202});
    }
  }));
  t.after(()=>mf.dispose());
  const run=async()=> (await mf.dispatchFetch("http://localhost/")).json();
  assert.deepEqual(await run(),[202,202,true]);
  redirect=true;
  assert.deepEqual(await run(),[307,307,false]);
  assert.deepEqual(requests,["bzr.openai.com","us.i.posthog.com","bzr.openai.com","us.i.posthog.com"]);
});
