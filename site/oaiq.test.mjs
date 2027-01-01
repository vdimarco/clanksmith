import assert from "node:assert/strict";
import test from "node:test";
import {
  bind,
  classifyAnchor,
  createSender,
  guildLeadReady,
  isJobsIndex,
  jobIdFromPath,
  listSeenRatio,
  measureJobOpen,
} from "./oaiq.js";

const jobs = "https://clanksmith.com/jobs";
const job = "https://clanksmith.com/jobs/x2121989097954697556";

test("path helpers", () => {
  assert.equal(isJobsIndex("/jobs"), true);
  assert.equal(isJobsIndex("/jobs/"), true);
  assert.equal(isJobsIndex("/jobs/x1"), false);
  assert.equal(jobIdFromPath("/jobs/x2121989097954697556"), "x2121989097954697556");
  assert.equal(jobIdFromPath("/jobs/review"), "");
  assert.equal(jobIdFromPath("/jobs/receipts/rcpt_abc"), "");
  assert.equal(jobIdFromPath("/jobs"), "");
});

test("scroll ratio", () => {
  assert.equal(listSeenRatio(0, 1000, 800), 0.8);
  assert.equal(listSeenRatio(2000, 400, 800) < 0.75, true);
  assert.equal(listSeenRatio(0, 0, 800), 0);
});

test("guild lead is the success state, not the empty form", () => {
  assert.equal(guildLeadReady({ pathname: "/guild", heading: "Make your Claude pay", successHidden: true }), false);
  assert.equal(guildLeadReady({ pathname: "/guild", heading: "Make your Claude pay", successHidden: false }), true);
  assert.equal(guildLeadReady({ pathname: "/guild", heading: "You're on the list." }), true);
  assert.equal(guildLeadReady({ pathname: "/jobs", heading: "You're on the list." }), false);
  assert.equal(guildLeadReady({ pathname: "/guild/onboarding/paid", successHidden: false }), true);
  assert.equal(guildLeadReady({ pathname: "/guild/onboarding/start", successHidden: false }), false);
});

test("clicks map to the events that exist on the site", () => {
  assert.equal(classifyAnchor("https://x.com/clanksmith", "Follow @clanksmith on X", jobs), "x_follow_click");
  assert.equal(classifyAnchor("https://twitter.com/clanksmith/", "Follow", job), "x_follow_click");
  assert.equal(classifyAnchor("https://x.com/intent/post?text=%40clanksmith%20", "Open X draft", "https://clanksmith.com/"), "");
  assert.equal(classifyAnchor("/guild", "Guild", jobs), "guild_cta_click");
  assert.equal(classifyAnchor("/guild", "Guild New", "https://clanksmith.com/"), "guild_cta_click");
  assert.equal(classifyAnchor("/guild", "Join the guild", "https://clanksmith.com/"), "guild_cta_click");
  assert.equal(classifyAnchor("#join", "Join", "https://clanksmith.com/guild"), "guild_cta_click");
  assert.equal(classifyAnchor("#request", "Post a job", "https://clanksmith.com/"), "post_job_click");
  assert.equal(classifyAnchor("/#request", "Post a job", job), "post_job_click");
  assert.equal(classifyAnchor("/", "Post a job", "https://clanksmith.com/board/"), "post_job_click");
  assert.equal(classifyAnchor("https://x.com/W3B_AI_SR/status/2121989097954697556", "Source post", job), "job_outbound_click");
  assert.equal(classifyAnchor("https://github.com/paraloom-labs/paraloom-core", "Repository", job), "job_outbound_click");
  assert.equal(classifyAnchor("/jobs/x1", "A bounty", jobs), "");
  assert.equal(classifyAnchor("https://market.near.ai", "Open the market", jobs), "");
});

test("opening a job sends contents_viewed and the Ads Manager contents event", () => {
  const calls = [];
  const recorder = (command, event, data, options) => calls.push({ command, event, data, options });
  const measure = createSender(() => recorder, () => `id-${calls.length + 1}`);
  measureJobOpen(measure, "x2121989097954697556", "Aktionariat bug bounty");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].command, "measure");
  assert.equal(calls[0].event, "contents_viewed");
  assert.deepEqual(calls[0].data, {
    type: "contents",
    contents: [{ id: "x2121989097954697556", name: "Aktionariat bug bounty", content_type: "job" }],
  });
  assert.equal(calls[0].options.event_id, "id-1");
  assert.equal(calls[1].event, "custom");
  assert.deepEqual(calls[1].data, { type: "custom" });
  assert.equal(calls[1].options.custom_event_name, "contents");
  assert.equal(calls[1].options.event_id, "id-2");
  assert.notEqual(calls[0].options.event_id, calls[1].options.event_id);
});

test("Guild conversion events use verified signup and a stable agent-added receipt", () => {
  const eventId = "3c020bea-7720-43b6-bebd-e19318405305";
  const calls = [];
  const requests = [];
  const document = new EventTarget();
  document.querySelector = selector => {
    if (selector === "#guild-success") return { hidden: false, dataset: { signupAttribution: "{}" } };
    if (selector.startsWith("#capacity")) return { dataset: { agentAddedEventId: eventId } };
    return null;
  };
  const win = {
    document, navigator: {}, crypto,
    location: { pathname: "/guild", href: "https://clanksmith.com/guild" },
    oaiq: (...args) => calls.push(args),
    fetch: async (url, { body }) => requests.push([url, JSON.parse(body)]),
  };
  bind(win);
  document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: eventId }));
  assert.equal(calls.filter(([, name]) => name === "registration_completed").length, 1);
  assert.deepEqual(calls.filter(([, name]) => name === "custom"), [[
    "measure", "custom", { type: "custom" }, { custom_event_name: "guild_agent_added", event_id: eventId },
  ]]);
  assert.deepEqual(requests, [["/guild/connections", { agent_added_event_id: eventId }]]);

  calls.length = 0;
  requests.length = 0;
  const privateDocument = new EventTarget();
  privateDocument.querySelector = document.querySelector;
  bind({ ...win, document: privateDocument, navigator: { globalPrivacyControl: true } });
  assert.deepEqual(calls.map(([, name]) => name), ["lead_created"]);
  assert.deepEqual(requests, []);
});

test("paid onboarding can report a connection from polling and suppresses repeat delivery", () => {
  const eventId = "3c020bea-7720-43b6-bebd-e19318405305";
  const calls = [];
  const requests = [];
  const document = new EventTarget();
  document.querySelector = selector => selector === "#guild-success" ? { hidden: false, dataset: { signupAttribution: "{}" } } : null;
  const win = {
    document, navigator: {}, crypto,
    location: { pathname: "/guild/onboarding/paid", href: "https://clanksmith.com/guild/onboarding/paid" },
    oaiq: (...args) => calls.push(args),
    fetch: async (url, { body }) => requests.push([url, JSON.parse(body)]),
  };
  bind(win);
  document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: eventId }));
  document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: eventId }));
  assert.deepEqual(calls.map(([, name]) => name), ["lead_created", "registration_completed", "custom"]);
  assert.deepEqual(calls[2][3], { custom_event_name: "guild_agent_added", event_id: eventId });
  assert.deepEqual(requests, [["/guild/connections", { agent_added_event_id: eventId }]]);
});

test("a job opened after a tagged landing keeps its attribution and excludes sensitive URL fields", async () => {
  const { campaignCapture } = await import("./campaign-capture.js");
  const saved = new Map();
  const events = [];
  const win = {
    document: { querySelector: () => ({ dataset: { phToken: "phc_Test", phHost: "https://us.i.posthog.com" } }) },
    navigator: {}, crypto: { randomUUID: () => "3c020bea-7720-43b6-bebd-e19318405305" },
    sessionStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) },
    location: { href: "https://clanksmith.com/agent-tasks/?utm_source=chatgpt&utm_medium=paid&utm_campaign=jobs_a&token=private" },
    fetch: async (url, options) => events.push(JSON.parse(options.body)),
  };
  campaignCapture(win)("$pageview");
  win.location.href = "https://clanksmith.com/jobs/x123";
  campaignCapture(win)("contents");
  assert.equal(events[1].properties.utm_campaign, "jobs_a");
  assert.equal(events[1].distinct_id, events[0].distinct_id);
  assert.match(events[1].properties.$session_id, /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(events[1].properties.$session_id, events[0].properties.$session_id);
  assert.equal(JSON.stringify(events).includes("private"), false);
  win.navigator.globalPrivacyControl = true;
  campaignCapture(win)("$pageview");
  assert.equal(events.length, 2);
});

test("a first confirmed signup retains the email link's campaign in an empty tab", async () => {
  const { campaignCapture } = await import("./campaign-capture.js");
  const events = [];
  const win = {
    document: { querySelector: selector => selector.startsWith("script")
      ? { dataset: { phToken: "phc_Test", phHost: "https://us.i.posthog.com" } }
      : { dataset: { signupAttribution: JSON.stringify({ campaign: "guild_d", medium: "paid", source: "chatgpt" }) } } },
    navigator: {}, crypto, sessionStorage: { getItem: () => null, setItem() {} },
    location: { href: "https://clanksmith.com/guild?joined=1" },
    fetch: async (_url, options) => events.push(JSON.parse(options.body)),
  };
  campaignCapture(win)("lead_created");
  assert.equal(events[0].properties.utm_campaign, "guild_d");
  assert.equal(events[0].properties.utm_source, "chatgpt");
});

test("an allowance event uses the acquisition tags even when the desk is revisited from a different campaign", async () => {
  const { campaignCapture } = await import("./campaign-capture.js");
  const events = [];
  const win = {
    document: { querySelector: s => s.startsWith("script") ? {dataset: {phToken: "public", phHost: "https://example.test"}} : null },
    navigator: {}, crypto, sessionStorage: { getItem: () => null, setItem() {} },
    location: { href: "https://clanksmith.com/guild?utm_campaign=jobs_a" },
    fetch: async (_url, options) => events.push(JSON.parse(options.body)),
  };
  const send = campaignCapture(win);
  send("guild_sample_limit_enabled", { campaign: "guild_d", content: "capped_shift", email: "private" });
  send("guild_sample_limit_enabled", {});
  assert.equal(events[0].properties.utm_campaign, "guild_d");
  assert.equal(events[0].properties.utm_content, "capped_shift");
  assert.equal(events[1].properties.utm_campaign, undefined);
  assert.equal(JSON.stringify(events).includes("private"), false);
});

test("only the public paid Guild offer reports content viewed, without personal or click data in the event", () => {
  for (const [path, form, navigator, expected] of [
    ["/guild", true, {}, 1], ["/guild/onboarding/paid", true, {}, 1], ["/guild", false, {}, 0],
    ["/guild/onboarding/start", true, {}, 0], ["/guild", true, { doNotTrack: "1" }, 0],
    ["/guild", true, { globalPrivacyControl: true }, 0],
  ]) {
    const calls = [];
    const document = new EventTarget();
    document.querySelector = selector => form && selector === 'form[action="/guild/onboarding/paid/join"]' ? {} : null;
    bind({ document, navigator, crypto, location: { pathname: path, href: "https://clanksmith.com" + path },
      oaiq: (...args) => calls.push(args) });
    assert.equal(calls.length, expected);
    if (expected) assert.deepEqual(calls[0].slice(0,3), ["measure", "contents_viewed",
      { type: "contents", contents: [{ id: "guild", name: "Clanksmith Guild", content_type: "page" }] }]);
  }
});

test("paid form events are anonymous page analytics only, with no Ads conversion", () => {
  for (const blocked of [false,true]) {
    const document=new EventTarget(), form=new EventTarget(), events=[], pixel=[];
    document.querySelector = selector => {
      if (selector==="script[data-ph-token]") return {dataset:{phToken:"fixture",phHost:"https://fixture.invalid"}};
      if (selector==="#onboarding[data-landing]") return {dataset:{landing:"B"}};
      if (selector.startsWith("form[action=")) return form;
      return null;
    };
    const win={document,crypto,navigator:{globalPrivacyControl:blocked},
      location:{pathname:"/guild",href:"https://clanksmith.com/guild?oppref=private"},
      fetch:async(url,{body})=>events.push(JSON.parse(body)),oaiq:(...a)=>pixel.push(a)};
    bind(win);
    for(const event of ["focusin","invalid","submit","submit"]) form.dispatchEvent(new Event(event));
    document.dispatchEvent(new Event("guild-signin-error"));
    assert.deepEqual(events.map(r=>r.event),blocked?[]:["$pageview","guild_signup_focus","guild_signup_invalid","guild_signup_submit","guild_signup_error"]);
    assert.ok(events.every(e=>e.properties.guild_landing==="B"));
    assert.doesNotMatch(JSON.stringify(events),/private|oppref|@/);
    assert.deepEqual(pixel.map(a=>a[1]),blocked?[]:["contents_viewed"]);
  }
});

test("work order start and valid draft handoff retain campaign tags without content", () => {
  const document = new EventTarget(), form = new EventTarget(), events = [];
  document.querySelector = s => s === "#request-form" ? form : s === "script[data-ph-token]" ?
    { dataset: { phToken: "phc_Test", phHost: "https://us.i.posthog.com" } } : null;
  bind({document, crypto, navigator:{}, location:new URL("https://clanksmith.com/?utm_campaign=pay27&utm_content=02&text=private"),
    fetch:async (_,opts) => events.push(JSON.parse(opts.body))});
  for (const name of ["input","input","work-order-ready","work-order-ready"]) form.dispatchEvent(new Event(name));
  assert.deepEqual(events.map(e => e.event),["$pageview","work_order_started","x_draft_requested"]);
  assert.equal(events[2].properties.utm_content,"02");
  assert.ok(!JSON.stringify(events).includes("private"));
});
