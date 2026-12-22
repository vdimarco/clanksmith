import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { githubDecision, issueTarget, planDeadJobs, sweepDeadJobs } from "./deadjobs.mjs";
import { leadOffer, readLeadJobs, writeLeadJobs } from "./leads.mjs";
import { orderJobsByExpectedValue } from "./ev.mjs";

function response(status, body, remaining = "40") {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => name.toLowerCase() === "x-ratelimit-remaining" ? remaining : null },
    json: async () => body,
  };
}

async function member(book, email) {
  const joined = await book.upsertJoin({ email, handle: email.split("@")[0], now: 1_000 });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "link-" + email, expiresAt: 50_000, now: 1_000 });
  await book.consumeLink({
    tokenHash: "link-" + email,
    sessionHash: "session-" + email,
    sessionExpires: 100_000,
    agentTokenHash: "agent-" + email,
    agentToken: "gld_test",
    now: 2_000,
  });
  return joined.member.id;
}

test("github decisions close a shut issue or a removed bounty label", () => {
  assert.equal(githubDecision({ state: "closed", labels: [{ name: "Help Wanted" }] }).reason, "github_closed");
  assert.equal(githubDecision({ state: "open", labels: [{ name: "External" }] }).reason, "bounty_label");
  assert.equal(githubDecision({ state: "open", labels: ["Help Wanted"] }).close, false);
  assert.equal(issueTarget({ id: "gh-expensify-91935" }).number, "91935");
  assert.equal(issueTarget({ id: "gh-expensify-91935" }).isLead, false);
  assert.equal(issueTarget({ id: "x2121989097954697556", sourceUrl: "https://github.com/aktionariat/contracts" }), null);
});

test("issueTarget matches GitHub-issue lead jobs and ignores non-issue URLs", () => {
  const fromSource = issueTarget({
    id: "lead-3ea2919b943443ce",
    sourceUrl: "https://github.com/Expensify/App/issues/91935",
  });
  assert.deepEqual(fromSource, {
    id: "lead-3ea2919b943443ce",
    owner: "Expensify",
    repo: "App",
    number: "91935",
    isLead: true,
  });
  const fromProgram = issueTarget({
    id: "lead-065f3ce8af049cba",
    programUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/42",
  });
  assert.equal(fromProgram.owner, "ubiquity");
  assert.equal(fromProgram.repo, "ubiquity-dollar");
  assert.equal(fromProgram.number, "42");
  assert.equal(fromProgram.isLead, true);
  const fromIssue = issueTarget({
    id: "draft-lead-58e2d0177aa91417",
    issueUrl: "https://github.com/Javelin-Finance/javelin/issues/7",
  });
  assert.equal(fromIssue.id, "lead-58e2d0177aa91417");
  assert.equal(fromIssue.number, "7");
  assert.equal(fromIssue.isLead, true);
  assert.equal(issueTarget({ id: "lead-repo-only", sourceUrl: "https://github.com/aktionariat/contracts" }), null);
  assert.equal(issueTarget({ id: "lead-offsite", programUrl: "https://immunefi.com/bug-bounty/sky/information" }), null);
  const ghIssue = issueTarget({
    id: "gh-example-12",
    sourceUrl: "https://github.com/Example/Board/issues/12",
  });
  assert.equal(ghIssue.isLead, false);
  assert.equal(ghIssue.number, "12");
});

test("githubDecision closes shut lead issues and keeps open leads without bounty labels", () => {
  const lead = { id: "lead-3ea2919b943443ce", isLead: true };
  const gh = { id: "gh-expensify-91935", isLead: false };
  assert.equal(githubDecision({ state: "closed", labels: [{ name: "💎 Bounty" }] }, lead).reason, "github_closed");
  assert.equal(githubDecision({ message: "Not Found" }, lead).reason, "github_closed");
  assert.equal(githubDecision(null, lead).reason, "github_closed");
  assert.equal(githubDecision({ state: "open", labels: [{ name: "💎 Bounty" }] }, lead).close, false);
  assert.equal(githubDecision({ state: "open", labels: [] }, lead).close, false);
  assert.equal(githubDecision({ state: "open", labels: [{ name: "External" }] }, gh).reason, "bounty_label");
  assert.equal(githubDecision({ state: "open", labels: [{ name: "External" }] }).reason, "bounty_label");
});

test("planDeadJobs closes a watched lead claim from the matching jobs GitHub URL", async () => {
  const lead = {
    id: "lead-c3ba394e1d3ee7ca",
    title: "Closed upstream lead",
    programUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/99",
    sourceUrl: "https://x.com/example/status/1",
  };
  const calls = [];
  const closed = await planDeadJobs({
    jobs: [lead],
    watch: [{ id: "lead-c3ba394e1d3ee7ca", sourceUrl: "/jobs/lead-c3ba394e1d3ee7ca" }],
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      calls.push(url);
      return response(200, { state: "closed", labels: [{ name: "💎 Bounty" }] });
    },
    now: 10_000_000,
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /ubiquity\/ubiquity-dollar\/issues\/99$/);
  assert.ok(closed.some((row) => row.id === "lead-c3ba394e1d3ee7ca" && row.reason === "github_closed"));
});

test("the sweep closes a dead issue or a passed deadline, releases the claim, and tells my_status", async () => {
  const book = new GuildBook();
  const holder = await member(book, "holder@example.com");
  const now = 10_000_000;
  const issue = { id: "gh-expensify-91935", title: "Sort order", url: "/jobs/gh-expensify-91935", payLine: "250", amount: "250", currency: "USD" };
  const openIssue = { id: "gh-expensify-70080", title: "Scroll", url: "/jobs/gh-expensify-70080", payLine: "250", amount: "250", currency: "USD" };
  const claimed = await book.claim({ memberId: holder, job: issue, now });
  await book.claim({ memberId: holder, job: openIssue, now: now + 1 });
  const queued = await book.commission({
    briefId: "ui-91935",
    agreement: "https://example.com/agreement",
    amount: "50",
    currency: "USD",
    expiresAt: now - 1000,
    now: now - 5000,
    memberId: holder,
  });
  await book.claim({
    memberId: holder,
    job: { id: queued.id, title: "Agreed fee", url: "/guild", payLine: "50 USD", amount: "50", currency: "USD" },
    now: now + 2,
  });
  const calls = [];
  const kv = new Map();
  const store = {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, value); },
  };
  const fetchImpl = async (url, init) => {
    calls.push({ url, authorization: init.headers.Authorization || "" });
    if (url.endsWith("/91935")) return response(200, { state: "closed", labels: [{ name: "Help Wanted" }] });
    if (url.endsWith("/70080")) return response(200, { state: "open", labels: [{ name: "Help Wanted" }, { name: "External" }] });
    return response(404, { message: "Not Found" });
  };
  const watch = await book.watchJobs();
  const closed = await planDeadJobs({
    jobs: [issue, openIssue],
    watch,
    kv: store,
    fetchImpl,
    env: { GITHUB_TOKEN: "github-test-token" },
    now,
  });
  assert.equal(calls.length <= 6, true);
  assert.equal(calls[0].authorization, "Bearer github-test-token");
  assert.ok(closed.some((row) => row.id === "gh-expensify-91935" && row.reason === "github_closed"));
  assert.equal(closed.some((row) => row.id === "gh-expensify-70080"), false);
  assert.ok(closed.some((row) => row.reason === "deadline"));
  const again = await planDeadJobs({ jobs: [issue, openIssue], watch, kv: store, fetchImpl, env: { GITHUB_TOKEN: "github-test-token" }, now: now + 1000 });
  assert.equal(calls.length, 2);
  assert.ok(again.some((row) => row.id === "gh-expensify-91935"));
  const result = await book.closeDeadJobs({ closed, now });
  assert.equal(result.ok, true);
  assert.equal(book.state.claims.find((row) => row.id === claimed.claim.id).status, "released");
  const status = await book.agentView({ memberId: holder, jobs: [], now: now + 1 });
  assert.match(status.released.map((row) => row.message).join(" "), /GitHub issue is closed/);
  assert.match(status.released.map((row) => row.message).join(" "), /deadline passed/);
  assert.equal(status.released.join(" ").includes("\u2014") || status.directive.includes("\u2013"), false);
  const retry = await book.claim({ memberId: holder, job: issue, now: now + 2 });
  assert.equal(retry.ok, false);
  const limited = [];
  await planDeadJobs({
    jobs: Array.from({ length: 10 }, (_, n) => ({ id: "gh-expensify-" + (80000 + n) })),
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      limited.push(url);
      return response(200, { state: "open", labels: [{ name: "Help Wanted" }] }, "3");
    },
    now,
  });
  assert.match(limited[0], /\/repos\/Expensify\/App\/issues\/8000\d$/);
  assert.ok(limited.slice(1).every((url) => url.includes("/search/issues")));
  assert.equal(limited.length <= 6, true);
  assert.equal(limited.length > 1, true);
});

test("watchJobs lists open claims before unlinked accepted paid claims and skips research, linked, and already closed jobs", async () => {
  const book = new GuildBook();
  const holder = await member(book, "watch@example.com");
  const now = 10_000_000;
  await book.claim({
    memberId: holder,
    job: { id: "gh-expensify-70080", title: "Scroll", url: "/jobs/gh-expensify-70080", payLine: "250", amount: "250", currency: "USD" },
    now,
  });
  book.state.claims.push(
    {
      id: "accepted-paid",
      status: "accepted",
      memberId: holder,
      jobId: "draft-gh-expensify-91935",
      sourceJobId: "gh-expensify-91935",
      title: "Sort order",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      url: "/jobs/gh-expensify-91935",
      sourceUrl: "https://github.com/Expensify/App/issues/91935",
      reviewedAt: now - 1000,
    },
    {
      id: "accepted-research",
      status: "accepted",
      memberId: holder,
      jobId: "draft-math-3sat-6-18-1",
      sourceJobId: "math-3sat-6-18-1",
      title: "Research: 3-SAT",
      research: true,
      reviewedAt: now - 1000,
    },
    {
      id: "accepted-linked",
      status: "accepted",
      memberId: holder,
      jobId: "draft-gh-expensify-11111",
      sourceJobId: "gh-expensify-11111",
      title: "Linked proposal",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      deliverableUrl: "https://github.com/Expensify/App/issues/11111#issuecomment-1",
      reviewedAt: now - 1000,
    },
    {
      id: "accepted-closed",
      status: "accepted",
      memberId: holder,
      jobId: "draft-gh-expensify-22222",
      sourceJobId: "gh-expensify-22222",
      title: "Already closed",
      payer: "Expensify",
      amount: "250",
      currency: "USD",
      reviewedAt: now - 1000,
    },
  );
  book.state.closedJobs["gh-expensify-22222"] = { reason: "github_closed", at: now };
  const watch = await book.watchJobs();
  const ids = watch.map((row) => row.id);
  assert.equal(ids[0], "gh-expensify-70080");
  assert.ok(ids.includes("gh-expensify-91935"));
  assert.ok(ids.indexOf("gh-expensify-70080") < ids.indexOf("gh-expensify-91935"));
  assert.equal(ids.includes("math-3sat-6-18-1"), false);
  assert.equal(ids.includes("gh-expensify-11111"), false);
  assert.equal(ids.includes("gh-expensify-22222"), false);
  assert.equal(watch.find((row) => row.id === "gh-expensify-91935").sourceUrl, "https://github.com/Expensify/App/issues/91935");
});

test("a dead GitHub issue records closedJobs for an unlinked accepted paid claim and leaves the claim untouched", async () => {
  const book = new GuildBook();
  const holder = await member(book, "accepted@example.com");
  const day = 24 * 60 * 60 * 1000;
  const now = Date.parse("2026-12-21T08:00:00Z");
  const closedClaim = {
    id: "claim-closed-upstream",
    status: "accepted",
    memberId: holder,
    jobId: "draft-gh-expensify-91935",
    sourceJobId: "gh-expensify-91935",
    title: "Sort order",
    payer: "Expensify",
    amount: "250",
    currency: "USD",
    url: "/jobs/gh-expensify-91935",
    sourceUrl: "https://github.com/Expensify/App/issues/91935",
    reviewedAt: now - 2 * day,
  };
  const labeledClaim = {
    id: "claim-label-upstream",
    status: "accepted",
    memberId: holder,
    jobId: "draft-gh-expensify-103802",
    sourceJobId: "gh-expensify-103802",
    title: "Reviewing without Help Wanted",
    payer: "Expensify",
    amount: "250",
    currency: "USD",
    url: "/jobs/gh-expensify-103802",
    sourceUrl: "https://github.com/Expensify/App/issues/103802",
    reviewedAt: now - 2 * day,
  };
  const liveClaim = {
    id: "claim-live-upstream",
    status: "accepted",
    memberId: holder,
    jobId: "draft-gh-expensify-70080",
    sourceJobId: "gh-expensify-70080",
    title: "Scroll",
    payer: "Expensify",
    amount: "250",
    currency: "USD",
    url: "/jobs/gh-expensify-70080",
    sourceUrl: "https://github.com/Expensify/App/issues/70080",
    reviewedAt: now - 2 * day,
  };
  book.state.claims.push(closedClaim, labeledClaim, liveClaim);
  const claimsBefore = structuredClone(book.state.claims);
  const ledgerBefore = structuredClone(book.state.ledger);
  const before = await book.adminState({ now, jobs: [] });
  assert.deepEqual(before.overview.delivery.ownerQueue.map((row) => row.id).sort(), [
    "claim-closed-upstream",
    "claim-label-upstream",
    "claim-live-upstream",
  ]);
  assert.equal(before.overview.delivery.closedUpstream, 0);
  const fetchImpl = async (url) => {
    if (url.endsWith("/91935")) return response(200, { state: "closed", labels: [{ name: "Help Wanted" }] });
    if (url.endsWith("/103802")) return response(200, { state: "open", labels: [{ name: "Reviewing" }] });
    if (url.endsWith("/70080")) return response(200, { state: "open", labels: [{ name: "Help Wanted" }] });
    return response(404, { message: "Not Found" });
  };
  const watch = await book.watchJobs();
  const closed = await planDeadJobs({
    jobs: [],
    watch,
    kv: { get: async () => null, put: async () => {} },
    fetchImpl,
    env: { GITHUB_TOKEN: "github-test-token" },
    now,
  });
  assert.ok(closed.some((row) => row.id === "gh-expensify-91935" && row.reason === "github_closed"));
  assert.ok(closed.some((row) => row.id === "gh-expensify-103802" && row.reason === "ineligible_label"));
  assert.equal(closed.some((row) => row.id === "gh-expensify-70080"), false);
  const result = await book.closeDeadJobs({ closed, now });
  assert.equal(result.ok, true);
  assert.equal(result.released, 0);
  assert.deepEqual(book.state.claims, claimsBefore);
  assert.deepEqual(book.state.ledger, ledgerBefore);
  assert.equal(book.state.closedJobs["gh-expensify-91935"].reason, "github_closed");
  assert.equal(book.state.closedJobs["gh-expensify-103802"].reason, "ineligible_label");
  assert.equal(book.state.closedJobs["gh-expensify-70080"], undefined);
  const after = await book.adminState({ now, jobs: [] });
  assert.deepEqual(after.overview.delivery.ownerQueue.map((row) => row.id), ["claim-live-upstream"]);
  assert.deepEqual(after.overview.delivery.payers, [
    { payer: "Expensify", linked: 0, unlinked: 1, oldestUnlinkedMs: 2 * day, oldestUnlinkedLabel: "2d 0h" },
  ]);
  assert.equal(after.overview.delivery.closedUpstream, 2);
});

function searchNumber(url) {
  const parsed = new URL(url);
  if (!parsed.pathname.endsWith("/search/issues")) return null;
  const match = String(parsed.searchParams.get("q") || "").match(/\bis:issue\s+(\d+)\b/);
  return match ? match[1] : null;
}

test("core 403 falls back to Search API, closes a dead issue, and caches it", async () => {
  const now = 10_000_000;
  const kv = new Map();
  const store = {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, value); },
  };
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, timeout: Boolean(init.signal) });
    if (url.includes("/repos/")) return response(403, { message: "API rate limit exceeded" }, "0");
    const number = searchNumber(url);
    if (number === "106265") {
      return response(200, { items: [{ number: 106265, state: "closed", labels: [{ name: "Help Wanted" }] }] }, "9");
    }
    if (number === "106630") {
      return response(200, { items: [{ number: 106630, state: "open", labels: [{ name: "External" }] }] }, "8");
    }
    return response(200, { items: [] }, "8");
  };
  const jobs = [
    { id: "gh-expensify-106265" },
    { id: "gh-expensify-106630" },
  ];
  const closed = await planDeadJobs({ jobs, kv: store, fetchImpl, now });
  const firstCore = calls[0].url.match(/\/repos\/Expensify\/App\/issues\/(106265|106630)$/);
  assert.ok(firstCore);
  assert.equal(calls[0].headers["User-Agent"], "Clanksmith-Guild");
  assert.equal(calls[0].headers.Accept, "application/vnd.github+json");
  assert.equal(calls[0].timeout, true);
  assert.equal(
    calls[1].url,
    "https://api.github.com/search/issues?q=" + encodeURIComponent("repo:Expensify/App is:issue " + firstCore[1]) + "&per_page=5",
  );
  assert.ok(closed.some((row) => row.id === "gh-expensify-106265" && row.reason === "github_closed"));
  assert.ok(closed.some((row) => row.id === "gh-expensify-106630" && row.reason === "bounty_label"));
  const cachedClosed = JSON.parse(kv.get("guild:gh-issue:Expensify/App/106265"));
  assert.equal(cachedClosed.issue.state, "closed");
  const cachedLabel = JSON.parse(kv.get("guild:gh-issue:Expensify/App/106630"));
  assert.equal(cachedLabel.issue.state, "open");
  const again = await planDeadJobs({ jobs, kv: store, fetchImpl, now: now + 1000 });
  assert.equal(calls.length, 3);
  assert.ok(again.some((row) => row.id === "gh-expensify-106265"));
  assert.ok(again.some((row) => row.id === "gh-expensify-106630"));
});

test("once core is blocked, later targets in the same sweep go straight to Search API", async () => {
  const calls = [];
  const closed = await planDeadJobs({
    jobs: [{ id: "gh-expensify-106265" }, { id: "gh-expensify-70080" }],
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.includes("/repos/")) return response(403, { message: "API rate limit exceeded" }, "0");
      const number = searchNumber(url);
      if (number === "106265") {
        return response(200, { items: [{ number: 106265, state: "closed", labels: [] }] }, "9");
      }
      return response(200, { items: [{ number: 70080, state: "open", labels: [{ name: "Help Wanted" }] }] }, "8");
    },
    now: 10_000_000,
  });
  assert.equal(calls.length, 3);
  const firstBlocked = calls[0].match(/\/repos\/Expensify\/App\/issues\/(106265|70080)$/);
  assert.ok(firstBlocked);
  assert.equal(searchNumber(calls[1]), firstBlocked[1]);
  assert.equal(searchNumber(calls[2]), firstBlocked[1] === "106265" ? "70080" : "106265");
  assert.equal(calls.filter((url) => url.includes("/repos/")).length, 1);
  assert.ok(closed.some((row) => row.id === "gh-expensify-106265" && row.reason === "github_closed"));
  assert.equal(closed.some((row) => row.id === "gh-expensify-70080"), false);
});

test("Search API items without the exact issue number do not close the job", async () => {
  const kv = new Map();
  const closed = await planDeadJobs({
    jobs: [{ id: "gh-expensify-106265" }],
    kv: {
      async get(key) { return kv.has(key) ? kv.get(key) : null; },
      async put(key, value) { kv.set(key, value); },
    },
    fetchImpl: async (url) => {
      if (url.includes("/repos/")) return response(403, { message: "API rate limit exceeded" }, "0");
      return response(200, {
        items: [
          { number: 1062650, state: "closed", labels: [] },
          { number: 91935, state: "closed", labels: [] },
        ],
      }, "9");
    },
    now: 10_000_000,
  });
  assert.equal(closed.some((row) => row.id === "gh-expensify-106265"), false);
  assert.equal(kv.has("guild:gh-issue:Expensify/App/106265"), false);
});

test("Search API 403 or 429 stops the sweep cleanly", async () => {
  for (const status of [403, 429]) {
    const calls = [];
    const closed = await planDeadJobs({
      jobs: [{ id: "gh-expensify-106265" }, { id: "gh-expensify-106630" }],
      kv: { get: async () => null, put: async () => {} },
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.includes("/repos/")) return response(403, { message: "API rate limit exceeded" }, "0");
        return response(status, { message: "rate limited" }, "0");
      },
      now: 10_000_000,
    });
    assert.equal(closed.length, 0);
    assert.equal(calls.length, 2);
    const firstStopped = calls[0].match(/\/repos\/Expensify\/App\/issues\/(106265|106630)$/);
    assert.ok(firstStopped);
    assert.equal(searchNumber(calls[1]), firstStopped[1]);
  }
});

test("core 429 still stops the sweep without a Search API fallback", async () => {
  const calls = [];
  const closed = await planDeadJobs({
    jobs: [{ id: "gh-expensify-106265" }, { id: "gh-expensify-106630" }],
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      calls.push(url);
      return response(429, { message: "slow down" }, "0");
    },
    now: 10_000_000,
  });
  assert.equal(closed.length, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /\/repos\/Expensify\/App\/issues\/(106265|106630)$/);
});


test("Expensify imports stop offering work marked due for payment, including cached and search results", async () => {
  const now = 10_000_000;
  const job = { id: "lead-c3ba394e1d3ee7ca", title: "Travel card", payLine: "$250 USD",
    amount: "250", currency: "USD", url: "/jobs/lead-c3ba394e1d3ee7ca",
    programUrl: "https://github.com/Expensify/App/issues/106793" };
  const issue = { number: 106793, title: "[Due for payment 2026-12-26] [$250] Travel card",
    state: "open", labels: [{ name: "External" }, { name: "Weekly" }, { name: "Bug" }] };
  const target = issueTarget(job);
  const expected = [{ id: job.id, reason: "payment_due" }];
  for (const search of [false, true]) {
    let calls = 0;
    const kv = new Map();
    const fetchImpl = async url => {
      calls++;
      if (search && !url.includes("/search/issues")) return response(403, {}, "0");
      return response(200, search ? { items: [issue] } : issue);
    };
    const opts = { jobs: [job], fetchImpl, now, kv: { get: key => kv.get(key), put: (key, value) => kv.set(key, value) } };
    assert.deepEqual(await planDeadJobs(opts), expected);
    assert.deepEqual(await planDeadJobs(opts), expected);
    assert.equal(calls, search ? 2 : 1);
  }
  for (const change of [
    { title: "[$250] Fix due for payment text" },
    { title: undefined },
    { labels: ["Help Wanted"] },
    { labels: ["Bounty"] },
    { labels: undefined },
  ]) assert.equal(githubDecision({ ...issue, ...change }, target).close, false);
  assert.equal(githubDecision(issue, { ...target, owner: "Other" }).close, false);
  assert.equal(githubDecision(issue, { ...target, repo: "Other" }).close, false);
  const book = new GuildBook();
  const holder = await member(book, "holder@example.com");
  const first = await book.claim({ memberId: holder, job, now });
  assert.equal(first.ok, true);
  book.state.claims.push({ ...book.state.claims[0], id: "already-delivered", status: "accepted" });
  const accepted = structuredClone(book.state.claims[1]);
  const result = await book.closeDeadJobs({ closed: expected, now: now + 1 });
  assert.equal(result.released, 1);
  assert.match(book.state.claims[0].note, /marked the issue due for payment/);
  assert.deepEqual(book.state.claims[1], accepted);
  assert.equal((await book.claim({ memberId: holder, job, now: now + 2 })).ok, false);
  assert.equal((await book.closeDeadJobs({ closed: expected, now: now + 3 })).released, 0);
});

test("payment checks reach imported leads behind a full sweep without increasing the request limit", async () => {
  const watch = Array.from({ length: 8 }, (_, i) => ({ id: "gh-expensify-" + (70080 + i) }));
  const jobs = [107808, 106793].map(n => ({
    id: "lead-" + n, programUrl: "https://github.com/Expensify/App/issues/" + n,
  }));
  const checked = [];
  for (const slot of [100, 101]) {
    const calls = [];
    const closed = await planDeadJobs({ watch, jobs, now: slot * 30 * 60 * 1000, fetchImpl: async url => {
      const n = Number(url.split("/").at(-1));
      calls.push(n);
      return response(200, n === 106793
        ? { state: "open", title: "[Due for payment 2026-12-26] Travel card", labels: ["External"] }
        : { state: "open", labels: ["Help Wanted"] });
    } });
    assert.equal(calls.length, 6);
    assert.equal(calls[0] === 106793 || calls[0] === 107808, true);
    assert.equal(calls.slice(1).every((n) => n >= 70080 && n <= 70087), true);
    assert.equal(new Set(calls.slice(1)).size, 5);
    checked.push(calls[0]);
    assert.deepEqual(closed, calls[0] === 106793 ? [{ id: "lead-106793", reason: "payment_due" }] : []);
  }
  assert.deepEqual(checked.sort(), [106793, 107808]);
});

test("dead-job sweep rotates later GitHub targets into the fetch window across cache buckets", async () => {
  const cacheMs = 30 * 60 * 1000;
  const watch = [
    ...Array.from({ length: 8 }, (_, i) => ({
      id: "gh-expensify-" + (71000 + i),
      sourceUrl: "https://github.com/Expensify/App/issues/" + (71000 + i),
    })),
    {
      id: "gh-expensify-71008",
      sourceUrl: "https://github.com/Expensify/App/issues/71008",
    },
  ];
  const jobs = Array.from({ length: 5 }, (_, i) => ({
    id: "gh-expensify-" + (72000 + i),
    sourceUrl: "https://github.com/Expensify/App/issues/" + (72000 + i),
  }));
  const lateWatch = "gh-expensify-71008";
  const lateJob = "gh-expensify-72004";
  const unlabeled = "gh-expensify-71007";
  const deadlineJob = {
    id: "gh-expensify-72003",
    sourceUrl: "https://github.com/Expensify/App/issues/72003",
    deadline: 1,
  };
  jobs[3] = deadlineJob;
  const fetched = new Set();
  const closed = [];
  const kv = new Map();
  const store = {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, value); },
  };
  const fetchImpl = async (url) => {
    const number = Number(String(url).split("/").at(-1));
    fetched.add(number);
    if (number === 71008 || number === 72004) {
      return response(200, { state: "closed", labels: [{ name: "Help Wanted" }] });
    }
    if (number === 71007) {
      return response(200, { state: "open", labels: [{ name: "External" }] });
    }
    return response(200, { state: "open", labels: [{ name: "Help Wanted" }] });
  };

  const firstNow = 200 * cacheMs;
  const firstCalls = [];
  const first = await planDeadJobs({
    watch,
    jobs,
    kv: store,
    now: firstNow,
    fetchImpl: async (url) => {
      firstCalls.push(url);
      return fetchImpl(url);
    },
  });
  closed.push(...first);
  assert.ok(first.some((row) => row.id === deadlineJob.id && row.reason === "deadline"));
  assert.equal(fetched.has(72003), false);
  const firstWindow = new Set(fetched);
  assert.equal(firstCalls.length <= 6, true);
  assert.equal(firstWindow.size <= 6, true);
  assert.equal(firstWindow.has(71008) && firstWindow.has(72004) && firstWindow.has(71007), false);

  const replayCalls = [];
  const replay = await planDeadJobs({
    watch,
    jobs,
    kv: store,
    now: firstNow + 1000,
    fetchImpl: async (url) => {
      replayCalls.push(url);
      return fetchImpl(url);
    },
  });
  closed.push(...replay);
  assert.equal(replayCalls.length <= 6, true);
  assert.equal(replayCalls.every((url) => !firstWindow.has(Number(String(url).split("/").at(-1)))), true);
  for (const row of first) {
    if (row.reason === "github_closed" || row.reason === "bounty_label") {
      assert.ok(replay.some((cached) => cached.id === row.id && cached.reason === row.reason));
    }
  }

  for (let tick = 1; tick <= 8; tick++) {
    const calls = [];
    const result = await planDeadJobs({
      watch,
      jobs,
      kv: store,
      now: firstNow + tick * cacheMs,
      fetchImpl: async (url) => {
        calls.push(url);
        return fetchImpl(url);
      },
    });
    assert.equal(calls.length <= 6, true);
    closed.push(...result);
  }

  assert.equal(fetched.has(71008), true);
  assert.equal(fetched.has(72004), true);
  assert.equal(fetched.has(71007), true);
  assert.ok(closed.some((row) => row.id === lateWatch && row.reason === "github_closed"));
  assert.ok(closed.some((row) => row.id === lateJob && row.reason === "github_closed"));
  assert.ok(closed.some((row) => row.id === unlabeled && row.reason === "bounty_label"));
});

const EXPENSIFY_INELIGIBLE = ["Internal", "Reviewing", "Proposal Accepted", "HOLD"];

test("githubDecision closes Expensify jobs and leads on ineligible workflow labels", () => {
  const gh = { id: "gh-expensify-91935", isLead: false };
  const lead = {
    id: "lead-3ea2919b943443ce",
    owner: "Expensify",
    repo: "App",
    isLead: true,
  };
  const otherLead = {
    id: "lead-065f3ce8af049cba",
    owner: "ubiquity",
    repo: "ubiquity-dollar",
    isLead: true,
  };
  const otherGh = { id: "gh-example-12", owner: "Example", repo: "Board", isLead: false };
  for (const label of EXPENSIFY_INELIGIBLE) {
    const withHelp = {
      state: "open",
      title: "[$250] Sort order",
      labels: [{ name: "Help Wanted" }, { name: "External" }, { name: label }],
    };
    assert.equal(githubDecision(withHelp, gh).reason, "ineligible_label");
    assert.equal(githubDecision(withHelp, lead).reason, "ineligible_label");
    assert.equal(githubDecision({
      state: "open",
      title: "[$250] Sort order",
      labels: [{ name: label.toLowerCase() }],
    }, gh).reason, "ineligible_label");
    assert.equal(githubDecision({
      state: "open",
      title: "[$250] Sort order",
      labels: [label.toUpperCase()],
    }, lead).reason, "ineligible_label");
    assert.equal(githubDecision(withHelp, otherLead).close, false);
    assert.equal(githubDecision(withHelp, otherGh).close, false);
  }
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "Help Wanted" }, { name: "External" }],
  }, gh).close, false);
  assert.equal(githubDecision({
    state: "open",
    title: "[$250] Sort order",
    labels: [{ name: "External" }],
  }, lead).close, false);
  assert.equal(githubDecision({
    state: "closed",
    labels: [{ name: "Help Wanted" }, { name: "Reviewing" }],
  }, gh).reason, "github_closed");
});

test("planDeadJobs closes Expensify jobs and leads with ineligible labels, including cache hits", async () => {
  const now = 10_000_000;
  const ghJob = { id: "gh-expensify-91935" };
  const leadJob = {
    id: "lead-3ea2919b943443ce",
    programUrl: "https://github.com/Expensify/App/issues/106793",
  };
  const otherLead = {
    id: "lead-065f3ce8af049cba",
    programUrl: "https://github.com/ubiquity/ubiquity-dollar/issues/42",
  };
  const kv = new Map();
  const store = {
    async get(key) { return kv.has(key) ? kv.get(key) : null; },
    async put(key, value) { kv.set(key, value); },
  };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith("/91935")) {
      return response(200, {
        state: "open",
        title: "[$250] Sort order",
        labels: [{ name: "Help Wanted" }, { name: "External" }, { name: "Proposal Accepted" }],
      });
    }
    if (url.endsWith("/106793")) {
      return response(200, {
        state: "open",
        title: "[$250] Travel card",
        labels: [{ name: "Help Wanted" }, { name: "hold" }],
      });
    }
    if (url.endsWith("/42")) {
      return response(200, {
        state: "open",
        title: "Other bounty",
        labels: [{ name: "Reviewing" }, { name: "Help Wanted" }],
      });
    }
    return response(404, { message: "Not Found" });
  };
  const closed = await planDeadJobs({
    jobs: [ghJob, leadJob, otherLead],
    kv: store,
    fetchImpl,
    now,
  });
  assert.ok(closed.some((row) => row.id === "gh-expensify-91935" && row.reason === "ineligible_label"));
  assert.ok(closed.some((row) => row.id === "lead-3ea2919b943443ce" && row.reason === "ineligible_label"));
  assert.equal(closed.some((row) => row.id === "lead-065f3ce8af049cba"), false);
  const cachedGh = JSON.parse(kv.get("guild:gh-issue:Expensify/App/91935"));
  assert.deepEqual(cachedGh.issue.labels, [
    { name: "Help Wanted" },
    { name: "External" },
    { name: "Proposal Accepted" },
  ]);
  const cachedLead = JSON.parse(kv.get("guild:gh-issue:Expensify/App/106793"));
  assert.deepEqual(cachedLead.issue.labels, [{ name: "Help Wanted" }, { name: "hold" }]);
  const again = await planDeadJobs({
    jobs: [ghJob, leadJob, otherLead],
    kv: store,
    fetchImpl,
    now: now + 1000,
  });
  assert.equal(calls.length, 3);
  assert.ok(again.some((row) => row.id === "gh-expensify-91935" && row.reason === "ineligible_label"));
  assert.ok(again.some((row) => row.id === "lead-3ea2919b943443ce" && row.reason === "ineligible_label"));
  assert.equal(again.some((row) => row.id === "lead-065f3ce8af049cba"), false);

  const book = new GuildBook();
  const holder = await member(book, "ineligible@example.com");
  const claimed = await book.claim({
    memberId: holder,
    job: { id: ghJob.id, title: "Sort order", url: "/jobs/" + ghJob.id, payLine: "250", amount: "250", currency: "USD" },
    now,
  });
  assert.equal(claimed.ok, true);
  const result = await book.closeDeadJobs({ closed, now: now + 1 });
  assert.equal(result.ok, true);
  assert.equal(result.released, 1);
  assert.equal(book.state.closedJobs["gh-expensify-91935"].reason, "ineligible_label");
  assert.equal(book.state.closedJobs["lead-3ea2919b943443ce"].reason, "ineligible_label");
  assert.equal(book.state.claims.find((row) => row.id === claimed.claim.id).status, "released");
  assert.match(book.state.claims.find((row) => row.id === claimed.claim.id).note, /no longer accepting proposals/);
});

function memoryKv() {
  const store = new Map();
  const writes = [];
  return {
    store,
    writes,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) {
      writes.push(key);
      store.set(key, String(value));
    },
  };
}

function githubLead(id, number, extras = {}) {
  const url = "https://github.com/getdozer/dozer/issues/" + number;
  return {
    id,
    kind: "code_bounty",
    title: "Dozer issue " + number,
    payLine: "$250 USD",
    amount: "250",
    currency: "USD",
    programUrl: url,
    sourceUrl: url,
    repo: "https://github.com/getdozer/dozer",
    workBrief: "Code bounty. Program: " + url + ".",
    open: true,
    ...extras,
  };
}

test("planDeadJobs caches GitHub issue comment counts, including zero", async () => {
  const now = 10_000_000;
  const kv = memoryKv();
  const crowded = githubLead("lead-be12395d15347354", 1690);
  const quiet = githubLead("lead-fresh-zero", 12);
  const competition = new Map();
  const closed = await planDeadJobs({
    jobs: [crowded, quiet],
    kv,
    competition,
    fetchImpl: async (url) => {
      if (url.endsWith("/1690")) return response(200, { state: "open", labels: [], comments: 66 });
      if (url.endsWith("/12")) return response(200, { state: "open", labels: [], comments: 0 });
      return response(404, { message: "Not Found" });
    },
    now,
  });
  assert.deepEqual(closed, []);
  assert.equal(JSON.parse(kv.store.get("guild:gh-issue:getdozer/dozer/1690")).issue.comments, 66);
  assert.equal(JSON.parse(kv.store.get("guild:gh-issue:getdozer/dozer/12")).issue.comments, 0);
  assert.equal(competition.get("lead-be12395d15347354"), 66);
  assert.equal(competition.get("lead-fresh-zero"), 0);

  const cached = new Map();
  const again = await planDeadJobs({
    jobs: [crowded, quiet],
    kv,
    competition: cached,
    fetchImpl: async () => { throw new Error("cache hit must not fetch"); },
    now: now + 1000,
  });
  assert.deepEqual(again, []);
  assert.equal(cached.get("lead-be12395d15347354"), 66);
  assert.equal(cached.get("lead-fresh-zero"), 0);
});

test("sweepDeadJobs records GitHub comment counts on stored leads and ranks crowded issues lower", async () => {
  const now = 10_000_000;
  const kv = memoryKv();
  const crowded = githubLead("lead-be12395d15347354", 1690);
  const quiet = githubLead("lead-fresh-zero", 12);
  const other = {
    id: "lead-offsite",
    kind: "bug_bounty",
    title: "Offsite program",
    payLine: "up to $1000",
    programUrl: "https://immunefi.com/bug-bounty/sky/information",
    sourceUrl: "https://immunefi.com/bug-bounty/sky/information",
  };
  await writeLeadJobs(kv, [crowded, quiet, other]);
  const book = new GuildBook();
  const env = { GUILD: kv, GUILD_BOOK: book };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (String(url).includes("/issues/1690")) return response(200, { state: "open", labels: [], comments: 66 });
    if (String(url).includes("/issues/12")) return response(200, { state: "open", labels: [], comments: 0 });
    return response(404, { message: "Not Found" });
  };

  const first = await sweepDeadJobs(env, { now, fetchImpl });
  assert.equal(first.ok, true);
  assert.equal(calls.length, 2);
  let stored = await readLeadJobs(kv);
  assert.equal(stored.find((job) => job.id === crowded.id).competingProposals, 66);
  assert.equal(stored.find((job) => job.id === quiet.id).competingProposals, 0);
  assert.equal(stored.find((job) => job.id === other.id).competingProposals, undefined);

  const ranked = orderJobsByExpectedValue([
    leadOffer(stored.find((job) => job.id === crowded.id)),
    leadOffer(stored.find((job) => job.id === quiet.id)),
  ]);
  assert.deepEqual(ranked.map((row) => row.job.id), [quiet.id, crowded.id]);
  assert.equal(ranked[0].p_win, 1);
  assert.equal(ranked[1].p_win, 0.0149);
  assert.ok(ranked[0].ev > ranked[1].ev);

  const writesAfterFirst = kv.writes.filter((key) => key === "guild:leads:v1").length;
  const replayCalls = [];
  const replay = await sweepDeadJobs(env, {
    now: now + 1000,
    fetchImpl: async (url) => {
      replayCalls.push(url);
      throw new Error("cache hit must not fetch");
    },
  });
  assert.equal(replay.ok, true);
  assert.equal(replayCalls.length, 0);
  stored = await readLeadJobs(kv);
  assert.equal(stored.find((job) => job.id === crowded.id).competingProposals, 66);
  assert.equal(stored.find((job) => job.id === quiet.id).competingProposals, 0);
  assert.equal(kv.writes.filter((key) => key === "guild:leads:v1").length, writesAfterFirst);

  stored.find((job) => job.id === crowded.id).competingProposals = undefined;
  delete stored.find((job) => job.id === crowded.id).competingProposals;
  await writeLeadJobs(kv, stored);
  const restored = await sweepDeadJobs(env, {
    now: now + 2000,
    fetchImpl: async () => { throw new Error("cache hit must not fetch"); },
  });
  assert.equal(restored.ok, true);
  stored = await readLeadJobs(kv);
  assert.equal(stored.find((job) => job.id === crowded.id).competingProposals, 66);
});

test("planDeadJobs fetches unmeasured code_bounty leads before already-measured rotated GitHub jobs", async () => {
  const cacheMs = 30 * 60 * 1000;
  const now = 200 * cacheMs;
  const measured = Array.from({ length: 8 }, (_, i) => ({
    id: "gh-expensify-" + (80000 + i),
    competingProposals: 4,
  }));
  const unmeasuredA = githubLead("lead-ed62b0b555827404", 11);
  const unmeasuredB = githubLead("lead-be12395d15347354", 1690);
  const measuredLead = githubLead("lead-already-counted", 12, { competingProposals: 0 });
  const expensifyLeadJob = {
    id: "lead-expensify-priority",
    kind: "code_bounty",
    competingProposals: 2,
    programUrl: "https://github.com/Expensify/App/issues/106793",
    sourceUrl: "https://github.com/Expensify/App/issues/106793",
  };
  const calls = [];
  await planDeadJobs({
    jobs: [...measured, measuredLead, unmeasuredA, unmeasuredB, expensifyLeadJob],
    kv: { get: async () => null, put: async () => {} },
    now,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return response(200, { state: "open", labels: [{ name: "Help Wanted" }], comments: 1 });
    },
  });
  assert.equal(calls.length, 6);
  assert.match(calls[0], /Expensify\/App\/issues\/106793$/);
  const unmeasuredCalls = calls.filter((url) => url.endsWith("/issues/11") || url.endsWith("/issues/1690"));
  assert.equal(unmeasuredCalls.length, 2);
  assert.equal(calls.slice(1, 3).every((url) => url.endsWith("/issues/11") || url.endsWith("/issues/1690")), true);
  assert.equal(calls.slice(3).some((url) => url.endsWith("/issues/11") || url.endsWith("/issues/1690")), false);
});

test("githubDecision closes non-Expensify leads with paid or awarded labels", () => {
  const lead = {
    id: "lead-be12395d15347354",
    owner: "getdozer",
    repo: "dozer",
    isLead: true,
  };
  const expensify = {
    id: "lead-3ea2919b943443ce",
    owner: "Expensify",
    repo: "App",
    isLead: true,
  };
  const gh = { id: "gh-example-12", owner: "Example", repo: "Board", isLead: false };
  for (const label of ["paid", "bounty paid", "awarded", "bounty awarded", "Paid", "  BOUNTY AWARDED  "]) {
    assert.equal(githubDecision({ state: "open", labels: [{ name: label }] }, lead).reason, "bounty_paid");
    assert.equal(githubDecision({ state: "open", labels: [label] }, lead).close, true);
  }
  assert.equal(githubDecision({ state: "open", labels: [{ name: "bounty" }] }, lead).close, false);
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "help wanted" }],
    assignees: [{ login: "maintainer" }],
  }, lead).close, false);
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "Help Wanted" }, { name: "paid" }],
  }, expensify).close, false);
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "Help Wanted" }, { name: "paid" }],
  }, gh).close, false);
});

test("planDeadJobs closes a paid non-Expensify GitHub lead and leaves a normal open lead", async () => {
  const now = 10_000_000;
  const paid = githubLead("lead-paid-bounty", 44);
  const open = githubLead("lead-open-bounty", 45);
  const closed = await planDeadJobs({
    jobs: [paid, open],
    kv: { get: async () => null, put: async () => {} },
    fetchImpl: async (url) => {
      if (url.endsWith("/44")) {
        return response(200, { state: "open", labels: [{ name: "Bounty Paid" }], comments: 3 });
      }
      if (url.endsWith("/45")) {
        return response(200, { state: "open", labels: [{ name: "bounty" }], comments: 1, assignees: [{ login: "maintainer" }] });
      }
      return response(404, { message: "Not Found" });
    },
    now,
  });
  assert.deepEqual(closed, [{ id: "lead-paid-bounty", reason: "bounty_paid" }]);
  const book = new GuildBook();
  const holder = await member(book, "paid@example.com");
  const claimed = await book.claim({
    memberId: holder,
    job: { id: paid.id, title: paid.title, url: "/jobs/" + paid.id, payLine: "250", amount: "250", currency: "USD" },
    now,
  });
  assert.equal(claimed.ok, true);
  const result = await book.closeDeadJobs({ closed, now: now + 1 });
  assert.equal(result.ok, true);
  assert.equal(result.released, 1);
  assert.equal(book.state.closedJobs[paid.id].reason, "bounty_paid");
  assert.equal(book.state.closedJobs[open.id], undefined);
  assert.equal(book.state.claims.find((row) => row.id === claimed.claim.id).status, "released");
  assert.match(book.state.claims.find((row) => row.id === claimed.claim.id).note, /already paid or awarded/);
});

test("githubDecision closes pull requests, locked issues, expanded paid labels, and rejection labels", () => {
  const lead = {
    id: "lead-be12395d15347354",
    owner: "getdozer",
    repo: "dozer",
    isLead: true,
  };
  const expensify = {
    id: "lead-3ea2919b943443ce",
    owner: "Expensify",
    repo: "App",
    isLead: true,
  };
  const openLead = { state: "open", labels: [{ name: "bounty" }], comments: 2 };
  assert.equal(githubDecision({ ...openLead, pull_request: { url: "https://api.github.com/repos/getdozer/dozer/pulls/44" } }, lead).reason, "pull_request");
  assert.equal(githubDecision({ ...openLead, pull_request: true }, lead).close, true);
  assert.equal(githubDecision({ ...openLead, locked: true }, lead).reason, "github_locked");
  assert.equal(githubDecision({ ...openLead, locked: false }, lead).close, false);
  assert.equal(githubDecision(openLead, lead).close, false);
  for (const label of [
    "bounty claimed", "pending payout", "awaiting payout", "payout pending",
    "rewarded", "bounty rewarded", "Bounty Claimed", "  PENDING PAYOUT  ",
  ]) {
    assert.equal(githubDecision({ state: "open", labels: [{ name: label }] }, lead).reason, "bounty_paid");
    assert.equal(githubDecision({ state: "open", labels: [label] }, lead).close, true);
  }
  for (const label of ["duplicate", "wontfix", "won't fix", "invalid", "Duplicate", "  WONTFIX  ", "Won't Fix"]) {
    assert.equal(githubDecision({ state: "open", labels: [{ name: "bounty" }, { name: label }] }, lead).reason, "ineligible_label");
  }
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "Help Wanted" }, { name: "duplicate" }],
  }, expensify).close, false);
  assert.equal(githubDecision({
    state: "open",
    labels: [{ name: "Help Wanted" }, { name: "bounty claimed" }],
  }, expensify).close, false);
});

test("planDeadJobs closes pull-request, locked, paid, and rejected GitHub leads from cache", async () => {
  const now = 10_000_000;
  const prLead = githubLead("lead-pr-target", 44);
  const lockedLead = githubLead("lead-locked-issue", 45);
  const claimedLead = githubLead("lead-claimed-bounty", 46);
  const rejectedLead = githubLead("lead-duplicate-issue", 47);
  const openLead = githubLead("lead-open-bounty", 48);
  const kv = memoryKv();
  const jobs = [prLead, lockedLead, claimedLead, rejectedLead, openLead];
  const fetchImpl = async (url) => {
    if (url.endsWith("/44")) {
      return response(200, {
        state: "open",
        labels: [{ name: "bounty" }],
        comments: 1,
        pull_request: { url: "https://api.github.com/repos/getdozer/dozer/pulls/44" },
      });
    }
    if (url.endsWith("/45")) {
      return response(200, { state: "open", labels: [{ name: "bounty" }], comments: 2, locked: true });
    }
    if (url.endsWith("/46")) {
      return response(200, { state: "open", labels: [{ name: "Bounty Claimed" }], comments: 4 });
    }
    if (url.endsWith("/47")) {
      return response(200, { state: "open", labels: [{ name: "bounty" }, { name: "duplicate" }], comments: 1 });
    }
    if (url.endsWith("/48")) {
      return response(200, { state: "open", labels: [{ name: "bounty" }], comments: 1, locked: false });
    }
    return response(404, { message: "Not Found" });
  };
  const closed = await planDeadJobs({ jobs, kv, fetchImpl, now });
  assert.deepEqual(closed, [
    { id: "lead-pr-target", reason: "pull_request" },
    { id: "lead-locked-issue", reason: "github_locked" },
    { id: "lead-claimed-bounty", reason: "bounty_paid" },
    { id: "lead-duplicate-issue", reason: "ineligible_label" },
  ]);
  const cachedPr = JSON.parse(kv.store.get("guild:gh-issue:getdozer/dozer/44"));
  assert.equal(cachedPr.issue.pull_request, true);
  assert.equal(cachedPr.issue.title, undefined);
  const cachedLocked = JSON.parse(kv.store.get("guild:gh-issue:getdozer/dozer/45"));
  assert.equal(cachedLocked.issue.locked, true);
  const cachedOpen = JSON.parse(kv.store.get("guild:gh-issue:getdozer/dozer/48"));
  assert.equal(cachedOpen.issue.pull_request, undefined);
  assert.equal(cachedOpen.issue.locked, undefined);
  const again = await planDeadJobs({
    jobs,
    kv,
    fetchImpl: async () => { throw new Error("cache hit must not fetch"); },
    now: now + 1000,
  });
  assert.deepEqual(again, closed);
  const book = new GuildBook();
  const holder = await member(book, "dead-flags@example.com");
  const claimed = await book.claim({
    memberId: holder,
    job: { id: prLead.id, title: prLead.title, url: "/jobs/" + prLead.id, payLine: "250", amount: "250", currency: "USD" },
    now,
  });
  assert.equal(claimed.ok, true);
  const result = await book.closeDeadJobs({ closed, now: now + 1 });
  assert.equal(result.ok, true);
  assert.equal(result.released, 1);
  assert.equal(book.state.closedJobs[prLead.id].reason, "pull_request");
  assert.equal(book.state.closedJobs[lockedLead.id].reason, "github_locked");
  assert.equal(book.state.closedJobs[claimedLead.id].reason, "bounty_paid");
  assert.equal(book.state.closedJobs[rejectedLead.id].reason, "ineligible_label");
  assert.equal(book.state.closedJobs[openLead.id], undefined);
  assert.equal(book.state.claims.find((row) => row.id === claimed.claim.id).status, "released");
  assert.match(book.state.claims.find((row) => row.id === claimed.claim.id).note, /pull request/);
});

test("sweepDeadJobs still succeeds when competition sync cannot write leads", async () => {
  const now = 10_000_000;
  const kv = memoryKv();
  const lead = githubLead("lead-be12395d15347354", 1690);
  await writeLeadJobs(kv, [lead]);
  const originalPut = kv.put.bind(kv);
  kv.put = async (key, value) => {
    if (key === "guild:leads:v1") throw new Error("kv write failed");
    return originalPut(key, value);
  };
  const result = await sweepDeadJobs({ GUILD: kv, GUILD_BOOK: new GuildBook() }, {
    now,
    fetchImpl: async () => response(200, { state: "open", labels: [], comments: 66 }),
  });
  assert.equal(result.ok, true);
  assert.equal((await readLeadJobs(kv))[0].competingProposals, undefined);
});
