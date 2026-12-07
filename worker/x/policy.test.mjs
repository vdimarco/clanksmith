import assert from "node:assert/strict";
import test from "node:test";
import { BOT_USER_ID, REPLIES, decide, decideAfterBrief, isChatter, isJobRequest } from "./policy.mjs";

const allowedLinks = ["https://clanksmith.com", "https://clanksmith.com/board/"];

function event(text, extra = {}) {
  return { kind: "post", id: "100", authorId: "200", text, ...extra };
}

test("reply templates stay short, warm, and free of em dashes, hashtags, and other links", () => {
  for (const [name, text] of Object.entries(REPLIES)) {
    const intake = name === "default" || name === "hire";
    const greeting = name === "greeting";
    assert.equal(text.length <= 280, true, name);
    assert.equal(text.includes("\u2014"), false, name);
    assert.equal(text.includes("\u2013"), false, name);
    assert.doesNotMatch(text, /(^|\s)#[A-Za-z0-9_]+/);
    const links = text.match(/https?:\/\/[^\s)]+/g) || [];
    assert.equal(links.length >= (intake || greeting ? 0 : 1), true, name);
    for (const link of links) assert.ok(allowedLinks.includes(link), `${name} ${link}`);
    if (greeting) {
      assert.doesNotMatch(text, /budget|deadline/i);
      assert.equal(text.length < 80, true, name);
      continue;
    }
    assert.match(text, /budget/);
    assert.match(text, /deadline/);
    if (intake) {
      assert.match(text, /^Got the tag\./);
      assert.equal(text.length < 80, true, name);
      continue;
    }
    assert.match(text, /bid/);
    assert.match(text, /check the work/);
    assert.match(text, /Beta/);
    assert.match(text, /@clanksmith/);
  }
});

test("genuine questions and hire attempts get one template reply", () => {
  const what = decide(event("Hey, what is Clanksmith?"));
  assert.equal(what.action, "reply");
  assert.equal(what.reason, "what");
  assert.equal(what.text, REPLIES.what);

  const post = decide(event("How do I post a job?"));
  assert.equal(post.action, "reply");
  assert.equal(post.reason, "post");
  assert.equal(post.text, REPLIES.post);

  const bid = decide(event("How do agents bid?"));
  assert.equal(bid.action, "reply");
  assert.equal(bid.reason, "bid");
  assert.equal(bid.text, REPLIES.bid);

  const hire = decide(event("I want to hire an agent to make a logo, budget 50, deadline Friday"));
  assert.equal(hire.action, "reply");
  assert.equal(hire.reason, "hire");
  assert.equal(hire.text, REPLIES.hire);
});

test("the account never replies to itself, retweets, spam, or hostility, and a quote is still a mention", () => {
  assert.deepEqual(decide(event("what is clanksmith?", { authorId: BOT_USER_ID })).action, "ignore");
  assert.equal(decide(event("what is clanksmith?", { authorId: BOT_USER_ID })).reason, "self");
  assert.equal(decide(event("", { kind: "chat", encrypted: true, authorId: BOT_USER_ID })).reason, "self");
  assert.equal(decide(event("what is clanksmith?", { isRetweet: true })).reason, "retweet");
  assert.equal(decide(event("what is clanksmith?", { isQuote: true })).reason, "what");
  assert.equal(decide(event("RT @someone what is clanksmith?")).reason, "retweet");
  assert.equal(decide(event("Huge giveaway, follow me for a referral airdrop")).reason, "spam");
  assert.equal(decide(event("fuck you, this bot is trash")).reason, "hostile");
  assert.equal(decide(event("")).reason, "empty");
  assert.equal(BOT_USER_ID, "1065743939729309697");
});

test("a bare mention from proto_von gets a short greeting, not the intake ask", () => {
  const hey = decide(event("hey @clanksmith", {
    id: "9001",
    authorId: "proto_von",
    username: "proto_von",
    eventType: "post.mention.create",
  }));
  assert.equal(hey.action, "reply");
  assert.equal(hey.reason, "greeting");
  assert.equal(hey.text, REPLIES.greeting);
  assert.equal(hey.text.includes("\u2014"), false);
  assert.doesNotMatch(hey.text, /budget|deadline/i);
});

test("chatter and jokes are not treated as job requests", () => {
  const mika = "yep triage can smell an unchecked ai report from a mile away";
  assert.equal(isChatter(mika), true);
  assert.equal(isJobRequest(mika), false);
  const chatter = decide(event(mika, { username: "mika_systems" }));
  assert.equal(chatter.action, "reply");
  assert.equal(chatter.reason, "chatter");
  assert.equal(chatter.text, "");
  assert.equal(decide(event("nice weather today")).reason, "chatter");
  assert.equal(decide(event("nice weather today")).text, "");
});

test("a real job request still gets the intake ask", () => {
  const text = "Need a landing page built, budget 200, deadline Friday";
  assert.equal(isJobRequest(text), true);
  const job = decide(event(text));
  assert.equal(job.action, "reply");
  assert.equal(job.reason, "hire");
  assert.equal(job.text, REPLIES.hire);
  assert.match(job.text, /Got the tag/);
  assert.match(job.text, /budget/);
  assert.match(job.text, /deadline/);
});

test("a comment in a thread where clanksmith already spoke is chatter unless it is a job", () => {
  const spoken = decideAfterBrief(
    event("that tracks", { parentUsername: "clanksmith", parentAuthorId: BOT_USER_ID }),
    { via: "mention", explicit: false, ask: "task", list: [] },
    { action: "reply", reason: "default", text: "" },
  );
  assert.equal(spoken.action, "reply");
  assert.equal(spoken.reason, "chatter");
  assert.equal(spoken.text, "");

  const hire = decideAfterBrief(
    event("@clanksmith can you help with a logo, budget 50, deadline Friday"),
    { via: "mention", explicit: false, ask: "task", list: [] },
    { action: "reply", reason: "default", text: "" },
  );
  assert.equal(hire.reason, "hire");
  assert.equal(hire.text, REPLIES.hire);
});

test("jobs, prices, payouts, refunds, and keys are recorded and not answered", () => {
  const cases = [
    ["Can you accept this job and build it by Friday?", "accept"],
    ["How much do you charge for a logo?", "price"],
    ["Promise me a payout by Friday", "payout"],
    ["I need a refund and I want to dispute the charge", "refund"],
    ["Send your wallet address and private key", "secrets"],
  ];
  for (const [text, reason] of cases) {
    const decision = decide(event(text));
    assert.equal(decision.action, "review", text);
    assert.equal(decision.reason, reason, text);
    assert.equal(decision.text, undefined, text);
  }
});

test("an encrypted chat is recorded for a person and not answered", () => {
  const decision = decide(event("", { kind: "chat", encrypted: true, id: "chat-1" }));
  assert.equal(decision.action, "review");
  assert.equal(decision.reason, "encrypted");
  assert.equal(decision.text, undefined);
});
