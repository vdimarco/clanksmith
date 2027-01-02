import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryInbox, DAILY_POST_LIMIT } from "./inbox.mjs";
import { handleOutboundPost, MAX_POSTS_PER_CALL } from "./post.mjs";
import { handleRequest } from "../site.mjs";
import { BOT_USER_ID } from "./policy.mjs";

const REVIEW = "review-token-value";
const USER = "user-token-value";
const BLOCKED = "only reply where mentioned / not visible";

function env(extra = {}) {
  return { X_REVIEW_TOKEN: REVIEW, X_BOT_USERNAME: "clanksmith", ...extra };
}

function request(body, { auth = REVIEW, method = "POST" } = {}) {
  const headers = { "content-type": "application/json" };
  if (auth != null) headers.authorization = "Bearer " + auth;
  return new Request("https://clanksmith.com/x/post", {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function xFetch({ user = { id: BOT_USER_ID, username: "clanksmith" }, onTweet } = {}) {
  const calls = [];
  let n = 0;
  const fn = async (url, opts = {}) => {
    const entry = {
      url: String(url),
      method: opts.method || "GET",
      authorization: opts.headers?.authorization || "",
      body: opts.body ? JSON.parse(opts.body) : null,
    };
    calls.push(entry);
    if (entry.url.includes("/users/me")) {
      if (!user) return { ok: false, status: 403, json: async () => ({}) };
      if (typeof user === "function") return user(entry);
      return { ok: true, status: 200, json: async () => ({ data: user }) };
    }
    if (onTweet) return onTweet(entry, calls);
    n += 1;
    return { ok: true, status: 201, json: async () => ({ data: { id: String(8000 + n) } }) };
  };
  fn.calls = calls;
  fn.tweets = () => calls.filter((entry) => entry.url.includes("/2/tweets"));
  return fn;
}

function quiet(run) {
  const logs = [];
  const original = console.log;
  console.log = (...parts) => logs.push(parts.join(" "));
  return Promise.resolve()
    .then(run)
    .finally(() => { console.log = original; })
    .then((value) => ({ value, logs }));
}

async function post(body, extras = {}) {
  const inbox = extras.inbox || createMemoryInbox();
  const fetchImpl = extras.fetchImpl || xFetch(extras.fetch);
  const { value, logs } = await quiet(() => handleOutboundPost(request(body, extras.request), env(extras.env), {
    inbox,
    fetchImpl,
    tokenProvider: extras.tokenProvider || (async () => USER),
    now: extras.now || (() => Date.parse("2026-12-02T12:00:00.000Z")),
  }));
  const payload = await value.json();
  return { status: value.status, payload, logs, fetchImpl, inbox };
}

test("a missing or wrong bearer is rejected and X is not called", async () => {
  const missing = await post({ text: "hello there" }, { request: { auth: null }, tokenProvider: async () => { throw new Error("no"); } });
  assert.equal(missing.status, 401);
  assert.equal(missing.payload.error, "unauthorized");
  assert.equal(missing.fetchImpl.calls.length, 0);

  const wrong = await post({ text: "hello there" }, { request: { auth: "not-the-token" } });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.fetchImpl.calls.length, 0);

  const closed = await post({ text: "hello there" }, { env: { X_REVIEW_TOKEN: "" } });
  assert.equal(closed.status, 404);
  assert.equal(closed.fetchImpl.calls.length, 0);
});

test("posts only when the OAuth user is @clanksmith", async () => {
  const other = await post({ text: "hello from the queue" }, {
    fetch: { user: { id: "999", username: "someone" } },
  });
  assert.equal(other.status, 403);
  assert.equal(other.payload.error, "not clanksmith");
  assert.equal(other.fetchImpl.tweets().length, 0);

  const wrongId = await post({ text: "hello from the queue" }, {
    fetch: { user: { id: "999", username: "clanksmith" } },
  });
  assert.equal(wrongId.status, 403);
  assert.equal(wrongId.fetchImpl.tweets().length, 0);

  const named = await post({ text: "hello from the queue" }, { env: { X_BOT_USERNAME: "proto_von" } });
  assert.equal(named.status, 403);
  assert.equal(named.fetchImpl.calls.length, 0);

  const ok = await post({ text: "hello from the queue", quote_tweet_id: "2127809834158604789", kind: "note", arm: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.payload.ok, true);
  assert.equal(ok.payload.id, "8001");
  assert.equal(ok.payload.url, "https://x.com/i/status/8001");
  const tweet = ok.fetchImpl.tweets()[0];
  assert.equal(tweet.authorization, "Bearer " + USER);
  assert.equal(tweet.body.quote_tweet_id, "2127809834158604789");
  assert.equal(tweet.body.reply, undefined);
  assert.match(ok.logs.join("\n"), /"kind":"note"/);
  assert.match(ok.logs.join("\n"), /"arm":true/);
  assert.equal(JSON.stringify(ok.logs).includes(REVIEW), false);
  assert.equal(JSON.stringify(ok.logs).includes(USER), false);
});

test("the same dedupe key or the same text is not posted twice", async () => {
  const inbox = createMemoryInbox();
  const fetchImpl = xFetch();
  const first = await post({ text: "first wording", dedupe_key: "open-for-work" }, { inbox, fetchImpl });
  const second = await post({ text: "different wording", dedupe_key: "open-for-work" }, { inbox, fetchImpl });
  assert.equal(first.payload.ok, true);
  assert.equal(second.payload.ok, true);
  assert.equal(second.payload.replayed, true);
  assert.equal(second.payload.id, first.payload.id);
  assert.equal(second.payload.url, first.payload.url);
  assert.equal(fetchImpl.tweets().length, 1);

  const hashed = xFetch();
  const inbox2 = createMemoryInbox();
  const a = await post({ text: "same words again" }, { inbox: inbox2, fetchImpl: hashed });
  const b = await post({ text: "same words again" }, { inbox: inbox2, fetchImpl: hashed });
  assert.equal(b.payload.replayed, true);
  assert.equal(b.payload.id, a.payload.id);
  assert.equal(hashed.tweets().length, 1);
});

test("the rolling day stops at 30 posts and allows another after the window", async () => {
  assert.equal(DAILY_POST_LIMIT, 30);
  assert.equal(MAX_POSTS_PER_CALL, 8);
  const inbox = createMemoryInbox();
  const fetchImpl = xFetch();
  let now = Date.parse("2026-12-02T12:00:00.000Z");
  for (let i = 0; i < DAILY_POST_LIMIT; i++) {
    const row = await post({ text: "slot " + i, dedupe_key: "slot-" + i }, { inbox, fetchImpl, now: () => now });
    assert.equal(row.payload.ok, true, String(i));
  }
  const blocked = await post({ text: "one more", dedupe_key: "overflow" }, { inbox, fetchImpl, now: () => now });
  assert.equal(blocked.payload.ok, false);
  assert.equal(blocked.payload.error, "rate");
  assert.equal(fetchImpl.tweets().length, DAILY_POST_LIMIT);

  now += 24 * 60 * 60 * 1000 + 1000;
  const later = await post({ text: "next day", dedupe_key: "next-day" }, { inbox, fetchImpl, now: () => now });
  assert.equal(later.payload.ok, true);
  assert.equal(fetchImpl.tweets().length, DAILY_POST_LIMIT + 1);
});

const SUMMON = {
  ok: false,
  status: 403,
  json: async () => ({
    title: "Forbidden",
    detail: "You can only reply to or quote posts where you are mentioned or are the author.",
    type: "https://api.x.com/2/problems/not-authorized-for-resource",
    status: 403,
  }),
};

const LEAD_URL = "https://x.com/i/status/2129739150941413610";
const LEAD_FALLBACK = "HyperEVM bounty. Critical is up to $150k. " + LEAD_URL;

test("a refused reply quotes the post, then posts the fallback without the status URL", async () => {
  const quoteOk = xFetch({
    onTweet: (entry) => {
      if (entry.body.reply) return SUMMON;
      if (entry.body.quote_tweet_id) {
        return { ok: true, status: 201, json: async () => ({ data: { id: "5151" } }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    },
  });
  const quoted = await post({
    text: "replying to the bounty",
    reply_to_id: "2129739150941413610",
    fallback_text: LEAD_FALLBACK,
    kind: "job-lead",
  }, { fetchImpl: quoteOk });
  assert.equal(quoted.payload.ok, true);
  assert.equal(quoted.payload.id, "5151");
  assert.equal(quoteOk.tweets().length, 2);
  const quote = quoteOk.tweets()[1].body;
  assert.equal(quote.quote_tweet_id, "2129739150941413610");
  assert.equal(quote.reply, undefined);
  assert.equal(quote.text.includes("x.com"), false);
  assert.match(quote.text, /HyperEVM bounty/);

  const plainOk = xFetch({
    onTweet: (entry) => {
      if (entry.body.reply || entry.body.quote_tweet_id) return SUMMON;
      return { ok: true, status: 201, json: async () => ({ data: { id: "4242" } }) };
    },
  });
  const posted = await post({
    text: "replying to the bounty",
    reply_to_id: "2129739150941413610",
    fallback_text: "Same lead. https://twitter.com/shelleymaeph/status/2129739150941413610",
  }, { fetchImpl: plainOk });
  assert.equal(posted.payload.ok, true);
  assert.equal(posted.payload.id, "4242");
  assert.equal(posted.payload.url, "https://x.com/i/status/4242");
  assert.equal(plainOk.tweets().length, 3);
  const last = plainOk.tweets()[2].body;
  assert.equal(last.reply, undefined);
  assert.equal(last.quote_tweet_id, undefined);
  assert.equal(last.text, "Same lead.");
});

test("a not-visible reply still reaches plain fallback text", async () => {
  const blocked = {
    ok: false,
    status: 403,
    json: async () => ({ detail: "You are not allowed to reply to this Tweet because it is not visible", status: 403 }),
  };
  const fetchImpl = xFetch({
    onTweet: (entry) => {
      if (entry.body.reply || entry.body.quote_tweet_id) return blocked;
      return { ok: true, status: 201, json: async () => ({ data: { id: "4242" } }) };
    },
  });
  const posted = await post({
    text: "replying to the mention",
    reply_to_id: "2128196652913627486",
    fallback_text: "Posted on its own.",
  }, { fetchImpl });
  assert.equal(posted.payload.ok, true);
  assert.equal(posted.payload.id, "4242");
  assert.equal(fetchImpl.tweets()[2].body.text, "Posted on its own.");
  assert.equal(fetchImpl.tweets()[2].body.quote_tweet_id, undefined);
});

test("a refused reply with no usable fallback returns the X error body", async () => {
  const bare = xFetch({ onTweet: () => SUMMON });
  const missed = await post({ text: "replying anyway", reply_to_id: "2128196652913627486" }, { fetchImpl: bare });
  assert.equal(missed.payload.ok, false);
  assert.match(missed.payload.error, /X API 403: You can only reply to or quote posts where you are mentioned or are the author/);
  assert.match(missed.payload.error, /not-authorized-for-resource/);
  assert.equal(bare.tweets().length, 1);

  const onlyUrl = xFetch({ onTweet: () => SUMMON });
  const dropped = await post({
    text: "replying",
    reply_to_id: "2129739150941413610",
    fallback_text: LEAD_URL,
  }, { fetchImpl: onlyUrl });
  assert.equal(dropped.payload.ok, false);
  assert.match(dropped.payload.error, /mentioned or are the author/);
  assert.equal(onlyUrl.tweets().length, 1);
});

test("other X 403s keep the detail, skip fallback, and do not echo secrets", async () => {
  const duplicate = xFetch({
    onTweet: () => ({
      ok: false,
      status: 403,
      json: async () => ({
        detail: "You are not allowed to create a Tweet with duplicate content.",
        title: "Forbidden",
        type: "about:blank",
        status: 403,
        access_token: "super-secret-access-token-value-should-never-leak",
      }),
    }),
  });
  const dup = await post({
    text: "not a visibility error " + LEAD_URL,
    reply_to_id: "2128196652913627486",
    fallback_text: "should not post",
  }, { fetchImpl: duplicate });
  assert.equal(dup.payload.ok, false);
  assert.match(dup.payload.error, /X API 403: You are not allowed to create a Tweet with duplicate content/);
  assert.equal(dup.payload.error.includes("super-secret"), false);
  assert.equal(dup.payload.error.includes("access_token"), false);
  assert.equal(duplicate.tweets().length, 1);
  assert.equal(JSON.stringify(dup.logs).includes("super-secret"), false);

  const standalone = xFetch({
    onTweet: () => ({
      ok: false,
      status: 403,
      json: async () => ({ detail: "You are not allowed to create a Tweet with duplicate content.", status: 403 }),
    }),
  });
  const again = await post({
    text: "already said " + LEAD_URL,
    dedupe_key: "dup-standalone",
  }, { fetchImpl: standalone });
  assert.equal(again.payload.ok, false);
  assert.match(again.payload.error, /duplicate content/);
  assert.equal(standalone.tweets().length, 1);
});

test("a standalone status link that X rejects is posted again without that link", async () => {
  const fetchImpl = xFetch({
    onTweet: (entry) => {
      if (entry.body.text.includes("x.com/i/status") || entry.body.text.includes("twitter.com/")) return SUMMON;
      return { ok: true, status: 201, json: async () => ({ data: { id: "6060" } }) };
    },
  });
  const row = await post({
    text: LEAD_FALLBACK,
    kind: "job-lead",
    dedupe_key: "lead-2129739150941413610-standalone",
  }, { fetchImpl });
  assert.equal(row.payload.ok, true);
  assert.equal(row.payload.id, "6060");
  assert.equal(fetchImpl.tweets().length, 2);
  assert.equal(fetchImpl.tweets()[1].body.quote_tweet_id, undefined);
  assert.equal(fetchImpl.tweets()[1].body.text, "HyperEVM bounty. Critical is up to $150k.");
});

const PLAIN_LEAD = "Open bug bounty: an on-chain options protocol on HyperEVM and Ethereum, listed at $150,000 (Critical $50K to $150K, High up to $50K, Low $1K). Fits security researchers who know options and DeFi. Check the official program page first.";

const CASHTAG = {
  ok: false,
  status: 403,
  headers: { get: (name) => (String(name).toLowerCase() === "x-transaction-id" ? "abc123transaction" : "") },
  json: async () => ({
    title: "Authorization Error",
    detail: "Posts are limited to a maximum of one cashtag ($SYMBOL). Please remove additional cashtags and try again.",
    type: "https://api.x.com/2/problems/not-authorized-for-resource",
    status: 403,
  }),
};

test("a plain post X rejects for extra cashtags is sent again without the dollar signs", async () => {
  const fetchImpl = xFetch({
    onTweet: (entry) => {
      if (entry.body.text.includes("$")) return CASHTAG;
      return { ok: true, status: 201, json: async () => ({ data: { id: "7070" } }) };
    },
  });
  const row = await post({
    text: PLAIN_LEAD,
    kind: "job-lead",
    dedupe_key: "lead-2129739150941413610-plain",
  }, { fetchImpl });
  assert.equal(row.payload.ok, true);
  assert.equal(row.payload.id, "7070");
  assert.equal(fetchImpl.tweets().length, 2);
  assert.equal(fetchImpl.tweets()[0].body.text, PLAIN_LEAD);
  assert.equal(fetchImpl.tweets()[1].body.text.includes("$"), false);
  assert.match(fetchImpl.tweets()[1].body.text, /150,000/);
  assert.match(fetchImpl.tweets()[1].body.text, /50K/);
  assert.equal(fetchImpl.tweets()[1].body.reply, undefined);
  assert.equal(fetchImpl.tweets()[1].body.quote_tweet_id, undefined);
});

test("a cashtag refusal that still fails returns X's sentence and the transaction id", async () => {
  const fetchImpl = xFetch({ onTweet: () => CASHTAG });
  const row = await post({ text: "Two tags $50K and $150K.", dedupe_key: "cashtag-fail" }, { fetchImpl });
  assert.equal(row.payload.ok, false);
  assert.match(row.payload.error, /X API 403: Posts are limited to a maximum of one cashtag \(\$SYMBOL\)\. Please remove additional cashtags and try again\./);
  assert.match(row.payload.error, /x-transaction-id abc123transaction/);
  assert.equal(fetchImpl.tweets().length, 2);
  assert.equal(fetchImpl.tweets()[1].body.text, "Two tags 50K and 150K.");
  assert.equal(JSON.stringify(row.logs).includes("abc123transaction"), true);
});

test("an account write restriction is named in the error after the plain post fails", async () => {
  const restricted = {
    ok: false,
    status: 403,
    json: async () => ({
      title: "Forbidden",
      detail: "Your account is not permitted to access this feature.",
      type: "about:blank",
      status: 403,
    }),
  };
  const fetchImpl = xFetch({
    onTweet: (entry) => (entry.body.reply ? SUMMON : restricted),
  });
  const row = await post({
    text: "replying",
    reply_to_id: "2129739150941413610",
    fallback_text: LEAD_FALLBACK,
  }, { fetchImpl });
  assert.equal(row.payload.ok, false);
  assert.match(row.payload.error, /X API 403: Your account is not permitted to access this feature/);
  assert.equal(row.payload.error.includes(BLOCKED), false);
  assert.equal(fetchImpl.tweets().length, 3);
  assert.equal(fetchImpl.tweets()[1].body.quote_tweet_id, "2129739150941413610");
  assert.equal(fetchImpl.tweets()[2].body.text.includes("x.com"), false);
});

test("more than 8 posts, a dash, and an overlong post never reach X", async () => {
  const tooMany = await post(Array.from({ length: 9 }, (_, i) => ({ text: "n " + i })));
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.payload.error, "too many");
  assert.equal(tooMany.fetchImpl.calls.length, 0);

  const dash = await post({ text: "hello " + String.fromCharCode(0x2014) + " there" });
  assert.equal(dash.status, 200);
  assert.equal(dash.payload.ok, false);
  assert.equal(dash.payload.error, "dash");
  assert.equal(dash.fetchImpl.calls.length, 0);

  const long = await post({ text: "x".repeat(281) });
  assert.equal(long.payload.error, "length");
  assert.equal(long.fetchImpl.calls.length, 0);
});

test("the worker route posts and does not serve the path as an asset", async () => {
  let assets = 0;
  const fetchImpl = xFetch();
  const inbox = createMemoryInbox();
  const response = await handleRequest(request([{ text: "from the route", dedupe_key: "route-1" }]), {
    ...env(),
    ASSETS: { fetch() { assets += 1; return new Response("asset"); } },
  }, {
    inbox,
    fetchImpl,
    tokenProvider: async () => USER,
    now: () => Date.parse("2026-12-02T15:00:00.000Z"),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(Array.isArray(body), true);
  assert.equal(body[0].ok, true);
  assert.equal(body[0].url, "https://x.com/i/status/8001");
  assert.equal(assets, 0);
  assert.equal(fetchImpl.tweets().length, 1);
});

test("a 401 on users/me refreshes the user token once", async () => {
  const tokens = [];
  const fetchImpl = xFetch({
    user: (entry) => {
      const token = entry.authorization.slice("Bearer ".length);
      tokens.push(token);
      if (token === USER) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ data: { id: BOT_USER_ID, username: "clanksmith" } }) };
    },
  });
  let forced = 0;
  const row = await post({ text: "after a refresh", dedupe_key: "refresh-1" }, {
    fetchImpl,
    tokenProvider: async (opts = {}) => {
      if (opts.force) {
        forced += 1;
        assert.equal(opts.unacceptable, USER);
        return "user-token-refreshed";
      }
      return USER;
    },
  });
  assert.equal(row.payload.ok, true);
  assert.equal(forced, 1);
  assert.equal(fetchImpl.tweets()[0].authorization, "Bearer user-token-refreshed");
  assert.equal(JSON.stringify(row.logs).includes("user-token-refreshed"), false);
});

test("the default fetch is not called with the session as this", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = function strict(url, opts = {}) {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    const target = String(url);
    if (target.includes("/users/me")) {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ data: { id: BOT_USER_ID, username: "clanksmith" } }) });
    }
    return Promise.resolve({ ok: true, status: 201, json: async () => ({ data: { id: "9001" } }) });
  };
  try {
    const inbox = createMemoryInbox();
    const { value } = await quiet(() => handleOutboundPost(request({ text: "default fetch", dedupe_key: "bind-1" }), env(), {
      inbox,
      tokenProvider: async () => USER,
      now: () => Date.parse("2026-12-02T12:00:00.000Z"),
    }));
    const payload = await value.json();
    assert.equal(value.status, 200);
    assert.equal(payload.ok, true);
  } finally {
    globalThis.fetch = original;
  }
});

test("pay27 publishes 16 originals once, snapshots metrics and exposes only links", async () => {
  const { campaign, runCampaign } = await import("./campaign.mjs");
  const inbox = createMemoryInbox();
  const records = {};
  inbox.campaignRecord = async opts => {
    if (!opts) return records;
    const key = "campaign:pay27:" + opts.slot;
    if (opts.claim && records[key]) return false;
    records[key] = opts.record;
    return true;
  };
  inbox.accessToken = async () => USER;
  const x = xFetch();
  const events = [];
  let now;
  const deps = { inbox, now: () => now, fetchImpl: async (url, options) => {
    if (url.includes("posthog.com")) {
      assert.ok(!options.headers.authorization);
      events.push(JSON.parse(options.body));
      return Response.json({});
    }
    if (url.includes("?tweet.fields")) return Response.json({data:{author_id:BOT_USER_ID,public_metrics:{impression_count:32,reply_count:0}}});
    return x(url, options);
  }};
  const settings = env({POSTHOG_REGION:"us", POSTHOG_PROJECT_TOKEN:"phc_Test"});
  now = campaign[0].at;
  await runCampaign({...settings,X_CAMPAIGN_PAUSED:"true"}, now, deps);
  assert.equal(x.calls.length, 0);
  for (now -= 3600000; now <= campaign[0].at + 31*86400000; now += 1800000) {
    await runCampaign(settings, now, deps);
    await runCampaign(settings, now, deps);
  }
  const replies = x.tweets().filter(t => t.body.reply);
  assert.equal(x.tweets().length,19);
  assert.equal(new Set(x.tweets().map(t => t.body.text)).size,19);
  // Each verdict answers our own question, and only the verdict carries the link.
  assert.deepEqual(replies.map(t => t.body.reply.in_reply_to_tweet_id),
    ["05","09","13"].map(slot => records["campaign:pay27:" + slot].id));
  assert.deepEqual(replies.map(t => t.body.text), campaign.filter(r => r.verdict).map(r => r.verdict));
  for (const r of campaign) {
    assert.ok(r.text.length <= 280 && (r.verdict || "").length <= 280, r.slot);
    if (r.verdict) assert.ok(!r.text.includes("https://") && r.verdict.includes("utm_content=" + r.slot + "#onchain"));
  }
  assert.match(x.tweets()[0].body.text,/Would You Pay This Agent\? #1/);
  assert.equal(events.length,51);
  assert.equal(events.filter(e => e.event === "x_campaign_verdict_published").length,3);
  assert.deepEqual([...new Set(events.filter(e => e.properties.format === "two_step").map(e => e.properties.utm_content))],["05","09","13"]);
  const early = events.filter(e => e.event === "x_campaign_90m");
  assert.equal(early.length,16);
  assert.ok(early.every(e => e.properties.age_seconds === 5400 && e.properties.reply_count === 0 &&
    e.properties.impression_count === 32 && !("like_count" in e.properties)));
  assert.ok(Object.values(records).filter(r => r.id).every(r => r.early.metrics.age_seconds === 5400 &&
    r.metrics.age_seconds === 172800));
  assert.equal(events.filter(e => e.event === "x_campaign_48h" && e.properties.impression_count === 32).length,16);
  const response = await handleRequest(new Request("https://clanksmith.com/x/campaign.json"), settings, deps);
  const {posts} = await response.json();
  assert.equal(posts.length,16);
  assert.deepEqual(Object.keys(posts[0]),["scheduled","url"]);
});

test("a verdict retries only a clear refusal and its reply is not counted as audience", async () => {
  const { campaign, runCampaign, publicCounters } = await import("./campaign.mjs");
  const row = campaign.find(r => r.slot === "05");
  const run = async (failure, metricsFail) => {
    const inbox = createMemoryInbox(), records = {}, sent = [];
    inbox.campaignRecord = async opts => {
      if (!opts) return records;
      const key = "campaign:pay27:" + opts.slot;
      if (opts.claim && records[key]) return false;
      records[key] = opts.record;
      return true;
    };
    inbox.accessToken = async () => USER;
    const x = xFetch();
    let now, failures = 1;
    const deps = { inbox, now: () => now, fetchImpl: async (url, options) => {
      if (url.includes("?tweet.fields")) {
        const isReply = url.includes("/" + records["campaign:pay27:05:verdict:1"]?.reply_id + "?");
        if (isReply && metricsFail) throw new Error("offline");
        return Response.json({data:{author_id:BOT_USER_ID,public_metrics:{impression_count:isReply ? 7 : 32,reply_count:3}}});
      }
      const body = options?.method === "POST" ? JSON.parse(options.body) : {};
      if (body.reply) {
        sent.push(now);
        if (failures-- > 0) return failure();
      }
      return x(url, options);
    }};
    for (now = row.at; now <= row.at + 3*3600000; now += 1800000) await runCampaign(env(), now, deps).catch(() => {});
    return { records, sent: sent.map(t => (t - row.at) / 3600000) };
  };
  const refused = () => Response.json({detail:"Too Many Requests"},{status:429});
  const retried = await run(refused);
  assert.deepEqual(retried.sent,[0,1]);
  const counts = publicCounters(retried.records["campaign:pay27:05"]);
  assert.equal(counts.reply_count,3);
  assert.equal(counts.audience_reply_count,2);
  assert.equal(counts.verdict_impression_count,7);
  const partial = publicCounters((await run(refused,true)).records["campaign:pay27:05"]);
  assert.equal(partial.impression_count,32);
  assert.equal(partial.verdict_impression_count,undefined);
  // A lost connection or a server error may have posted. Never send a second one.
  assert.deepEqual((await run(() => { throw new Error("lost"); })).sent,[0]);
  assert.deepEqual((await run(() => new Response("",{status:503}))).sent,[0]);
});

test("late X reads are bounded, never republish, and distinguish errors from zero counts", async () => {
  const {recoverCampaign} = await import("./campaign.mjs");
  const at = Date.UTC(2027,0,1,19);
  const records = {"campaign:pay27:01":{id:"123",at}};
  const inbox = {campaignRecord: async opts => {
    if (!opts) return records;
    const key = "campaign:pay27:" + opts.slot;
    if (opts.claim && records[key]) return false;
    records[key] = opts.record;
    return true;
  }};
  const events = [];
  let reads = 0;
  const fetchImpl = async (url,opts) => {
    if (url.includes("posthog.com")) {
      events.push(JSON.parse(opts.body));
      return Response.json({});
    }
    assert.equal(opts.method,undefined);
    assert.equal(opts.redirect, "manual"); // workerd rejects error without fetch_redirect_error
    reads++;
    if (reads === 1) return new Response("",{status:429});
    return Response.json({data:{id:"123",author_id:BOT_USER_ID,public_metrics:{impression_count:8,like_count:0}}});
  };
  const run = hour => recoverCampaign({POSTHOG_REGION:"us",POSTHOG_PROJECT_TOKEN:"phc_Test",X_BEARER_TOKEN:"fake"},inbox,at+hour*3600000,{fetchImpl});
  await Promise.all([run(5),run(5)]);
  assert.equal(reads,1);
  assert.equal(events[0].properties.x_status,429);
  assert.equal(events[0].properties.impression_count,undefined);
  await run(13);
  await run(25);
  assert.equal(reads,2);
  assert.equal(events[1].event,"x_campaign_late_90m");
  assert.equal(events[1].properties.age_seconds,46800);
  assert.equal(events[1].properties.impression_count,8);
  assert.equal(records["campaign:pay27:01"].early,undefined);
});

test("the campaign counter view includes public counts only, preserving missing data", async () => {
  const {publicCounters} = await import("./campaign.mjs");
  assert.equal(publicCounters({id:"123"}), null);
  const metrics = {reply_count:0, impression_count:9, unrelated:"unrelated", url_link_clicks:13};
  assert.deepEqual(publicCounters({lateEarly:{metrics,measured:0}}),
    {as_of:"1970-01-01T00:00:00.000Z",reply_count:0,impression_count:9});
});
