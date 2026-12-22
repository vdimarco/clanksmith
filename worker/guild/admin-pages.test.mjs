import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { renderAdmin, renderClaimReview } from "./pages.mjs";

import { adEconomics, cohortDates } from "./ad-economics.mjs";
import { guildAds } from "./attribution.mjs";
import { economicsMetrics } from "../../site/guild-ad-economics.js";

const TOKEN = "review-secret";
const DAY = 24 * 60 * 60 * 1000;

const PAGES = [
  ["/guild/admin", "Overview"],
  ["/guild/admin/members", "Members"],
  ["/guild/admin/claims", "Claims"],
  ["/guild/admin/leads", "Leads"],
  ["/guild/admin/ledger", "Ledger"],
  ["/guild/admin/attribution", "Ads"],
  ["/guild/admin/outcomes", "Outcomes"],
  ["/guild/admin/settings", "Settings"],
];

const TOP_KEYS = [
  "adsReportingConfigured",
  "attribution",
  "claims",
  "closedJobs",
  "commissions",
  "ledger",
  "members",
  "outcomes",
  "overview",
  "settings",
];

const MEMBER_KEYS = [
  "agent",
  "capacity",
  "createdAt",
  "email",
  "handle",
  "id",
  "isTest",
  "payout",
  "payoutSource",
  "skills",
  "status",
  "updatedAt",
];

const PREVIOUS_MEMBER_KEYS = [
  "agent",
  "createdAt",
  "email",
  "handle",
  "id",
  "isTest",
  "payout",
  "payoutSource",
  "skills",
  "status",
  "updatedAt",
];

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
  const now = Date.now();
  const newer = new Date(now - 60 * 60 * 1000).toISOString();
  const older = new Date(now - 3 * DAY).toISOString();
  book.state.members.push({
    id: "new",
    email: "new.member@example.com",
    handle: "newbie",
    skills: "code",
    agent: "codex",
    payout: "",
    payoutSource: "",
    status: "pending",
    createdAt: newer,
    updatedAt: newer,
    utmSource: "chatgpt",
    utmMedium: "paid",
    utmCampaign: "guild_d",
    utmContent: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
    funnel: {
      requested: now - 60 * 60 * 1000,
      utm: {
        source: "chatgpt",
        medium: "paid",
        campaign: "guild_d",
        content: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
      },
      ad: "ad_12c9e2ee0c04819c81e7605b9bff68e1",
      paid: true,
      events: {},
    },
  }, {
    id: "old",
    email: "older.member@example.com",
    handle: "older",
    skills: "code",
    agent: "claude-code",
    payout: "older.near",
    payoutSource: "external",
    status: "active",
    createdAt: older,
    updatedAt: older,
    workerKey: "paired",
    funnel: {
      verified: now - 3 * DAY,
      agent_added: now - 2 * DAY,
      utm: { source: "newsletter", medium: "email", campaign: "spring", content: "" },
      events: {},
    },
  });
  book.state.claims.push({
    id: "c-open",
    status: "open",
    memberId: "old",
    handle: "older",
    title: "Open sample claim",
    jobId: "draft-sample",
    claimedAt: now - 60 * 60 * 1000,
    expiresAt: now + DAY,
  });
  const env = {
    GUILD: memoryKv(),
    GUILD_BOOK: book,
    X_REVIEW_TOKEN: TOKEN,
    ASSETS: { fetch: async () => new Response("ok", { status: 200, headers: { "content-type": "text/html" } }) },
  };
  return { book, env };
}

function approvalPages(claim) {
  const state = { claims: [claim] };
  return [renderAdmin({ state, page: "claims" }), renderClaimReview({ state, claim })];
}

function paymentFields(html) {
  const form = html.split('name="decision" value="accept">')[1].split("</form>")[0];
  return ["gross", "currency"].map(name => {
    const input = form.match(new RegExp('<input name="' + name + '"[^>]*>'))[0];
    return [input.match(/value="([^"]*)"/)[1], input.includes(" required"), input.includes(" readonly")];
  });
}

test("a program cap leaves both private draft approval forms unpriced", async () => {
  const book = new GuildBook();
  book.state.claims.push({
    id: "sample", status: "submitted", submittedAt: 1, handle: "tester",
    jobId: "draft-lead-sample", sourceJobId: "lead-sample", payLine: "Private draft for review",
    amount: null, currency: null,
  });
  const jobs = [{ id: "lead-sample", payLine: "up to $1,000", amount: "1000", currency: "USD" }];
  const { claims: [claim] } = await book.adminState({ now: Date.now(), jobs });
  assert.equal(claim.maxReward, 1000);
  assert.equal(claim.currency, "USD");
  const [list, detail] = approvalPages(Object.freeze(claim));
  for (const page of [list, detail]) {
    assert.deepEqual(paymentFields(page), [["", false, false], ["", false, false]]);
  }
  assert.doesNotMatch(list, /stated\s+USD/);
  assert.match(list, /Leave amount and currency blank/);
  assert.match(detail, /No amount is on this claim/);
  assert.equal(claim.currency, "USD");
  const [[gross], [currency]] = paymentFields(detail);
  const result = await book.review({ claimId: claim.id, decision: "accept", gross, currency, now: Date.now() });
  assert.equal(result.claim.status, "accepted");
  assert.equal(book.state.ledger.length, 0);
});

test("both approval forms preserve stated prices, standalone currencies and commissions", () => {
  const draft = {
    id: "sample", status: "submitted", jobId: "draft-lead-sample",
    payLine: "Private draft for review", amount: null, currency: "USD", maxReward: 1000,
  };
  for (const extra of [
    { amount: "250" }, { maxReward: undefined }, { jobId: "lead-sample" },
    { commissioned: true }, { commissioned: true, amount: "40", currency: "CAD" },
  ]) {
    const claim = { ...draft, ...extra };
    for (const page of approvalPages(claim)) {
      const locked = Boolean(claim.commissioned);
      assert.deepEqual(paymentFields(page), [[claim.amount ?? "", true, locked], [claim.currency, true, locked]]);
    }
  }
});

test("owner can authorize only the displayed rework attempt and see its handoff", () => {
  const render = extra => renderClaimReview({ state: {}, notice: "supervised", claim: {
    id: "claim-1", status: "open", workerId: "worker-1", attemptId: "attempt-2", submissionRevision: 3, ...extra,
  } });
  assert.doesNotMatch(render({}), /Allow this rework|Supervised rework|Approval saved/);
  assert.doesNotMatch(render({ canSuperviseRework: "true" }), /Allow this rework/);
  const eligible = render({ canSuperviseRework: true });
  assert.match(eligible, /id="actions"[\s\S]*Worker quality pause/);
  assert.match(eligible, /Nothing goes to the sponsor/);
  assert.doesNotMatch(eligible, /Approval saved/);
  const form = eligible.match(/<form method="post" action="\/guild\/admin\/rework">([\s\S]*?)<\/form>/)[1];
  assert.match(form, />Allow this rework once<\/button>/);
  assert.deepEqual(Object.fromEntries([...form.matchAll(/name="([^"]+)" value="([^"]+)"/g)].map(([, key, value]) => [key, value])), {
    action: "supervise", claim_id: "claim-1", worker_id: "worker-1", attempt_id: "attempt-2",
    submission_revision: "3", next: "/guild/admin/claim?id=claim-1",
  });
  const approved = { canSuperviseRework: true, supervisedReworkApproved: true };
  const queued = render(approved);
  assert.match(queued, /Supervised rework authorized/);
  assert.match(queued, /Approval saved/);
  assert.match(queued, /Queued for the worker/);
  assert.doesNotMatch(queued, /Allow this rework|name="attempt_id"/);
  const started = render({ ...approved, servedAt: 1234 });
  assert.match(started, /attempt is underway/);
  assert.doesNotMatch(started, /Allow this rework|Queued for the worker/);
});

test("GET /guild/admin JSON shape stays the same for format=json and Accept", async () => {
  const { env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  const byFormat = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env);
  const byAccept = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { ...headers, accept: "application/json" },
  }), env);
  assert.equal(byFormat.status, 200);
  assert.equal(byAccept.status, 200);
  assert.match(byFormat.headers.get("content-type"), /application\/json/);
  assert.match(byAccept.headers.get("content-type"), /application\/json/);
  const formatBody = await byFormat.json();
  const acceptBody = await byAccept.json();
  assert.deepEqual(Object.keys(formatBody).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(acceptBody).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(formatBody.settings).sort(), ["guildBps", "memberBps"]);
  assert.deepEqual(formatBody.outcomes, {
    paid: 0,
    rejected: 0,
    pending: 0,
    paidUsdTotal: 0,
    pendingAge: { known: 0, oldestMs: null, medianMs: null, newestMs: null },
    payerRates: [],
  });
  const member = formatBody.members.find((row) => row.id === "new");
  assert.deepEqual(Object.keys(member).sort(), MEMBER_KEYS);
  for (const key of PREVIOUS_MEMBER_KEYS) assert.equal(Object.hasOwn(member, key), true, key);
  assert.equal(member.email, "new.member@example.com");
  assert.equal(member.handle, "newbie");
  assert.equal(member.skills, "code");
  assert.equal(member.agent, "codex");
  assert.equal(member.payout, "");
  assert.equal(member.payoutSource, "");
  assert.equal(member.status, "pending");
  assert.equal(member.isTest, false);
  assert.equal(member.capacity.set, false);
  assert.equal(member.capacity.openSlots, 0);
  assert.equal(member.capacity.hoursPerWeek, 0);
  assert.equal(member.capacity.online, false);
  assert.equal(formatBody.overview.capacity.filter, "real");
  assert.equal(formatBody.members.length, 2);
  assert.equal(member.source, undefined);
  assert.equal(member.ad, undefined);
  assert.equal(member.agentConnected, undefined);
  assert.equal(formatBody.signups, undefined);
  assert.equal(JSON.stringify(member).includes("Autopilot"), false);
  assert.equal(JSON.stringify(member).includes("guild_d"), false);
  assert.equal(JSON.stringify(formatBody).includes(TOKEN), false);
  assert.deepEqual(shape(formatBody), shape(acceptBody));

  const html = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers }), env);
  assert.match(html.headers.get("content-type"), /text\/html/);
  const again = await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env);
  const after = await again.json();
  assert.deepEqual(Object.keys(after).sort(), TOP_KEYS);
  assert.deepEqual(Object.keys(after.members.find((row) => row.id === "new")).sort(), MEMBER_KEYS);
  assert.deepEqual(shape(after), shape(formatBody));
});

test("admin subpages keep the same refusal as /guild/admin", async () => {
  const closedEnv = { GUILD_BOOK: new GuildBook() };
  const open = world().env;
  for (const [path] of PAGES) {
    if (path === "/guild/admin") continue;
    for (const [env, init] of [
      [closedEnv, undefined],
      [open, { headers: { authorization: "Bearer wrong" } }],
      [open, undefined],
    ]) {
      const denied = await handleGuild(new Request("https://clanksmith.com" + path, init), env);
      const admin = await handleGuild(new Request("https://clanksmith.com/guild/admin", init), env);
      assert.equal(denied.status, admin.status, path);
      assert.equal(denied.headers.get("content-type"), admin.headers.get("content-type"), path);
      assert.equal(await denied.text(), await admin.text(), path);
    }
    const query = await handleGuild(new Request("https://clanksmith.com" + path + "?access_token=" + TOKEN), open);
    const adminQuery = await handleGuild(new Request("https://clanksmith.com/guild/admin?access_token=" + TOKEN), open);
    assert.equal(query.status, 401);
    assert.equal(query.status, adminQuery.status);
    assert.equal(await query.text(), await adminQuery.text());
  }
});

test("each admin subpage is a deep link with the same nav", async () => {
  const { env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  for (const [path, label] of PAGES) {
    const page = await handleGuild(new Request("https://clanksmith.com" + path, { headers }), env);
    assert.equal(page.status, 200, path);
    assert.match(page.headers.get("content-type"), /text\/html/);
    const html = await page.text();
    assert.match(html, /aria-label="Guild admin"/);
    assert.match(html, new RegExp(`aria-current="page">${label}`));
    assert.match(html, /href="\/guild\/admin\/members"/);
    assert.match(html, /min-height:44px/);
    assert.match(html, /@media \(max-width:760px\)/);
    assert.equal(html.includes(TOKEN), false);
    assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
    const asJson = await handleGuild(new Request("https://clanksmith.com" + path + "?format=json", {
      headers: { ...headers, accept: "application/json" },
    }), env);
    if (path === "/guild/admin") {
      assert.match(asJson.headers.get("content-type"), /application\/json/);
    } else {
      assert.match(asJson.headers.get("content-type"), /text\/html/, path);
    }
  }
  const unknown = await handleGuild(new Request("https://clanksmith.com/guild/admin/not-a-page", { headers }), env);
  assert.equal(unknown, null);
});

test("members lists newest signups first with a new badge and attribution", async () => {
  const { env } = world();
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const html = await page.text();
  const newbie = html.indexOf("new.member@example.com");
  const older = html.indexOf("older.member@example.com");
  assert.ok(newbie >= 0 && older > newbie);
  const fresh = html.slice(html.lastIndexOf("<article", newbie), older);
  assert.match(fresh, /flag">New</);
  assert.match(fresh, /Not verified/);
  assert.match(fresh, /Source chatgpt/);
  assert.match(fresh, /Campaign guild_d/);
  assert.match(fresh, /Ad Autopilot/);
  assert.match(fresh, /Agent connected: no/);
  assert.match(fresh, /newbie/);
  const aged = html.slice(older, html.indexOf('id="working-members"'));
  assert.doesNotMatch(aged, /flag">New</);
  assert.match(aged, /Verified/);
  assert.match(aged, /Source newsletter/);
  assert.match(aged, /Campaign spring/);
  assert.match(aged, /Agent connected: yes/);
  const home = await handleGuild(new Request("https://clanksmith.com/guild/admin", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  const overview = await home.text();
  assert.match(overview, /<b>2<\/b>Real signups/);
  assert.match(overview, /2 total/);
  assert.match(overview, /<b>1<\/b>New in 24 hours/);
  assert.match(overview, /<b>2<\/b>New in 7 days/);
  assert.match(overview, /<b>1<\/b>Open claims/);
  assert.match(overview, /href="\/guild\/admin\/members"/);
  assert.match(overview, /Open new signups/);
});

test("members hides test and removed signups until show=all", async () => {
  const { book, env } = world();
  const stamp = new Date().toISOString();
  book.state.members.push(
    { id: "agentmail", email: "bot@agentmail.to", handle: "bot", skills: "", agent: "other", payout: "", payoutSource: "", status: "active", createdAt: stamp, updatedAt: stamp, utmSource: "direct", workLimit: "continuous" },
    { id: "resend", email: "box@resend.dev", handle: "box", skills: "", agent: "other", payout: "", payoutSource: "", status: "pending", createdAt: stamp, updatedAt: stamp },
    { id: "owner", email: "v@ug.hn", handle: "vee", skills: "", agent: "other", payout: "", payoutSource: "", status: "active", createdAt: stamp, updatedAt: stamp, workLimit: 1 },
    { id: "plus", email: "v+guild@ug.hn", handle: "veeplus", skills: "", agent: "other", payout: "", payoutSource: "", status: "active", createdAt: stamp, updatedAt: stamp },
    { id: "staff", email: "ops@clanksmith.com", handle: "ops", skills: "", agent: "other", payout: "", payoutSource: "", status: "active", createdAt: stamp, updatedAt: stamp },
    { id: "utm", email: "trial@example.com", handle: "trial", skills: "", agent: "other", payout: "", payoutSource: "", status: "pending", createdAt: stamp, updatedAt: stamp, utmSource: "signup-test" },
    { id: "gone", email: "left@example.com", handle: "left", skills: "", agent: "other", payout: "", payoutSource: "", status: "removed", createdAt: stamp, updatedAt: stamp, utmSource: "newsletter" },
    { id: "real2", email: "outside@example.org", handle: "out", skills: "", agent: "other", payout: "", payoutSource: "", status: "active", createdAt: stamp, updatedAt: stamp, workLimit: "continuous" },
  );
  const headers = { authorization: "Bearer " + TOKEN };
  const hiddenEmails = [
    "bot@agentmail.to",
    "box@resend.dev",
    "v@ug.hn",
    "v+guild@ug.hn",
    "ops@clanksmith.com",
    "trial@example.com",
    "left@example.com",
  ];
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/members", { headers }), env);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /3 real signups \(7 hidden\)/);
  assert.match(html, /href="\/guild\/admin\/members\?show=all"[^>]*>Show test and removed/);
  assert.match(html, /new\.member@example\.com/);
  assert.match(html, /older\.member@example\.com/);
  assert.match(html, /outside@example\.org/);
  for (const email of hiddenEmails) assert.equal(html.includes(email), false, email);
  assert.doesNotMatch(html, /flag">Test/);
  assert.doesNotMatch(html, /flag">Removed/);
  const working = html.slice(html.indexOf('id="working-members"'));
  assert.match(working, /older/);
  assert.match(working, /out/);
  assert.equal(working.includes("bot"), false);
  assert.equal(working.includes("vee"), false);

  const all = await handleGuild(new Request("https://clanksmith.com/guild/admin/members?show=all", { headers }), env);
  const shown = await all.text();
  assert.match(shown, /3 real signups \(7 hidden\)/);
  assert.match(shown, /href="\/guild\/admin\/members">Show real signups only/);
  assert.doesNotMatch(shown, /href="\/guild\/admin\/members\?show=all"/);
  for (const email of hiddenEmails) assert.ok(shown.includes(email), email);
  const testCard = shown.slice(shown.indexOf("bot@agentmail.to") - 80, shown.indexOf("bot@agentmail.to") + 400);
  assert.match(testCard, /flag">Test/);
  const removedCard = shown.slice(shown.indexOf("left@example.com") - 80, shown.indexOf("left@example.com") + 500);
  assert.match(removedCard, /flag">Removed/);
  const realCard = shown.slice(shown.indexOf("outside@example.org") - 80, shown.indexOf("outside@example.org") + 400);
  assert.doesNotMatch(realCard, /flag">Test/);
  const workingAll = shown.slice(shown.indexOf('id="working-members"'));
  assert.match(workingAll, /bot/);
  assert.match(workingAll, /flag">Test/);
  assert.match(shown, /min-height:44px/);
  assert.match(shown, /@media \(max-width:760px\)/);

  const home = await handleGuild(new Request("https://clanksmith.com/guild/admin", { headers }), env);
  const overview = await home.text();
  assert.match(overview, /<b>3<\/b>Real signups/);
  assert.match(overview, /10 total/);

  const body = await (await handleGuild(new Request("https://clanksmith.com/guild/admin?format=json", { headers }), env)).json();
  assert.deepEqual(Object.keys(body).sort(), TOP_KEYS);
  assert.equal(body.members.length, 10);
  assert.equal(body.members.find((row) => row.id === "agentmail").isTest, true);
  assert.equal(body.members.find((row) => row.id === "utm").isTest, true);
  assert.equal(body.members.find((row) => row.id === "gone").isTest, false);
  assert.equal(body.members.find((row) => row.id === "gone").status, "removed");
  assert.equal(body.members.find((row) => row.id === "real2").isTest, false);
  const stored = book.state.members.find((row) => row.id === "agentmail");
  assert.equal(stored.email, "bot@agentmail.to");
  assert.equal(Object.hasOwn(stored, "isTest"), false);
  assert.equal(book.state.members.find((row) => row.id === "gone").status, "removed");
});

test("settings GET is the cut form and POST still saves the split", async () => {
  const { book, env } = world();
  const headers = { authorization: "Bearer " + TOKEN };
  const page = await handleGuild(new Request("https://clanksmith.com/guild/admin/settings", { headers }), env);
  const html = await page.text();
  assert.match(html, /name="member_percent"/);
  assert.match(html, /action="\/guild\/admin\/settings"/);
  const saved = await handleGuild(new Request("https://clanksmith.com/guild/admin/settings", {
    method: "POST",
    headers: { ...headers, accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ member_percent: 70 }),
  }), env);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).memberBps, 7000);
  assert.equal(book.state.settings.memberBps, 7000);
});

function shape(value) {
  if (Array.isArray(value)) return value.length ? ["array", shape(value[0])] : ["array"];
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, shape(value[key])]));
  }
  return typeof value;
}

test("owner economics follows first paid requests on Toronto dates and excludes test, organic and late activity", async () => {
  const now = Date.parse("2026-12-16T17:00:00Z");
  const range = cohortDates(new URLSearchParams(), now);
  assert.deepEqual(range, { start: "2026-12-15", end: "2026-12-15", last: "2026-12-15" });
  for (const q of ["from=2026-12-16", "from=2026-02-30", "through=2026-12-20", "from=bad"]) {
    assert.equal(cohortDates(new URLSearchParams(q), now).invalid, true);
  }
  assert.equal(cohortDates(new URLSearchParams(), Date.parse("2026-03-09T04:03:00Z")).last, "2026-03-08");
  const [a,b] = [...guildAds.keys()];
  const at = Date.parse("2026-12-15T05:00:00Z");
  const member = (id, attrs) => ({ id, email: id + "@guild.localhost", funnel: {
    paid: true, ad: a, requested: at, verified: at+1000, agent_added: at+2000, ...attrs,
  } });
  const members = [member("yes"), member("also", {ad:b, requested:at+DAY-1, verified:at+DAY, agent_added:at+31*DAY}),
    member("older",{requested:at-1}), member("other",{requested:at+DAY}), member("organic",{paid:false}),
    member("unknown",{ad:"other"}), member("test",{test:true}), {...member("internal"), email:"v+qa@ug.hn"}];
  const data = adEconomics({members, ledger:[], settings:{memberBps:8000}}, [], range, at+45*DAY);
  assert.deepEqual(data.rows.map(x=>[x.requested,x.verified,x.connected,x.developing]),[[1,1,1,0],[1,1,0,0],[0,0,0,0],[0,0,0,0]]);
  assert.doesNotMatch(JSON.stringify(data), /guild\.localhost|ad_12c9|v\+qa/);
});

test("paired, connector and Doctor members count once only when a worker asks for work", async () => {
  const now = Date.parse("2026-12-15T17:00Z");
  const [ad] = guildAds.keys();
  const book = new GuildBook(undefined, { clock: () => now+2 });
  const join = async id => {
    const { member } = await book.upsertJoin({ email: id+"@guild.localhost", now, onboardingPaid: true,
      utm: { source: "chatgpt", medium: "paid", campaign: "guild_d", content: ad } });
    await book.saveLink({ memberId: member.id, tokenHash: id, expiresAt: now+60000, onboardingPaid: true, now });
    await book.consumeLink({ tokenHash: id, sessionHash: id+"-session", sessionExpires: now+60000,
      agentTokenHash: id+"-agent", agentToken: id+"-token", now: now+1 });
    return book.member(member.id);
  };
  const local = await join("local"), connector = await join("connector"), doctor = await join("doctor");
  const range = cohortDates(new URLSearchParams(), now+DAY);
  const read = () => adEconomics(book.state, [], range, now+40*DAY).rows[0];
  await book.setWorkLimit({ memberId: local.id, connection: "gwc_"+"a".repeat(64), previewPair: true, limit: 0, now: now+2 });
  await book.findMemberByTokenHash({ tokenHash: "connector-agent", mcpRequest: true });
  const setup = { memberId: doctor.id, workerKey: "b".repeat(64), setupId: crypto.randomUUID(), agent: "codex" };
  assert.equal((await book.approveDoctorPractice({ ...setup, now: now+2 })).ok, true);
  const events = structuredClone(book.state.members.map(m => m.funnel.events));
  assert.equal(read().connected, 3);
  assert.equal(read().requesting, 0);
  assert.equal(economicsMetrics(read(), 30, 0).requesting, null);
  const poll = { memberId: connector.id, requireWorkerId: true, jobs: [], now: now+3 };
  await book.nextWork(poll);
  assert.equal(read().requesting, 0);
  const workerId = crypto.randomUUID();
  await book.nextWork({ ...poll, workerId });
  await book.nextWork({ ...poll, workerId, now: now+31*DAY });
  assert.equal(connector.funnel.firstWorkRequest, now+3);
  assert.equal(read().requesting, 1);
  assert.equal(economicsMetrics(read(), 30, 0).requesting, 30);
  await book.nextWork({ ...poll, memberId: local.id, pairedWorker: true, workerId });
  assert.equal(read().requesting, 2);
  assert.equal((await book.startDoctorPractice({ ...setup, workerId, now: now+4 })).state, "assigned");
  const row = read();
  assert.equal(row.requesting, 3);
  assert.equal(row.unknownRequests, 0);
  const restored = new GuildBook(structuredClone(book.state));
  const report = await restored.adminState({ now: now+40*DAY, jobs: [], cohort: range });
  assert.equal(report.economics.rows[0].requesting, 3);
  assert.equal(economicsMetrics(row, 30, 0).requesting, 10);
  assert.equal(economicsMetrics(row, undefined, 0).requesting, null);
  assert.equal(economicsMetrics(row, 30, 0).ratio, -1);
  assert.equal(row.receipts + row.forecast + row.paid + row.owed, 0);
  assert.deepEqual(book.state.members.map(m => m.funnel.events), events);
  assert.doesNotMatch(JSON.stringify(row), /guild\.localhost|firstWorkRequest|workerId/);
});

test("work requests respect verification, paid cohort coverage and the 30-day boundary", () => {
  const at = Date.parse("2026-12-15T17:00Z");
  const [ad] = guildAds.keys();
  const range = cohortDates(new URLSearchParams(), at+DAY);
  const sample = (id, extra) => ({ id, funnel: { paid:true, ad, requested:at, verified:at+2, firstWorkRequest:at+5, ...extra } });
  const members = [sample("valid"), sample("early",{firstWorkRequest:at+1}), sample("late",{firstWorkRequest:at+30*DAY}),
    sample("organic",{paid:false}), sample("internal",{test:true}), sample("pending",{verified:undefined})];
  const read = () => adEconomics({members,ledger:[],settings:{memberBps:8000}},[],range,at+40*DAY).rows[0];
  assert.equal(read().requesting, 1);
  assert.equal(read().unknownRequests, 0);
  members.push(sample("legacy",{firstWorkRequest:undefined}));
  assert.equal(read().unknownRequests, 1);
  assert.equal(economicsMetrics(read(), 25, 0).requesting, null);
});

test("paid receipts replace estimates, obligations survive rejection, overlapping offers count once", () => {
  const at = Date.parse("2026-12-15T05:17Z");
  const range = cohortDates(new URLSearchParams(), at+DAY);
  const [ad] = guildAds.keys();
  const members = ["a","b"].map(id => ({ id, funnel:{paid:true,ad,requested:at,verified:at+2,agent_added:at+5} }));
  const claim = (id, extra={}) => ({ id, memberId:"a", jobId:id, claimedAt:at+100, status:"submitted", ev:73, ...extra });
  const claims = [claim("settled",{outcome:"paid",paidCurrency:"USD",paidAmount:73,status:"accepted",paidAt:new Date(at+39*DAY).toISOString()}),
    claim("duplicate",{sourceJobId:"settled"}), claim("candidate"), claim("retry",{sourceJobId:"candidate",ev:36.5}),
    claim("lost",{outcome:"rejected"}), claim("late",{claimedAt:at+30*DAY}), claim("practice",{jobId:"guild-onboarding-practice"}),
    claim("fake",{currency:"TESTFAKE"}), claim("owed",{status:"accepted",ev:36.5}),claim("unknown",{evBasis:"unpriced",ev:0})];
  const ledger = [{ claimId:"settled",memberAmount:"60",currency:"CAD",status:"paid" },
    {claimId:"lost",memberAmount:"4",currency:"CAD",status:"paid"},{claimId:"owed",memberAmount:"20",currency:"CAD",status:"owed"}];
  const get = () => adEconomics({ members, ledger, settings:{memberBps:8000}},claims,range,at+40*DAY).rows[0];
  const row = get();
  assert.deepEqual([row.receipts,row.paid,row.owed,row.unpriced,row.incomplete],[100,64,20,1,0]);
  assert.equal(Math.round(row.forecast),70);
  assert.deepEqual(economicsMetrics(row,20,6),{signup:10,agent:10,requesting:null,ceiling:40,cash:10,profit:60,gap:0,ratio:3,receiptsRatio:-0.5,linkedRatio:-0.5});
  assert.equal(economicsMetrics(row,100,6).gap,20);
  assert.equal(economicsMetrics(row,0,6).ratio,null);
  assert.equal(economicsMetrics(row,20,null).profit,null);
  assert.equal(economicsMetrics(row,NaN,6).signup,null);
  claims.push(claim("unsupported",{outcome:"paid",paidCurrency:"ETH",paidAmount:1}));
  assert.equal(economicsMetrics(get(),20,6).profit,null);
  assert.equal(economicsMetrics(get(),20,6).agent,10);
});

test("collection scenarios keep costs and liabilities and exclude internal draft URLs", () => {
  const at = Date.parse("2026-12-15T16:00Z");
  const [ad] = guildAds.keys();
  const dates = cohortDates(new URLSearchParams(), at + DAY);
  const members = [{ id: "member", funnel: { paid: true, ad, requested: at, verified: at + 1, agent_added: at + 2 } }];
  const ledger = [{ claimId: "draft", currency: "CAD", memberAmount: "15", status: "owed" }];
  const claim = id => ({ id, memberId: "member", claimedAt: at + 3, status: "accepted", ev: 73 });
  const claims = [
    { ...claim("draft"), deliverableUrl: "https://example.org/draft" },
    { ...claim("linked"), deliverableUrl: "https://example.org/upstream", upstreamLinkedAt: at + 4 },
    { ...claim("waiting"), outcome: "pending", outcomeUrl: "https://example.org/record" },
    { ...claim("lost"), outcome: "rejected", outcomeUrl: "https://example.org/lost" },
    { ...claim("withdrawn"), undeliverableReason: "closed" },
  ];
  const read = () => adEconomics({members, ledger, settings: {memberBps: 8000}}, claims, dates, at + DAY).rows[0];
  const row = read();
  assert.equal(row.forecast, 140);
  assert.equal(row.linkedForecast, 40);
  const metrics = economicsMetrics(row, 50, 5);
  assert.deepEqual([metrics.ratio, metrics.linkedRatio, metrics.receiptsRatio], [1.4, -0.6, -1.4]);
  for (const [spend, costs] of [[0, 5], [null, 5], [50, null]]) {
    const m = economicsMetrics(row, spend, costs);
    assert.deepEqual([m.ratio, m.linkedRatio, m.receiptsRatio], [null, null, null]);
  }
  Object.assign(claims[0], { outcome: "paid", paidCurrency: "CAD", paidAmount: 100 });
  assert.equal(read().linkedForecast, 40);
  assert.equal(read().forecast, 40);
  assert.equal(economicsMetrics(read(), 50, 5).receiptsRatio, 0.6);
  ledger[0].status = "paid";
  assert.equal(economicsMetrics(read(), 50, 5).receiptsRatio, 0.6);
  ledger.length = 0;
  assert.equal(economicsMetrics(read(), 50, 5).linkedRatio, null);
  assert.equal(economicsMetrics(read(), 50, 5).receiptsRatio, null);
});

test("shared forecasts stay with one ad and test records cannot displace real work", () => {
  const at = Date.parse("2026-12-15T16:00Z");
  const [first, second, third, fourth] = guildAds.keys();
  const member = (id, ad, test = false) => ({ id, funnel: { paid: true, ad, requested: at, test } });
  const members = [member("one", first), member("two", second), member("qa", second, true), member("three", third), member("four", fourth)];
  const claim = (memberId, ev) => ({ id: memberId, memberId, sourceJobId: "shared", claimedAt: at + 1, status: "accepted", ev });
  const claims = [claim("one", 73), { ...claim("two", 36.5), outcomeUrl: "https://example.org/record" }, claim("qa", 730), claim("three", 18.25), claim("four", 14.6)];
  const dates = cohortDates(new URLSearchParams(), at + DAY);
  const read = () => adEconomics({ members, ledger: [], settings: {memberBps: 8000}}, claims, dates, at + DAY)
    .rows.map(row => [row.forecast, row.linkedForecast]);
  assert.deepEqual(read(), [[20, 0], [0, 0], [0, 0], [0, 0]]);
  claims[2].outcome = "paid";
  assert.deepEqual(read(), [[20, 0], [0, 0], [0, 0], [0, 0]]);
  claims[0].outcome = "rejected";
  assert.deepEqual(read(), [[0, 0], [10, 10], [0, 0], [0, 0]]);
  claims[1].outcome = "rejected";
  assert.deepEqual(read(), [[0, 0], [0, 0], [5, 0], [0, 0]]);
  claims[3].outcome = "rejected";
  assert.deepEqual(read(), [[0, 0], [0, 0], [0, 0], [4, 0]]);
  claims.push({ ...claim("organic", 0), outcome: "paid" });
  assert.deepEqual(read(), [[0, 0], [0, 0], [0, 0], [0, 0]]);
});

test("ads without attributed claims bypass catalog, overview and writes even with unrelated work", async () => {
  const { book, env } = world();
  const now = Date.now();
  const cohort = cohortDates(new URLSearchParams(), now);
  const baseline = await new GuildBook(structuredClone(book.state)).adminState({ now, cohort, jobs: [] });
  const before = structuredClone(book.state);
  let writes = 0, catalogReads = 0;
  book.persist = () => { writes++; };
  book.buildEligibility = () => { throw new Error("unexpected overview"); };
  env.jobsInbox = { listBoardJobs: async () => { catalogReads++; return []; } };
  const report = await book.adminState({ now, cohort, attributionOnly: true });
  assert.deepEqual(report, { attribution: baseline.attribution, economics: baseline.economics });
  const response = await handleGuild(new Request("https://clanksmith.com/guild/admin/attribution", {
    headers: { authorization: "Bearer " + TOKEN },
  }), env);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Guild acquisition/);
  assert.deepEqual(book.state, before);
  assert.equal(writes, 0);
  assert.equal(catalogReads, 0);
});

test("ads with attributed work use the same pricing, ledger and competing claims as the full report", async () => {
  const { book } = world();
  const now = Date.now();
  const cohort = cohortDates(new URLSearchParams(), now);
  const at = now - DAY;
  const f = book.member("new").funnel;
  Object.assign(f, { requested: at, verified: at + 1, agent_added: at + 2 });
  const claim = { memberId: "new", claimedAt: at + 3, status: "accepted", amount: "100", currency: "USD" };
  book.state.claims.push({ ...claim, id: "paid", jobId: "job-paid", outcome: "paid", paidAmount: 100, paidCurrency: "USD" },
    { ...claim, id: "unpaid", jobId: "job-open" },
    { ...claim, id: "other", memberId: "old", jobId: "job-open" });
  book.state.ledger.push({ id: "row", memberId: "new", claimId: "paid", status: "owed",
    currency: "USD", memberAmount: "80", guildAmount: "20" });
  const jobs = [{ id: "job-open", amount: "100", currency: "USD", payLine: "100 USD" }];
  const baseline = await new GuildBook(structuredClone(book.state)).adminState({ now, cohort, jobs });
  assert.ok(baseline.economics.rows[0].receipts > 0);
  assert.ok(baseline.economics.rows[0].owed > 0);
  book.buildEligibility = () => { throw new Error("unexpected overview"); };
  assert.deepEqual(await book.adminState({ now, cohort, attributionOnly: true }), { needsCatalog: true });
  const report = await book.adminState({ now, cohort, jobs, attributionOnly: true });
  assert.deepEqual(report, { attribution: baseline.attribution, economics: baseline.economics });
  assert.doesNotMatch(JSON.stringify(report), /@example|workerKey|memberId|claimId/);
});

test("economics panel is restricted to the authenticated ads page and rejects invalid date ranges", async () => {
  const { env } = world();
  const url = "https://clanksmith.com/guild/admin/attribution";
  const headers = { authorization: "Bearer " + TOKEN };
  const read = async (path, options) => (await handleGuild(new Request(path, options), env)).text();
  assert.doesNotMatch(await read(url), /ad-economics|data-report/);
  const page = await read(url, {headers});
  assert.equal(page.match(/class="ad-profit"/g).length, 4);
  for (const title of guildAds.values()) assert.ok(page.includes(title));
  assert.match(page, /Expected profit per \$1 spent/);
  assert.equal(page.match(/data-metric="requesting"/g).length, 4);
  assert.match(page, /data-metric="linkedRatio"/);
  assert.match(page, /data-metric="receiptsRatio"/);
  assert.match(page, /hidden data-collection-risk/);
  assert.match(page, /guild-ad-economics\.js/);
  assert.doesNotMatch(page, /new.member@example.com|older@example.com/);
  assert.match(await read(url+"?from=bad", {headers}), /Choose a valid range/);
  assert.doesNotMatch(await read(url+"?from=bad", {headers}), /data-report=/);
});

test("reports recover only paid first requests with matching original Guild tags, once per ad", async () => {
  const at = Date.parse("2026-12-15T10:00:00Z");
  const book = new GuildBook();
  const [auto, spare, review, capped] = [...guildAds.keys()];
  const older = (id, content, change = {}, custom = {}) => ({
    id, status: "active", email: id + "@example.org", funnel: {
      requested: at, verified: at + 42, paid: true, ad: "", events: {},
      utm: { source: "chatgpt", medium: "paid", campaign: "guild_d", content, ...custom }, ...change,
    },
  });
  book.state.members.push(
    older("review", review), older("alias", "capped_shift"), older("id", capped),
    older("locked", capped, {ad: auto}), older("unknown", "unknown"),
    older("organic", "capped_shift", {paid: false}),
    older("other", "capped_shift", {}, {campaign: "other"}),
    older("test", spare, {test:true}), older("unrelated", capped, {ad:"other"}),
    { ...older("staff", spare), handle: "Clanksmith_QA" },
    { ...older("preview", auto), previewOnly: true },
    { ...older("staff2", review), email: "testing@clanksmith.com" }
  );
  book.state.claims.push({ id:"sale", memberId:"alias", claimedAt:at+44, status:"accepted", outcome:"paid",
    paidAmount: 73, paidCurrency:"USD" });
  book.state.ledger.push({ claimId:"sale", memberId:"alias", status:"paid", currency:"USD", memberAmount:"58.4", guildAmount:"14.6" });
  const original = structuredClone(book.state.members.map(m => m.funnel));
  const now = at + DAY;
  const result = await book.adminState({ jobs: [], now, cohort:cohortDates(new URLSearchParams(), now) });
  assert.deepEqual(result.economics.rows.map(r => r.requested), [1,0,1,2]);
  assert.deepEqual(result.economics.rows.map(r => Math.round(r.receipts - r.paid)), [0,0,0,20]);
  const count = name => result.attribution.find(g => g.source === name)?.requested;
  assert.equal(count("Autopilot"), 1);
  assert.equal(count("Spare Capacity"), undefined);
  assert.equal(count("From task to review"), 1);
  assert.equal(count("Put spare agent time to work"), 2);
  assert.equal(count("Paid · unknown ad"), 3);
  assert.equal(count("Other / organic"), 1);
  assert.deepEqual(book.state.members.map(m => m.funnel), original);
});

test("cumulative paid signup alerts use the same QA exclusions as the owner report", async () => {
  const desk = new GuildBook();
  const [, ad] = guildAds.keys();
  for (const handle of ["outside", "clanksmith_qa"]) {
    desk.state.members.push({
      id:handle, handle, status:"active", email:handle+"@example.org",
      funnel:{paid:true, paidForm:true, ad, requested:100, verified:110, events:{}},
      signupAlerts:{verified:{at:110}},
    });
  }
  const [real, qa] = await desk.claimDueSignupAlerts({now:120});
  assert.equal(real.test, false);
  assert.deepEqual(real.counts, {requested:1, verified:1, agents:0});
  assert.equal(qa.test, true);
  assert.equal(qa.counts, undefined);
  assert.deepEqual(await desk.claimDueSignupAlerts({now:121}), []);
});

test("owner sees a retry receipt without exposing member data, dispatching or modifying the queue", async () => {
  const { book, env } = world();
  const now = Date.now();
  const member = book.member("new");
  member.status = "active";
  const event = { state: "queued", at: now - 1000, next: now - 1000, attempts: 0, id: "private-event" };
  Object.assign(member.funnel, {
    verified: event.at, allowed: true, oppref: "private-reference", events: { verified: event },
  });
  const [lease] = await book.leaseConversions({ now, enabled: true });
  assert.equal(lease.id, event.id);
  await book.finishConversion({ ...lease, status: 429, now });
  const copy = structuredClone(member);
  copy.id = "second";
  copy.email = "second@example.com";
  copy.funnel.events.verified.id = "another-event";
  book.state.members.push(copy, { ...structuredClone(copy), id: "test", previewOnly: true });
  const cohort = cohortDates(new URLSearchParams(), now);
  const before = structuredClone(book.state);
  const url = "https://clanksmith.com/guild/admin/attribution";
  const headers = { authorization: "Bearer " + TOKEN };
  env.OPENAI_ADS_CAPI_KEY = "private-ads-key";
  env.GUILD_FETCH = () => assert.fail("reading the report must not send events");
  const owner = await (await handleGuild(new Request(url, {headers}), env)).text();
  assert.match(owner, /2 × Verified signup · HTTP 429 · retry within an hour/);
  assert.doesNotMatch(owner, /private-|another-event|@example.com/);
  const anon = await (await handleGuild(new Request(url), env)).text();
  assert.doesNotMatch(anon, /HTTP 429|Conversion delivery/);
  const report = await book.adminState({ now, cohort, attributionOnly: true });
  assert.doesNotMatch(JSON.stringify(report), /private-|@example.com|another-event/);
  assert.deepEqual(book.state, before);
  const full = await book.adminState({ now, jobs: [] });
  assert.doesNotMatch(JSON.stringify(full.attribution), /delivery|HTTP 429/);
  const later = now + 2 * 3600000;
  const withCatalog = await book.adminState({ now: later, cohort, jobs: [], attributionOnly: true });
  assert.match(JSON.stringify(withCatalog.attribution), /HTTP 429 · over an hour past due/);
  const [retry] = await book.leaseConversions({ now: later, enabled: true });
  assert.deepEqual([retry.id, retry.at], [lease.id, lease.at]);
  await book.finishConversion({ ...retry, status: 204, now: later });
  const [after] = (await book.adminState({ now: later, cohort, attributionOnly: true })).attribution;
  assert.deepEqual(after.reporting, { accepted: 1, sending: 1 });
  assert.deepEqual(after.delivery, { "Verified signup · HTTP 429 · delivery in progress": 1 });
});

test("delivery labels distinguish eligibility, recorded failures, expiry and suppression", async () => {
  const { book } = world();
  const now = Date.now();
  const member = book.member("new");
  const cohort = cohortDates(new URLSearchParams(), now);
  const read = async () => (await book.adminState({ now, cohort, attributionOnly: true })).attribution[0].delivery;
  const row = { state: "queued", at: now, next: now, attempts: 0 };
  Object.assign(member.funnel, { allowed: true, events: { lead: row } });
  assert.deepEqual(await read(), {"Signup request · no attempt yet · waiting for account activation": 1});
  member.funnel.matching = true;
  assert.deepEqual(await read(), {"Signup request · no attempt yet · due for dispatch": 1});
  Object.assign(row, { httpStatus: 0, attempts: 4, next: now + 2 * 3600000 });
  assert.deepEqual(await read(), {"Signup request · no HTTP response · retry in 1–6 hours": 1});
  Object.assign(row, { state: "invalid", httpStatus: 422 });
  assert.deepEqual(await read(), {"Signup request · HTTP 422 · rejected, retries stopped": 1});
  Object.assign(row, { state: "queued", at: now - 8 * DAY, httpStatus: 503 });
  member.funnel.events = { agent_added: row };
  assert.deepEqual(await read(), {"Agent added · HTTP 503 · retry window closed": 1});
  row.state = "suppressed";
  assert.equal(await read(), undefined);
});

test("landing arms partition first-touch outcomes and a shared forecast is counted only once", async () => {
  const {adEconomics} = await import("./ad-economics.mjs");
  const {guildAds} = await import("./attribution.mjs");
  const now = Date.parse("2026-12-20T14:00Z");
  const [ad] = guildAds.keys();
  const members = ["A","B"].map(id=>({id, funnel:{landingV1:id, paid:true, ad,
    requested:now-100, verified:now-90, agent_added:now-80, firstWorkRequest:now-70}}));
  const settings = {memberBps:8000, landingV1:{A:8,B:12}};
  const claims = members.map(({id},n)=>({id,memberId:id,jobId:"shared",status:"open",ev:n+1,claimedAt:now-50}));
  const ledger = [{claimId:"receipt",memberAmount:"80",currency:"CAD",status:"owed"}];
  claims.push({id:"receipt",memberId:"A",jobId:"different",status:"accepted",outcome:"paid",paidAmount:"100",paidCurrency:"CAD",claimedAt:now-20});
  const {landing:[a,b],rows} = adEconomics({members,ledger,settings},claims,{start:"2026-12-20",end:"2026-12-20"},now);
  assert.deepEqual([a.visitors,a.requested,a.verified,a.connected,a.requesting,a.receipts,a.owed],[8,1,1,1,1,100,80]);
  assert.deepEqual([b.visitors,b.verified,b.connected,b.receipts],[12,1,1,0]);
  assert.equal(a.forecast,0);
  assert.ok(b.forecast>0);
  assert.equal(rows[0].forecast,b.forecast);
});

test("closed jobs cannot earn forecast credit for undelivered work in an ad or landing arm", () => {
  const now = Date.parse("2026-12-21T10:00Z");
  const at = now - DAY;
  const [first, second] = guildAds.keys();
  const members = [first, second].map((ad, i) => ({
    id: i ? "B" : "A", funnel: { requested: at, paid: true, ad, landingV1: i ? "B" : "A" },
  }));
  const claim = (id, extra = {}) => ({
    id, memberId: "A", claimedAt: at + 1, status: "accepted", jobId: id, ev: 73, ...extra,
  });
  const claims = [
    claim("submitted", { status: "submitted", jobId: "draft-dead" }),
    claim("undelivered", { sourceJobId: "withdrawn", deliverableUrl: "https://example.org/private" }),
    claim("delivered", { memberId: "B", sourceJobId: "dead", upstreamLinkedAt: at + 2,
      deliverableUrl: "https://example.org/upstream", ev: 36.5 }),
    claim("confirmed", { outcomeUrl: "https://example.org/record", outcome: "pending" }),
    claim("internal"),
    claim("paid", { outcome: "paid", paidCurrency: "CAD", paidAmount: 50 }),
    claim("other", { jobId: "draft-paid", status: "open" }),
  ];
  const state = {
    members, settings: { memberBps: 8000, landingV1: { A: 3, B: 2 } },
    closedJobs: { dead: { reason: "github_closed" }, "draft-withdrawn": { reason: "bounty_label" },
      confirmed: { reason: "github_closed" }, internal: { reason: "approved" } },
    ledger: [{ claimId: "undelivered", currency: "CAD", memberAmount: 10, status: "owed" },
      { claimId: "paid", currency: "CAD", memberAmount: 40, status: "paid" }],
  };
  const before = structuredClone({ state, claims });
  const read = () => adEconomics(state, claims, cohortDates(new URLSearchParams(), now), now);
  const economics = read();
  const [a, b] = economics.rows;
  assert.deepEqual([a.forecast, b.forecast], [40, 10]);
  assert.deepEqual([a.linkedForecast, b.linkedForecast], [20, 10]);
  assert.deepEqual([a.receipts, a.paid, a.owed], [50, 40, 10]);
  assert.deepEqual(economics.landing.map(r => [r.forecast, r.closedUnlinked]), [[40, 2], [10, 0]]);
  assert.equal(economicsMetrics(a, 50, 0).ratio, -0.2);
  const page = renderAdmin({ state: { economics }, page: "attribution" });
  assert.equal(page.match(/2 claims excluded because the job closed/g)?.length, 2);
  assert.deepEqual({ state, claims }, before);
  delete state.closedJobs["draft-withdrawn"];
  assert.equal(read().rows[0].forecast, 140);
});

test("the owner report reads closures outside the 40 most recent rows and reprices on reopening", async () => {
  const { book } = world();
  const now = Date.now();
  const at = now - DAY;
  book.member("new").funnel.requested = at;
  book.state.claims.push({ id: "work", memberId: "new", claimedAt: at + 1, jobId: "draft-older",
    status: "accepted", amount: "100", currency: "USD", grade: { score: 90 } });
  const opts = { now, jobs: [], cohort: cohortDates(new URLSearchParams(), now) };
  const read = async () => (await book.adminState({ ...opts, attributionOnly: true })).economics.rows[0];
  const live = await read();
  assert.ok(live.forecast > 0);
  book.state.closedJobs.older = { at: at + 2, reason: "github_closed" };
  for (let i = 0; i < 41; i++) book.state.closedJobs["newer-" + i] = { at: now - i, reason: "approved" };
  const hidden = await read();
  assert.equal(hidden.forecast, 0);
  assert.equal(hidden.closedUnlinked, 1);
  assert.deepEqual((await book.adminState(opts)).economics.rows[0], hidden);
  delete book.state.closedJobs.older;
  assert.deepEqual(await read(), live);
});

test("owner delivery section shows the stated reward and a safe upstream link", () => {
  const acceptedAt = Date.parse("2026-12-20T00:00:00Z");
  const page = renderAdmin({
    page: "outcomes",
    state: {
      overview: {
        delivery: {
          ownerQueue: [{
            id: "1e579bf5",
            title: "Ubiquity DevPool fix",
            acceptedAt,
            payer: "Ubiquity",
            ev: 0,
            grade: 80,
            maxReward: 37.5,
            currency: "USD",
            targetUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/12",
          }],
        },
      },
    },
  });
  assert.match(page, /EV \$0/);
  assert.match(page, /stated \$37\.5 USD/);
  assert.match(page, /grade 80/);
  assert.match(page, /<a href="https:\/\/github.com\/ubiquity\/ubiquity-dollar\/issues\/12" target="_blank" rel="noopener noreferrer">upstream<\/a>/);
});

test("owner delivery section omits unsafe upstream URLs and escapes the href", () => {
  const acceptedAt = Date.parse("2026-12-20T00:00:00Z");
  const unsafe = renderAdmin({
    page: "outcomes",
    state: {
      overview: {
        delivery: {
          ownerQueue: [{
            id: "unsafe",
            title: "Unsafe listing",
            acceptedAt,
            payer: "Unsafe",
            ev: 0,
            grade: 80,
            maxReward: 10,
            currency: "USD",
            targetUrl: "http://example.com/issue",
          }, {
            id: "relative",
            title: "Relative listing",
            acceptedAt,
            payer: "Relative",
            ev: 0,
            grade: 80,
            maxReward: 12,
            currency: "USD",
            targetUrl: "/jobs/lead-relative-program",
          }],
        },
      },
    },
  });
  assert.doesNotMatch(unsafe, />upstream</);
  assert.doesNotMatch(unsafe, /href="http:\/\/example.com\/issue"/);
  assert.doesNotMatch(unsafe, /href="\/jobs\/lead-relative-program"/);
  const escaped = renderAdmin({
    page: "outcomes",
    state: {
      overview: {
        delivery: {
          ownerQueue: [{
            id: "quoted",
            title: "Quoted listing",
            acceptedAt,
            payer: "Quoted",
            ev: 1,
            grade: 80,
            maxReward: 20,
            currency: "USD",
            targetUrl: 'https://example.com/issue?q="onclick="alert(1)',
          }],
        },
      },
    },
  });
  assert.match(escaped, /stated \$20 USD/);
  assert.doesNotMatch(escaped, /href="https:\/\/example.com\/issue\?q="onclick=/);
  assert.match(escaped, /<a href="https:\/\/example.com\/issue\?q=%22onclick=%22alert\(1\)" target="_blank" rel="noopener noreferrer">upstream<\/a>/);
});

test("owner delivery section lists linked submissions awaiting a payer outcome", () => {
  const acceptedAt = Date.parse("2026-12-20T00:00:00Z");
  const page = renderAdmin({
    page: "outcomes",
    state: {
      overview: {
        delivery: {
          ownerQueue: [],
          awaitingOutcome: [{
            id: "awaiting-1",
            title: "Linked Expensify finding",
            acceptedAt,
            payer: "Expensify",
            ev: 120,
            grade: 80,
            maxReward: 250,
            currency: "USD",
            externalUrl: "https://github.com/Expensify/App/issues/1#issuecomment-9",
          }, {
            id: "awaiting-ungraded",
            title: "Ungraded linked finding",
            acceptedAt,
            payer: "Ubiquity",
            ev: 0,
            grade: null,
            maxReward: 37.5,
            currency: "USD",
            externalUrl: "http://example.com/not-https",
          }],
        },
      },
    },
  });
  assert.match(page, /id="owner-delivery"/);
  assert.match(page, /<h3>Awaiting payer outcome<\/h3>/);
  assert.match(page, /<a href="\/guild\/admin\/claim\?id=awaiting-1">Linked Expensify finding<\/a>/);
  assert.match(page, /accepted 2026-12-20 00:00 UTC/);
  assert.match(page, /Expensify/);
  assert.match(page, /EV \$120/);
  assert.match(page, /stated \$250 USD/);
  assert.match(page, /grade 80/);
  assert.match(page, /<a href="https:\/\/github.com\/Expensify\/App\/issues\/1#issuecomment-9" target="_blank" rel="noopener noreferrer">submission<\/a>/);
  assert.match(page, /<a href="\/guild\/admin\/claim\?id=awaiting-ungraded">Ungraded linked finding<\/a>/);
  assert.match(page, /stated \$37\.5 USD/);
  assert.match(page, /ungraded/);
  assert.doesNotMatch(page, /href="http:\/\/example.com\/not-https"/);
  assert.doesNotMatch(page, /These accepted claims do not have an external submission link yet/);
});

function deadReviewWorld() {
  const payable = (id, title, extra = {}) => ({
    id,
    status: "submitted",
    title,
    handle: "ada",
    jobId: "draft-" + id,
    sourceJobId: id + "-job",
    amount: "100",
    currency: "USD",
    ev: extra.ev ?? 50,
    workResult: "Confirmed a bug in withdraw().",
    grade: { score: 80, source: "model", rationale: "Confirmed a reentrancy bug in withdraw().", flags: ["reentrancy"] },
    ...extra,
  });
  const claims = [
    payable("live-high", "Live high EV draft", { ev: 80 }),
    payable("closed-up", "Closed upstream draft", { ev: 70, sourceJobId: "dead-job", jobId: "draft-dead-job" }),
    payable("no-find", "No finding draft", {
      ev: 0,
      grade: { score: 80, source: "model", rationale: "Audit complete. No bugs found.", flags: ["no bugs found"] },
    }),
    payable("no-work", "No deliverable draft", {
      ev: 0,
      grade: { score: 10, source: "model", rationale: "The worker did not deliver.", flags: ["submission failed", "no external work"] },
    }),
    payable("live-low", "Live low EV draft", { ev: 40 }),
    payable("approved-keep", "Approved closed job draft", { ev: 30, sourceJobId: "kept-job", jobId: "draft-kept-job" }),
  ];
  return {
    claims,
    closedJobs: [
      { id: "dead-job", reason: "github_closed", at: 2 },
      { id: "kept-job", reason: "approved", at: 1 },
    ],
    members: [],
    overview: {
      reviewQueue: { count: 3, totalEv: 150, top: [], closedUpstream: 1, noPayableFinding: 1, noDeliverable: 1 },
    },
  };
}

test("the claims review queue hides dead submitted claims and keeps them reachable", () => {
  const state = deadReviewWorld();
  const before = structuredClone(state);
  const html = renderAdmin({ state, page: "claims" });
  const queue = html.split('<section id="queue">')[1];
  assert.match(queue, /Live high EV draft/);
  assert.match(queue, /Live low EV draft/);
  assert.match(queue, /Approved closed job draft/);
  assert.doesNotMatch(queue, /Closed upstream draft|No finding draft|No deliverable draft/);
  assert.match(queue, /3 submitted claims are hidden from this queue: 1 closed upstream, 1 no payable finding, 1 no deliverable/);
  assert.match(queue, /They remain in the claims table and at their claim URLs/);
  const submitted = renderAdmin({ state, page: "claims", view: "submitted" });
  for (const title of ["Closed upstream draft", "No finding draft", "No deliverable draft", "Live high EV draft"]) {
    assert.match(submitted, new RegExp(title));
  }
  assert.deepEqual(state, before);
  const noneHidden = renderAdmin({
    state: { claims: [state.claims[0]], closedJobs: [], members: [] },
    page: "claims",
  }).split('<section id="queue">')[1];
  assert.doesNotMatch(noneHidden, /hidden from this queue/);
});

test("claim review navigation skips dead submitted claims and still opens a hidden claim", () => {
  const state = deadReviewWorld();
  const before = structuredClone(state);
  const byId = (id) => state.claims.find((claim) => claim.id === id);
  const high = renderClaimReview({ state, claim: byId("live-high") });
  assert.match(high, /1 of 3 in the review queue/);
  assert.doesNotMatch(high, />Previous</);
  assert.match(high, /href="\/guild\/admin\/claim\?id=live-low">Next</);
  assert.match(high, /name="next" value="\/guild\/admin\/claim\?id=live-low"/);
  const low = renderClaimReview({ state, claim: byId("live-low") });
  assert.match(low, /2 of 3 in the review queue/);
  assert.match(low, /href="\/guild\/admin\/claim\?id=live-high">Previous</);
  assert.match(low, /href="\/guild\/admin\/claim\?id=approved-keep">Next</);
  const kept = renderClaimReview({ state, claim: byId("approved-keep") });
  assert.match(kept, /3 of 3 in the review queue/);
  assert.match(kept, /href="\/guild\/admin\/claim\?id=live-low">Previous</);
  assert.doesNotMatch(kept, />Next</);
  assert.match(kept, /name="next" value="\/guild\/admin\/claims"/);
  for (const id of ["closed-up", "no-find", "no-work"]) {
    const page = renderClaimReview({ state, claim: byId(id) });
    assert.match(page, new RegExp(byId(id).title));
    assert.match(page, /Not in the review queue/);
    assert.match(page, /href="\/guild\/admin\/claim\?id=live-high">Next</);
    assert.match(page, /name="decision" value="accept"/);
    assert.doesNotMatch(page, />Previous</);
  }
  assert.deepEqual(state, before);
});

test("the admin review queue shows title, payer, stated reward, and grade", () => {
  const page = renderAdmin({
    page: "claims",
    state: {
      overview: {
        reviewQueue: {
          count: 2,
          totalEv: 0,
          top: [
            {
              id: "af377368-paid",
              title: "Paid program_max bounty draft",
              payer: "Immunefi",
              ev: 0,
              maxReward: 10000,
              currency: "USD",
              grade: 92,
            },
            {
              id: "bare-uuid-claim",
              ev: 0,
              grade: null,
            },
          ],
        },
      },
    },
  });
  assert.match(page, /<a href="\/guild\/admin\/claim\?id=af377368-paid">Paid program_max bounty draft<\/a>/);
  assert.match(page, /Immunefi/);
  assert.match(page, /stated \$10000 USD/);
  assert.match(page, /grade 92/);
  assert.match(page, /<a href="\/guild\/admin\/claim\?id=bare-uuid-claim">bare-uuid-claim<\/a>/);
  assert.match(page, /ungraded/);
  assert.doesNotMatch(page, /<a href="\/guild\/admin\/claim\?id=af377368-paid">af377368-paid<\/a>/);
});

test("the leads page lists blocked paid leads by stated reward and omits the list when empty", () => {
  const empty = renderAdmin({
    page: "leads",
    state: { overview: { counts: { leads: 0 }, briefGaps: [] } },
  });
  assert.doesNotMatch(empty, /id="brief-gaps"/);
  assert.doesNotMatch(empty, /Blocked paid leads \(missing work brief\)/);

  const page = renderAdmin({
    page: "leads",
    state: {
      overview: {
        counts: { leads: 3 },
        briefGaps: [
          {
            id: "lead-immunefi",
            title: "Immunefi max reward",
            payer: "Immunefi",
            amount: "1000000",
            currency: "USD",
            reason: "unresolved",
            missing: "only an X post is stored; no repository or program page",
            url: "https://x.com/immunefi/status/2",
          },
          {
            id: "lead-tie-b",
            title: "",
            payer: "Sherlock",
            amount: "500000",
            currency: "USDC",
            reason: "unresolved",
            missing: "only an X post is stored; no repository or program page",
            url: "https://twitter.com/sherlock/status/3",
          },
          {
            id: "lead-unpriced",
            title: "Unpriced live site",
            payer: "Live Co",
            amount: null,
            currency: null,
            reason: "no_work_brief",
            missing: "stored link is a live website; no public repository is stored",
            url: "http://insecure.example/listing",
          },
          {
            id: "x2127809834158604789-7",
            title: "huntr Lockdown",
            payer: "huntr Lockdown",
            amount: "15000",
            currency: "USD",
            reason: "no_work_brief",
            missing: "stored link is a live website; no public repository is stored",
            url: "https://huntr.com/bounties/1",
          },
        ],
      },
    },
  });
  assert.match(page, /id="brief-gaps"/);
  assert.match(page, /Blocked paid leads \(missing work brief\)/);
  const section = page.split('id="brief-gaps"')[1].split("</section>")[0];
  const immunefiAt = section.indexOf("Immunefi max reward");
  const sherlockAt = section.indexOf("lead-tie-b");
  const unpricedAt = section.indexOf("Unpriced live site");
  assert.ok(immunefiAt >= 0 && sherlockAt > immunefiAt && unpricedAt > sherlockAt);
  assert.match(section, /Immunefi/);
  assert.match(section, /stated \$1000000 USD/);
  assert.match(section, /unresolved/);
  assert.match(section, /only an X post is stored/);
  assert.match(section, /<a href="https:\/\/x.com\/immunefi\/status\/2" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.match(section, /stated \$500000 USDC/);
  assert.match(section, /<a href="https:\/\/twitter.com\/sherlock\/status\/3" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.match(section, /no_work_brief/);
  assert.match(section, /live website/);
  assert.doesNotMatch(section, /href="http:\/\/insecure.example\/listing"/);
  assert.match(section, /<form method="post" action="\/guild\/admin\/lead-url">/);
  assert.match(section, /<input type="hidden" name="id" value="lead-immunefi">/);
  assert.match(section, /<input type="hidden" name="id" value="lead-tie-b">/);
  assert.match(section, /<input type="hidden" name="id" value="lead-unpriced">/);
  assert.match(section, /name="url" type="url" required placeholder="https:\/\/github.com\/org\/repo or program URL"/);
  assert.match(section, />Save URL</);
  assert.equal((section.match(/action="\/guild\/admin\/lead-url"/g) || []).length, 3);
  assert.doesNotMatch(section, /name="id" value="x2127809834158604789-7"/);

  const updated = renderAdmin({
    page: "leads",
    notice: "lead-updated",
    state: { overview: { counts: { leads: 1 }, briefGaps: [] } },
  });
  assert.match(updated, /Lead URL saved/);
  const invalid = renderAdmin({
    page: "leads",
    notice: "lead-invalid",
    state: { overview: { counts: { leads: 1 }, briefGaps: [] } },
  });
  assert.match(invalid, /That URL cannot resolve this lead/);
  const missing = renderAdmin({
    page: "leads",
    notice: "lead-missing",
    state: { overview: { counts: { leads: 1 }, briefGaps: [] } },
  });
  assert.match(missing, /That lead was not found/);
});

test("the leads page lets admins attach a GitHub repo URL to live-blocked stored leads", () => {
  const empty = renderAdmin({
    page: "leads",
    state: { overview: { counts: { leads: 0, live: 0 }, liveTargets: [] } },
  });
  assert.doesNotMatch(empty, />Live targets</);

  const page = renderAdmin({
    page: "leads",
    state: {
      overview: {
        counts: { leads: 2, live: 2 },
        liveTargets: [
          {
            id: "lead-1inch",
            title: "1inch Web bug bounty",
            testMode: "live",
            payer: "1inch",
            amount: "100000",
            currency: "USD",
          },
          {
            id: "gh-live-board",
            title: "Board live target",
            testMode: "live",
          },
        ],
      },
    },
  });
  assert.match(page, /id="live-targets"/);
  const section = page.split('id="live-targets"')[1].split("</section>")[0];
  assert.match(section, /1inch Web bug bounty/);
  assert.match(section, /1inch/);
  assert.match(section, /stated \$100000 USD/);
  assert.match(section, /Board live target/);
  assert.match(section, /<form method="post" action="\/guild\/admin\/lead-url">/);
  assert.match(section, /<input type="hidden" name="id" value="lead-1inch">/);
  assert.match(section, /name="url" type="url" required placeholder="https:\/\/github.com\/org\/repo or program URL"/);
  assert.match(section, />Save URL</);
  assert.equal((section.match(/action="\/guild\/admin\/lead-url"/g) || []).length, 1);
  assert.doesNotMatch(section, /name="id" value="gh-live-board"/);
});

test("the leads page renders live-target source links for safe HTTPS URLs", () => {
  const page = renderAdmin({
    page: "leads",
    state: {
      overview: {
        counts: { leads: 3, live: 3 },
        liveTargets: [
          {
            id: "lead-high",
            title: "High live bounty",
            testMode: "live",
            payer: "Immunefi",
            amount: "200000",
            currency: "USD",
            url: "https://immunefi.com/bug-bounty/high/information",
          },
          {
            id: "lead-http",
            title: "Insecure live bounty",
            testMode: "live",
            payer: "Live Co",
            amount: "1000",
            currency: "USD",
            url: "http://insecure.example/listing",
          },
          {
            id: "lead-js",
            title: "Script live bounty",
            testMode: "live",
            url: "javascript:alert(1)",
          },
        ],
      },
    },
  });
  assert.match(page, /id="live-targets"/);
  const section = page.split('id="live-targets"')[1].split("</section>")[0];
  assert.match(section, /High live bounty/);
  assert.match(section, /<a href="https:\/\/immunefi.com\/bug-bounty\/high\/information" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.match(section, /Insecure live bounty/);
  assert.doesNotMatch(section, /href="http:\/\/insecure.example\/listing"/);
  assert.match(section, /Script live bounty/);
  assert.doesNotMatch(section, /href="javascript:alert\(1\)"/);
  assert.equal((section.match(/>source<\/a>/g) || []).length, 1);
});

test("the leads page lists failure-held paid jobs by stated reward with reasons, hold expiry, and source links", () => {
  const empty = renderAdmin({
    page: "leads",
    state: { overview: { counts: { leads: 0 }, failureHolds: [] } },
  });
  assert.doesNotMatch(empty, /id="failure-holds"/);
  assert.doesNotMatch(empty, /Failure-held jobs/);

  const holdUntil = Date.parse("2026-12-23T07:00:00Z");
  const page = renderAdmin({
    page: "leads",
    state: {
      overview: {
        counts: { leads: 3 },
        failureHolds: [
          {
            jobId: "gh-hold-high",
            title: "High Immunefi hold",
            payer: "Immunefi",
            amount: "100000",
            currency: "USD",
            url: "https://immunefi.com/bug-bounty/high/information",
            count: 2,
            workers: 2,
            holdUntil,
            reasons: [
              { reason: "quality:no_evidence", count: 1 },
              { reason: "model:unspecified", count: 1 },
            ],
          },
          {
            jobId: "gh-hold-tie-many",
            title: "",
            payer: "Sherlock",
            amount: "50000",
            currency: "USD",
            url: "https://audits.sherlock.xyz/contests/many",
            count: 3,
            workers: 2,
            holdUntil: holdUntil + 1000,
            reasons: [
              { reason: "quality:no_evidence", count: 2 },
              { reason: "quality:tool_unavailable", count: 1 },
            ],
          },
          {
            jobId: "gh-hold-http",
            title: "Insecure hold",
            payer: "Live Co",
            amount: "1000",
            currency: "USD",
            url: "http://insecure.example/listing",
            count: 2,
            workers: 2,
            holdUntil,
            reasons: [{ reason: "quality:no_evidence", count: 2 }],
          },
          {
            jobId: "gh-hold-js",
            title: "Script hold",
            url: "javascript:alert(1)",
            count: 2,
            workers: 1,
            holdUntil,
            reasons: [{ reason: "model:unspecified", count: 2 }],
          },
        ],
      },
    },
  });
  assert.match(page, /id="failure-holds"/);
  assert.match(page, /Failure-held jobs/);
  const section = page.split('id="failure-holds"')[1].split("</section>")[0];
  const highAt = section.indexOf("High Immunefi hold");
  const tieAt = section.indexOf("gh-hold-tie-many");
  const httpAt = section.indexOf("Insecure hold");
  assert.ok(highAt >= 0 && tieAt > highAt && httpAt > tieAt);
  assert.match(section, /Immunefi/);
  assert.match(section, /stated \$100000 USD/);
  assert.match(section, /2 failures/);
  assert.match(section, /2 workers/);
  assert.match(section, /quality:no_evidence 1/);
  assert.match(section, /model:unspecified 1/);
  assert.match(section, /quality:no_evidence 2/);
  assert.match(section, /quality:tool_unavailable 1/);
  assert.match(section, /until /);
  assert.match(section, /2026-12-23/);
  assert.match(section, /<a href="https:\/\/immunefi.com\/bug-bounty\/high\/information" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.match(section, /<a href="https:\/\/audits.sherlock.xyz\/contests\/many" target="_blank" rel="noopener noreferrer">source<\/a>/);
  assert.doesNotMatch(section, /href="http:\/\/insecure.example\/listing"/);
  assert.doesNotMatch(section, /href="javascript:alert\(1\)"/);
  assert.equal((section.match(/>source<\/a>/g) || []).length, 2);
});

test("the leads page lets admins attach URLs to stored failure-held leads and clear any failure hold", () => {
  const holdUntil = Date.parse("2026-12-23T07:00:00Z");
  const page = renderAdmin({
    page: "leads",
    state: {
      overview: {
        counts: { leads: 3 },
        failureHolds: [
          {
            jobId: "lead-sky",
            title: "Sky bug bounty",
            payer: "Sky",
            amount: "10000000",
            currency: "USD",
            url: "https://x.com/sky/status/1",
            count: 2,
            workers: 2,
            holdUntil,
            reasons: [{ reason: "quality:no_evidence", count: 2 }],
          },
          {
            jobId: "gh-hold-board",
            title: "Board paid hold",
            payer: "Immunefi",
            amount: "3500",
            currency: "USD",
            url: "https://immunefi.com/bug-bounty/board/information",
            count: 3,
            workers: 1,
            holdUntil,
            reasons: [{ reason: "grade:no_deliverable", count: 3 }],
          },
        ],
      },
    },
  });
  assert.match(page, /id="failure-holds"/);
  const section = page.split('id="failure-holds"')[1].split("</section>")[0];
  assert.match(section, /Sky bug bounty/);
  assert.match(section, /Board paid hold/);
  assert.match(section, /<form method="post" action="\/guild\/admin\/lead-url">/);
  assert.match(section, /<input type="hidden" name="id" value="lead-sky">/);
  assert.match(section, /name="url" type="url" required placeholder="https:\/\/github.com\/org\/repo or program URL"/);
  assert.match(section, />Save URL</);
  assert.equal((section.match(/action="\/guild\/admin\/lead-url"/g) || []).length, 1);
  assert.doesNotMatch(section, /name="id" value="gh-hold-board"/);
  assert.match(section, /<form method="post" action="\/guild\/admin\/clear-failure-hold">/);
  assert.match(section, /<input type="hidden" name="jobId" value="lead-sky">/);
  assert.match(section, /<input type="hidden" name="jobId" value="gh-hold-board">/);
  assert.match(section, />Clear hold</);
  assert.equal((section.match(/action="\/guild\/admin\/clear-failure-hold"/g) || []).length, 2);

  const cleared = renderAdmin({
    page: "leads",
    notice: "hold-cleared",
    state: { overview: { counts: { leads: 1 }, failureHolds: [] } },
  });
  assert.match(cleared, /Failure hold cleared/);
  const missing = renderAdmin({
    page: "leads",
    notice: "hold-missing",
    state: { overview: { counts: { leads: 1 }, failureHolds: [] } },
  });
  assert.match(missing, /That failure hold was not found/);
});

test("admin claims and overview pages offer a clear-pause button for paid-draft pauses", () => {
  const until = Date.parse("2026-12-22T14:00:00Z");
  const state = {
    overview: {
      counts: {},
      paidDraftPauses: [{
        workerId: "worker-pause-ui",
        until,
        failures: 3,
        reasons: [{ reason: "quality:no_evidence", count: 3 }],
        skipped: 0,
      }],
    },
  };
  const claims = renderAdmin({ state, page: "claims", now: until - 1000 });
  assert.match(claims, /Paid drafts paused:/);
  assert.match(claims, /worker-pause-ui/);
  assert.match(claims, /<form method="post" action="\/guild\/admin\/clear-paid-draft-pause">/);
  assert.match(claims, /<input type="hidden" name="workerId" value="worker-pause-ui">/);
  assert.match(claims, />Clear pause</);

  const overview = renderAdmin({ state, page: "overview", now: until - 1000 });
  assert.match(overview, /<form method="post" action="\/guild\/admin\/clear-paid-draft-pause">/);
  assert.match(overview, />Clear pause</);

  const cleared = renderAdmin({
    page: "claims",
    notice: "pause-cleared",
    state: { overview: { counts: {}, paidDraftPauses: [] } },
  });
  assert.match(cleared, /Paid-draft pause cleared/);
  const missing = renderAdmin({
    page: "claims",
    notice: "pause-missing",
    state: { overview: { counts: {}, paidDraftPauses: [] } },
  });
  assert.match(missing, /That paid-draft pause was not found/);
});
