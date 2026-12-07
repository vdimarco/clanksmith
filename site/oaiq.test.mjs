import assert from "node:assert/strict";
import test from "node:test";
import {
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
