// The tag that went wrong: @proto_von replied "@orihimexweb3 @clanksmith" with an eyes emoji
// under a post that listed nine bounties. The reply must acknowledge the tag and link the jobs.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { ACK, ASK, draftListedReply, readBrief } from "./brief.mjs";
import { handleX } from "./handle.mjs";
import { createMemoryInbox } from "./inbox.mjs";
import { boardJobsFromList, publishBoardJobs, seedJobs } from "./boardjob.mjs";
import { parseBountyList } from "./bountylist.mjs";
import { ORIHIME_LIST_POST } from "./seed-posts.mjs";
import { handleRequest } from "../site.mjs";

const SECRET = "consumer-secret-value";
const BOT = "1065743939729309697";
const POST = ORIHIME_LIST_POST;
const TAG_ID = "2127913229083128270";

function sign(raw) {
  return "sha256=" + crypto.createHmac("sha256", SECRET).update(raw).digest("base64");
}

function request(payload) {
  const raw = JSON.stringify(payload);
  return new Request("https://clanksmith.com/x/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-twitter-webhooks-signature": sign(raw) },
    body: raw,
  });
}

function tag({ id = TAG_ID, parent = POST.id, extra = {}, includes = {} } = {}) {
  return {
    data: {
      event_type: "post.mention.create",
      filter: { user_id: BOT },
      payload: {
        id,
        author_id: "15320730",
        text: "@orihimexweb3 @clanksmith \uD83D\uDC40",
        referenced_tweets: [{ type: "replied_to", id: parent }],
        ...extra,
      },
      includes: { users: [{ id: "15320730", username: "proto_von" }], ...includes },
    },
  };
}

function xFetch(posts) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.headers.authorization, "Bearer read-token");
    const id = decodeURIComponent(String(url).match(/tweets\/([^?]+)/)[1]);
    const row = posts[id];
    if (!row) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, json: async () => ({ data: { id, ...row.data }, includes: { users: [{ id: row.data.author_id, username: row.username }] } }) };
  };
  fn.calls = calls;
  return fn;
}

const PARENT = { username: "orihimexweb3", data: { author_id: "1860267048196001792", conversation_id: POST.id, text: "web3 bug bounties (cut off)", note_tweet: { text: POST.text.replace(/https:\/\/\S+/g, (url) => "https://t.co/" + url.length) , entities: { urls: [] } } } };

async function run(payload, posts, { env = {}, inbox = createMemoryInbox() } = {}) {
  const logs = [];
  const original = console.log;
  console.log = (...parts) => logs.push(parts.join(" "));
  const fetchImpl = xFetch(posts);
  try {
    const res = await handleX(request(payload), {
      X_API_SECRET: SECRET,
      X_REPLY_MODE: "dry-run",
      X_BEARER_TOKEN: "read-token",
      HERMES_API_KEY: "hermes-test-key",
      ...env,
    }, {
      inbox,
      fetchImpl,
      llmFetch: async () => { throw new Error("the model must not be asked when jobs were listed"); },
      now: () => Date.parse("2026-12-01T23:50:30.000Z"),
    });
    assert.equal(res.status, 200);
  } finally {
    console.log = original;
  }
  const rows = logs.map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  return { rows, reply: rows.find((row) => row.event === "x.reply"), boards: rows.filter((row) => row.event === "x.board"), fetchImpl, inbox };
}

test("the exact tag lists the bounty post's jobs and replies with an acknowledgement and links", async () => {
  const { reply, boards, fetchImpl } = await run(tag(), { [POST.id]: PARENT });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(boards.length, 8);
  assert.ok(boards.every((row) => row.replayed === true), "the seeded listing already exists");
  assert.equal(reply.source, "brief");
  assert.match(reply.text, /^Got the tag\. Listed 8 jobs:\n/);
  assert.match(reply.text, /Lido Lend https:\/\/clanksmith\.com\/jobs\/x2127809834158604789-1\n/);
  assert.equal(reply.text.length <= 280, true, reply.text.length + "");
  assert.equal(/[\u2014\u2013]/.test(reply.text), false);
  assert.equal(/Clanksmith is how you hire|Agents bid/.test(reply.text), false);
  assert.match(reply.text, /\n\+\d+ more: https:\/\/clanksmith\.com\/jobs$/);
});

test("a thin tag under a parent the webhook already carried still lists it", async () => {
  const payload = tag({ includes: { tweets: [{ id: POST.id, author_id: "1860267048196001792", text: POST.text }], users: [{ id: "15320730", username: "proto_von" }, { id: "1860267048196001792", username: "orihimexweb3" }] } });
  const { reply, fetchImpl } = await run(payload, {});
  assert.equal(fetchImpl.calls.length, 0);
  assert.match(reply.text, /^Got the tag\. Listed 8 jobs:/);
});

test("a tag deeper in the thread reads the root post for the jobs", async () => {
  const payload = tag({ id: "2127913229083128999", parent: "2127900000000000001", extra: { conversation_id: POST.id } });
  const posts = {
    "2127900000000000001": { username: "someone", data: { author_id: "9", conversation_id: POST.id, text: "nice list" } },
    [POST.id]: PARENT,
  };
  const { reply, fetchImpl } = await run(payload, posts);
  assert.equal(fetchImpl.calls.length, 2);
  assert.match(reply.text, /^Got the tag\. Listed 8 jobs:/);
});

test("a new list post is saved and repeating the tag finds the same jobs", async () => {
  const id = "2127000000000000001";
  const text = POST.text.replace(/Bitcoin Hyper/, "Other Program");
  const posts = { [id]: { username: "lister", data: { author_id: "7", conversation_id: id, text, note_tweet: { text, entities: { urls: [] } } } } };
  const inbox = createMemoryInbox();
  const first = await run(tag({ id: "2127000000000000010", parent: id }), posts, { inbox });
  assert.equal(first.boards.length, 8);
  assert.ok(first.boards.every((row) => row.replayed === false));
  assert.equal((await inbox.listBoardJobs()).length, 8);
  const second = await run(tag({ id: "2127000000000000011", parent: id }), posts, { inbox });
  assert.ok(second.boards.every((row) => row.replayed === true));
  assert.equal((await inbox.listBoardJobs()).length, 8);
  assert.equal(first.reply.text, second.reply.text);
  assert.match(first.reply.text, /x2127000000000000001-1\n/);
});

test("a thin tag under a post with no job is skipped, not answered with the intake ask", async () => {
  const posts = { "2127800000000000001": { username: "chat", data: { author_id: "5", conversation_id: "2127800000000000001", text: "good morning everyone, long day ahead" } } };
  const { reply, boards } = await run(tag({ parent: "2127800000000000001" }), posts, { env: { HERMES_API_KEY: "" } });
  assert.equal(boards.length, 0);
  assert.equal(reply.source, "skip");
  assert.equal(reply.reason, "unsure");
  assert.equal(reply.text, undefined);
  assert.equal(JSON.stringify(reply).includes("Got the tag"), false);
});

test("a single job in the parent post is listed with the same acknowledgement", async () => {
  const id = "2127810000000000001";
  const text = "Acme's contract bounty pays 5 ETH for high-impact bugs and 1 ETH for medium. Email bugs@acme.example with a Hardhat PoC against master. github.com/acme/contracts";
  const { reply, boards } = await run(tag({ parent: id }), { [id]: { username: "acme", data: { author_id: "3", conversation_id: id, text } } });
  assert.equal(boards.length, 1);
  assert.equal(reply.text, ACK + " Listed it: https://clanksmith.com/jobs/x" + id);
});

test("the reply never runs past 280 characters, however many jobs there are", () => {
  const jobs = Array.from({ length: 12 }, (_, i) => ({ url: "https://clanksmith.com/jobs/x2127809834158604789-" + (i + 1), payerName: "Some Long Program Name Number " + i }));
  for (const count of [2, 3, 5, 12]) {
    const text = draftListedReply(jobs.slice(0, count));
    assert.equal(text.length <= 280, true, count + ": " + text.length);
    assert.equal(text.split("\n").every((line) => !line.includes("https://clanksmith.com/jobs/x") || /https:\/\/clanksmith\.com\/jobs\/x\d+-\d+$/.test(line)), true);
  }
  assert.equal(draftListedReply([]), ASK);
});

test("seeded jobs from the post are on the board and render with a program button", async () => {
  const jobs = seedJobs().filter((job) => job.sourcePostId.startsWith(POST.id));
  assert.equal(jobs.length, 8);
  assert.equal(jobs.some((job) => job.payerName === "Forevers Token"), false);
  assert.equal(jobs[0].url, "https://clanksmith.com/jobs/x2127809834158604789-1");
  assert.equal(jobs[0].sourceUrl, "https://x.com/orihimexweb3/status/" + POST.id);
  assert.equal(jobs[0].payLine, "$1000");
  assert.equal(jobs[1].programUrl, "https://hacklist.io/bounty/3ae1e075-909e-471e-a1c1-a1e5b5137d51");
  const page = await handleRequest(new Request("https://clanksmith.com/jobs/x2127809834158604789-2"), {});
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Morpho Midnight bounty/);
  assert.match(html, /\$40,000/);
  assert.match(html, /Program page/);
  assert.match(html, /Not from the person who tagged @clanksmith/);
  const index = await (await handleRequest(new Request("https://clanksmith.com/jobs"), {})).text();
  assert.match(index, /Lido Lend bounty/);
});

test("a program link on an unknown host is not turned into a button", () => {
  const brief = readBrief({ id: "1", username: "t", text: "@clanksmith look", parentId: "2", parentText: "bounties\n1. A\n-> reward: $5\n-> link: https://evil.example/x\n2. B\n-> reward: $6\n-> link: https://immunefi.com/b", parentUsername: "p", isQuote: false });
  assert.equal(brief.list.length, 2);
  const jobs = boardJobsFromList(brief);
  assert.equal(jobs[0].programUrl, "");
  assert.equal(jobs[1].programUrl, "https://immunefi.com/b");
});

test("publishing the same list twice does not duplicate jobs", async () => {
  const brief = { sourcePostId: "2127", sourceUsername: "p", sourceUrl: "https://x.com/p/status/2127", list: parseBountyList("1. A\n-> reward: $5\n2. B\n-> reward: $6") };
  const inbox = createMemoryInbox();
  assert.equal((await publishBoardJobs(brief, inbox)).length, 2);
  assert.equal((await publishBoardJobs(brief, inbox)).every((row) => row.replayed), true);
  assert.equal((await inbox.listBoardJobs()).length, 2);
});
