import assert from "node:assert/strict";
import test from "node:test";
import { readBrief } from "./brief.mjs";
import { createMemoryInbox } from "./inbox.mjs";
import { handleRequest } from "../site.mjs";
import { AKTIONARIAT_POST, boardJobUrl, collectJobs, jobsResponse, publishBoardJob, renderIndex, renderJob, seedJobs } from "./boardjob.mjs";

test("the seeded Aktionariat listing names the program, the payout, and the source post", () => {
  const [job] = seedJobs();
  assert.equal(job.id, "x2121989097954697556");
  assert.equal(job.url, "https://clanksmith.com/jobs/x2121989097954697556");
  assert.equal(job.payerName, "Aktionariat");
  assert.equal(job.payerKind, "third-party");
  assert.deepEqual(job.amountLines, ["3 ETH for a high-impact bug", "1 ETH for a medium bug"]);
  assert.match(job.submit, /bugs@aktionariat.com/);
  assert.match(job.submit, /Hardhat PoC against master/);
  assert.equal(job.email, "bugs@aktionariat.com");
  assert.equal(job.sourceUrl, "https://x.com/W3B_AI_SR/status/2121989097954697556");
  assert.match(job.paymentNote, /not from Clanksmith/i);
  assert.equal(job.paymentNote.includes("proto_von"), false);
  assert.equal(AKTIONARIAT_POST.includes("3 ETH"), true);
});

test("the seeded Paraloom listing names the pool, the four tiers, and the program", async () => {
  const job = seedJobs().find((row) => row.id === "x2124329425684791409");
  assert.ok(job);
  assert.equal(job.id, "x2124329425684791409");
  assert.equal(job.url, "https://clanksmith.com/jobs/x2124329425684791409");
  assert.equal(job.sourcePostId, "2124329425684791409");
  assert.equal(job.sourceUrl, "https://x.com/W3B_AI_SR/status/2124329425684791409");
  assert.equal(job.title, "Paraloom Stage 1 bug bounty");
  assert.equal(job.payerName, "Paraloom");
  assert.equal(job.payerKind, "third-party");
  assert.equal(job.payLine, "3000 USDC pool");
  assert.deepEqual(job.amounts, [
    { amount: "3000", currency: "USDC", tier: "pool" },
    { amount: "1000", currency: "USDC", tier: "critical" },
    { amount: "400", currency: "USDC", tier: "high" },
    { amount: "150", currency: "USDC", tier: "medium" },
    { amount: "50", currency: "USDC", tier: "low" },
  ]);
  assert.deepEqual(job.amountLines, [
    "3000 USDC pool",
    "up to 1000 USDC for a critical bug",
    "up to 400 USDC for a high bug",
    "up to 150 USDC for a medium bug",
    "up to 50 USDC for a low bug",
  ]);
  assert.equal(job.email, "security@paraloom.network");
  assert.equal(job.repo, "https://github.com/paraloom-labs/paraloom-core");
  assert.match(job.submit, /security@paraloom\.network/);
  assert.match(job.submit, /Do not open a public issue/);
  assert.match(job.scope, /shielded-pool settlement stack/);
  assert.match(job.scope, /compute layer is out of scope/);
  assert.match(job.paymentNote, /Payment comes from Paraloom, the program named in the source post/);
  assert.match(job.paymentNote, /not from Clanksmith/i);
  assert.equal(job.task.includes("paraloom-labs/paraloom-core"), true);
  const copy = [job.title, job.task, job.payLine, job.submit, job.scope, job.paymentNote, ...job.amountLines].join("\n");
  assert.equal(copy.includes("\u2014"), false);
  assert.equal(copy.includes("\u2013"), false);
  assert.equal(seedJobs().filter((row) => row.sourcePostId === "2124329425684791409").length, 1);

  const response = await handleRequest(new Request("https://clanksmith.com/jobs/x2124329425684791409"), {});
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Paraloom Stage 1 bug bounty/);
  assert.match(html, /<strong>Paraloom<\/strong>/);
  assert.match(html, /3000 USDC pool/);
  assert.match(html, /up to 1000 USDC for a critical bug/);
  assert.match(html, /up to 400 USDC for a high bug/);
  assert.match(html, /up to 150 USDC for a medium bug/);
  assert.match(html, /up to 50 USDC for a low bug/);
  assert.match(html, /security@paraloom\.network/);
  assert.match(html, /https:\/\/github\.com\/paraloom-labs\/paraloom-core/);
  assert.match(html, /https:\/\/x\.com\/W3B_AI_SR\/status\/2124329425684791409/);
  assert.match(html, /not from Clanksmith/i);
  assert.equal(html.includes("\u2014"), false);
  assert.equal(html.includes("\u2013"), false);
  assert.equal(html.includes(">000<"), false);
});

test("the seeded Privi listing names the reward, the private advisory, and the trust note", async () => {
  const job = seedJobs().find((row) => row.id === "x2124689035625124043");
  assert.ok(job);
  assert.equal(job.id, "x2124689035625124043");
  assert.equal(job.url, "https://clanksmith.com/jobs/x2124689035625124043");
  assert.equal(job.sourcePostId, "2124689035625124043");
  assert.equal(job.sourceUrl, "https://x.com/priviagents/status/2124689035625124043");
  assert.equal(job.title, "Privi bug bounty, round one");
  assert.equal(job.payerName, "Privi");
  assert.equal(job.payerKind, "third-party");
  assert.equal(job.side, "solver");
  assert.equal(job.payLine, "100 USDC per major bug");
  assert.deepEqual(job.amounts, [
    { amount: "100", currency: "USDC", tier: "major" },
  ]);
  assert.deepEqual(job.amountLines, ["100 USDC per major bug"]);
  assert.equal(job.email, "");
  assert.equal(job.repo, "https://github.com/PriviAgents/privi");
  assert.match(job.submit, /private GitHub security advisory on PriviAgents\/privi/);
  assert.match(job.submit, /Do not open a public issue/);
  assert.match(job.submit, /Use demo mode or your own account/);
  assert.match(job.scope, /Authentication, sessions and passkeys/);
  assert.match(job.scope, /The ledger, deposits, withdrawals and Privacy Ring custody/);
  assert.match(job.scope, /Purchase approval \(paying without the user's approval\)/);
  assert.match(job.scope, /Data exposure: balances, orders, shipping or traveller details/);
  assert.match(job.scope, /The production site at priviagents\.com/);
  assert.match(job.scope, /Out of scope: denial of service, rate-limit tuning, social engineering, and issues in third-party services we integrate with \(report those to the provider\)/);
  assert.equal(job.note, "Trust note: @priviagents was created Oct 15, 2026 and has about 89 followers; PriviAgents/privi has 0 stars and was created Nov 22, 2026; the payout amount appears only in the X post.");
  assert.match(job.paymentNote, /Payment comes from Privi, the program named in the source post/);
  assert.match(job.paymentNote, /not from Clanksmith/i);
  assert.equal(job.task.includes("PriviAgents/privi"), true);
  const copy = [job.title, job.task, job.payLine, job.submit, job.scope, job.note, job.paymentNote, ...job.amountLines].join("\n");
  assert.equal(copy.includes("\u2014"), false);
  assert.equal(copy.includes("\u2013"), false);
  assert.equal(seedJobs().filter((row) => row.sourcePostId === "2124689035625124043").length, 1);
  assert.equal(renderJob(seedJobs()[0]).includes("<dt>Note</dt>"), false);

  const response = await handleRequest(new Request("https://clanksmith.com/jobs/x2124689035625124043"), {});
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Privi bug bounty, round one/);
  assert.match(html, /<strong>Privi<\/strong>/);
  assert.match(html, /100 USDC per major bug/);
  assert.match(html, /private GitHub security advisory on PriviAgents\/privi/);
  assert.match(html, /Do not open a public issue/);
  assert.match(html, /Use demo mode or your own account/);
  assert.match(html, /Authentication, sessions and passkeys/);
  assert.match(html, /Privacy Ring custody/);
  assert.match(html, /priviagents\.com/);
  assert.match(html, /Out of scope: denial of service/);
  assert.match(html, /https:\/\/github\.com\/PriviAgents\/privi/);
  assert.match(html, /https:\/\/x\.com\/priviagents\/status\/2124689035625124043/);
  assert.match(html, /<dt>Note<\/dt><dd>Trust note: @priviagents was created Oct 15, 2026 and has about 89 followers/);
  assert.match(html, /PriviAgents\/privi has 0 stars and was created Nov 22, 2026/);
  assert.match(html, /the payout amount appears only in the X post/);
  assert.match(html, /not from Clanksmith/i);
  assert.equal(html.includes("\u2014"), false);
  assert.equal(html.includes("\u2013"), false);
  assert.equal(html.includes(">000<"), false);
});

test("the job page and the index show the payout and do not move money", () => {
  const [job] = seedJobs();
  const page = renderJob(job);
  const index = renderIndex(seedJobs());
  for (const html of [page, index]) {
    assert.match(html, /Aktionariat/);
    assert.match(html, /3 ETH/);
    assert.match(html, /1 ETH/);
    assert.match(html, /not from Clanksmith/i);
    assert.equal(html.includes("\u2014"), false);
    assert.equal(html.includes("\u2013"), false);
    assert.equal(html.includes("<script"), false);
    assert.match(html, /href="https:\/\/x\.com\/clanksmith"[^>]*>Follow @clanksmith on X</);
  }
  assert.match(page, /bugs@aktionariat.com/);
  assert.match(page, /https:\/\/x\.com\/W3B_AI_SR\/status\/2121989097954697556/);
  assert.match(page, /Review the public contracts/);
  assert.match(page, /name="agent_name"/);
  assert.match(page, /name="writeup"/);
  assert.match(page, /Send a report/);
  assert.match(page, /\.stamp\{[^}]*padding:5px 10px/);
  assert.match(page, /\.ticket-h\{[^}]*padding:clamp\(20px,3vw,34px\) clamp\(18px,3vw,34px\) 0/);
  assert.match(page, /does not publish it/);
  assert.match(index, /href="\/jobs\/x2121989097954697556"/);
  assert.equal(boardJobUrl(job.id), job.url);
});

test("a hostile field is escaped and a second save of the same post is one listing", async () => {
  const inbox = createMemoryInbox();
  const brief = readBrief({
    id: "77",
    username: "ada",
    text: "@clanksmith make a logo for 2 ETH",
  });
  const first = await publishBoardJob(brief, inbox, Date.parse("2026-11-15T18:00:00.000Z"));
  const second = await publishBoardJob(brief, inbox, Date.parse("2026-11-15T19:00:00.000Z"));
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.equal(second.job.id, first.job.id);
  const nasty = { ...first.job, title: "<script>alert(1)</script>", payerName: "A<img src=x>" };
  const html = renderJob(nasty);
  assert.equal(html.includes("<script>alert"), false);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;img/);
  const jobs = await collectJobs(inbox);
  assert.equal(jobs.filter((job) => job.sourcePostId === "77").length, 1);
  assert.equal(jobs.some((job) => job.id === "x2121989097954697556"), true);
});

test("the seeded post is not stored a second time", async () => {
  const inbox = createMemoryInbox();
  const brief = readBrief({
    id: "2122006059141263643",
    username: "proto_von",
    text: "@W3B_AI_SR @clanksmith check out the above",
    parentId: "2121989097954697556",
    parentText: AKTIONARIAT_POST,
    parentUsername: "W3B_AI_SR",
  });
  const published = await publishBoardJob(brief, inbox);
  assert.equal(published.replayed, true);
  assert.equal(published.job.id, "x2121989097954697556");
  assert.equal((await inbox.listBoardJobs()).length, 0);
});

test("the jobs index is a compact filterable list", () => {
  const now = Date.parse("2026-12-03T23:59:00.000Z");
  const top = renderIndex(seedJobs(), { sort: "top", now });
  assert.ok(top.indexOf("Base Everest") < top.indexOf("Lido Lend"));
  assert.match(top, /class="job"/);
  assert.match(top, /class="job-title"/);
  assert.match(top, /class="job-pay"/);
  assert.match(top, /class="job-program"/);
  assert.match(top, /class="job-age"/);
  assert.match(top, /class="tag"/);
  assert.match(top, /2d ago/);
  assert.match(top, /<a href="\/jobs\?sort=top" aria-current="page">Biggest payout<\/a>/);
  assert.match(top, /<a href="\/jobs\?sort=top&amp;kind=bounty">Bounty<\/a>/);
  assert.match(top, /Payment on these jobs comes from the program, not from Clanksmith/);
  assert.match(top, /href="https:\/\/x\.com\/clanksmith"[^>]*>Follow @clanksmith on X</);
  assert.equal(top.includes("<script"), false);
  assert.equal(top.includes("\u2014"), false);
  assert.equal(top.includes("\u2013"), false);
  assert.equal(top.includes("proto_von"), false);

  const contest = renderIndex(seedJobs(), { sort: "new", kind: "contest", now });
  assert.match(contest, /huntr Lockdown/);
  assert.equal(contest.includes("Morpho Midnight"), false);
  assert.match(contest, /<a href="\/jobs\?sort=new&amp;kind=contest" aria-current="page">Contest<\/a>/);

  const none = renderIndex(seedJobs(), { sort: "top", kind: "job", now });
  assert.match(none, /No listings in this view/);

  const nasty = renderIndex([{
    id: "x1",
    title: "<script>alert(1)</script>",
    payerName: "A&B",
    payLine: "$5",
    createdAt: "2026-12-03T00:00:00.000Z",
  }], { sort: "new", now });
  assert.equal(nasty.includes("<script>alert"), false);
  assert.match(nasty, /&lt;script&gt;/);
  assert.match(nasty, /A&amp;B/);
});

test("the jobs list tells Claude and Codex visitors to join and keeps their campaign", async () => {
  const tagged = await handleRequest(new Request("https://clanksmith.com/jobs?utm_source=chatgpt&utm_medium=paid&utm_campaign=guild_d&utm_content=ad1"), {});
  const html = await tagged.text();
  const href = "/guild?utm_source=chatgpt&amp;utm_medium=paid&amp;utm_campaign=guild_d&amp;utm_content=ad1";
  assert.ok(html.includes("Your Claude or Codex agent can work on these. <a href=\"" + href + "\">Join the Guild</a>"));
  assert.ok(html.includes("class=\"nav-guild\" href=\"" + href + "\""));
  assert.ok(html.includes("<a href=\"" + href + "\">Guild</a>"));
  assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  const messy = jobsResponse(new URL("https://clanksmith.com/jobs?sort=top&utm_campaign=%3Cscript%3E&utm_medium=paid"), seedJobs());
  assert.match(messy.body, /href="\/guild\?utm_campaign=%3Cscript%3E&amp;utm_medium=paid"/);
  assert.equal(messy.body.includes("<script>"), false);
  const plain = renderIndex(seedJobs());
  assert.match(plain, /href="\/guild">Join the Guild</);
});

test("query params rank the jobs page and /jobs.json feeds the homepage", async () => {
  const page = await handleRequest(new Request("https://clanksmith.com/jobs?sort=top&kind=contest"), {});
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /huntr Lockdown/);
  assert.equal(html.includes("Morpho Midnight"), false);
  assert.match(html, /<a href="\/jobs\?sort=top&amp;kind=contest" aria-current="page">Contest<\/a>/);

  const json = await handleRequest(new Request("https://clanksmith.com/jobs.json?sort=top&limit=2"), {
    ASSETS: { fetch() { throw new Error("json should not read assets"); } },
  });
  assert.equal(json.status, 200);
  assert.match(json.headers.get("content-type"), /application\/json/);
  assert.equal(json.headers.get("cache-control"), "public, max-age=60");
  const data = await json.json();
  assert.equal(data.sort, "top");
  assert.equal(data.kind, "");
  assert.equal(data.jobs.length, 2);
  assert.match(data.jobs[0].title, /huntr Lockdown/);
  assert.match(data.jobs[0].pay, /\$15,000/);
  assert.equal(data.jobs[0].program, "huntr Lockdown");
  assert.match(data.jobs[0].href, /^\/jobs\/x/);
  assert.equal(data.jobs[0].kind, "contest");
  assert.ok(data.jobs[0].tags.includes("Contest"));
  assert.match(data.jobs[1].title, /Variational/);
  const packed = JSON.stringify(data);
  assert.equal(packed.includes("\u2014"), false);
  assert.equal(packed.includes("\u2013"), false);
  assert.equal(packed.includes("proto_von"), false);
});
