import { postHogConfig } from "../ads.mjs";
import { BOT_USER_ID } from "./policy.mjs";
import { handleOutboundPost } from "./post.mjs";

// January 2027, Eastern standard time. One fixed run, never rolled forward.
const copy = [
  "Would You Pay This Agent? #1\n\nA game map with no exit. Our NEAR test contract refused our own agent’s work. Receipt 08.\n\nWhat’s the missing exit in your product?",
  "Would you call it a $9 plan if checkout asks for $108 today?\n\nAsk for 5 plans with monthly price, cash due today and a dated source for each.\n\nDraft this pricing check",
  "Would you pay for this CSV cleanup?\n\n500 rows in. 498 clean rows and 2 exceptions out. The totals match, but one customer ID appears twice.\n\nWould you accept it or ask for a rerun?",
  "Five themes from 20 anonymized interviews. Ask for a quote ID and a count of distinct customers per theme. Save a sixth section for evidence that contradicts the headline.",
  "Would You Pay This Agent? #2\n\nOur test agent built a map. All 8 rooms connect. The exit works. Our NEAR test contract paid.\n\nWould you also require a playtest?",
  "Five podcasts for a founder launch. Ask for a recent episode link, guest and one reason your topic fits each show. Require a founder interview in the last 60 days. Draft the job",
  "Two customers share a name. A cleanup agent merges them. I’d match on customer ID and put missing IDs in a separate file. Which field would you trust in your data?",
  "One vocal customer can look like ten people in a feedback summary. Ask for separate columns for mentions and unique customers. Ten complaints from one buyer call for a different response than one each from ten buyers.",
  "Would You Pay This Agent? #3\n\nOne room is unreachable. Our NEAR test contract refused our own agent’s map. Receipt 00.\n\nWhich screen is hardest to reach in your app?",
  "“Find leads” can return agencies selling to your buyers. Require 10 prospects with a public page showing each serves independent retailers. Draft a brief",
  "Three columns catch a bad docs migration. Old URL, final URL, expected article title. An agent can flag a redirect to the homepage even when the page loads. What else would you test?",
  "One page of release notes, with a source for every claim. Give an agent 10 public changelog entries. Ask for a before-and-after example for each change and leave out speed claims without a measurement.",
  "Would You Pay This Agent? #4\n\nTwo notes outside G major. Our NEAR test contract refused our own agent’s tune. Receipt 06.\n\nWhich creative rules need human judgment?",
  "A shortlist of 5 newsletters for launch day. Ask for the archive URL, latest issue date and one relevant article per newsletter. Require 5 sources from the past month. Draft it",
  "Your pricing scraper found a $9 plan. Checkout asks for $108 today. I’d make billing period and cash due today mandatory columns. What other cost gets missed?",
  "An FAQ can sound convincing long after a product changes. Give an agent five answers to verify against current public docs. Ask for the outdated sentence, a replacement and a dated source for each."
];

export const campaign = copy.map((text, index) => {
  const day = index % 4;
  const week = Math.floor(index / 4);
  const at = Date.UTC(2027, 0, 1 + week * 7 + [0,3,4,6][day], [19,15,19,15][day]);
  const slot = String(index + 1).padStart(2, "0");
  if (day < 2) text += " https://clanksmith.com/?utm_source=x&utm_medium=organic&utm_campaign=pay27&utm_content=" + slot + (day ? "#request" : "#onchain");
  return { slot, at, text };
});

export async function runCampaign(env, scheduled, deps = {}) {
  if (env.X_CAMPAIGN_PAUSED === "true" || !Number.isFinite(scheduled)) return;
  const hour = 3600000;
  const now = (deps.now || Date.now)();
  const due = delay => campaign.find(r => scheduled >= r.at + delay && scheduled < r.at + delay + hour &&
    now >= r.at + delay && now < r.at + delay + hour);
  const row = due(0);
  const early = due(1.5 * hour) || due(2.5 * hour);
  const measure = due(48 * hour) || due(49 * hour);
  const recovery = due(4 * hour) || due(12 * hour) || due(24 * hour) || due(51 * hour);
  if (!row && !early && !measure && !recovery) return;
  const inbox = deps.inbox || (await import("./object.mjs")).durableInbox(env.X_INBOX);
  await Promise.all([
    recovery && recoverCampaign(env, inbox, now, deps),
    row && publish(env, deps, inbox, row),
    early && snapshot(env, deps, inbox, early, now, "90m", 90),
    measure && snapshot(env, deps, inbox, measure, now, "48h", 2880),
  ]);
}

async function publish(env, deps, inbox, row) {
  const {slot, text} = row;
  const record = { scheduled: new Date(row.at).toISOString() };
  // A lost acknowledgement must never turn into a second public send.
  if (!await inbox.campaignRecord({slot, claim: true, record})) return;
  const request = new Request("https://clanksmith.com/x/post", {
    method: "POST", headers: { authorization: "Bearer " + env.X_REVIEW_TOKEN },
    body: JSON.stringify({ text, kind: "pay27", dedupe_key: "pay27-" + slot }),
  });
  const result = await (await handleOutboundPost(request, env, {...deps, inbox})).json();
  if (!result.ok || !result.id) throw new Error("Campaign pay27 slot " + slot + " unconfirmed; check X before retrying");
  await inbox.campaignRecord({slot, record: {...record, id: result.id, at: (deps.now || Date.now)()}});
  await report(env, deps, "x_campaign_published", slot, result.id);
}

async function report(env, deps, event, slot, id, metrics = {}) {
  const config = postHogConfig(env);
  if (!config) return;
  const send = deps.fetchImpl || globalThis.fetch;
  const response = await send(config.host + "/i/v0/e/", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
    headers: {"content-type":"application/json"},
    body: JSON.stringify({event, api_key: config.token, distinct_id: "pay27-" + slot,
      properties: { $process_person_profile: false, utm_campaign: "pay27", utm_content: slot, post_id: id, ...metrics }}),
  });
  if (!response.ok) throw new Error("Campaign analytics delivery failed");
}

async function snapshot(env, deps, inbox, {slot}, now, window, minutes) {
  const record = (await inbox.campaignRecord())["campaign:pay27:" + slot];
  const early = window === "90m";
  if (!record?.id || (early ? record.early : record.measured) ||
      now - record.at < (minutes - 1) * 60000) return;
  await collect(env, deps, inbox, slot, record, now, window, early ? "early" : "final");
}

// Late observations are separate from the original comparison windows.
// A feed read can recover an overdue sample, never schedule or send a post.
export async function recoverCampaign(env, inbox, now, deps = {}) {
  if (env.X_CAMPAIGN_PAUSED === "true") return;
  const records = await inbox.campaignRecord();
  for (const {slot} of campaign) {
    const record = records["campaign:pay27:" + slot];
    if (!record?.id || !Number.isFinite(record.at)) continue;
    const hours = (now - record.at) / 3600000;
    if (hours < 3.5 || hours >= 72) continue;
    const early = hours < 48;
    if (early ? record.early || record.lateEarly : hours < 50 || record.measured || record.lateFinal) continue;
    const field = early ? "lateEarly" : "lateFinal";
    // One atomic attempt per fixed window, even under concurrent reads.
    const bucket = hours < 4.5 ? 0 : hours < 12 ? "4h30" : hours < 24 ? 1 : hours < 50 ? 2 : 3;
    if (!await inbox.campaignRecord({slot: slot + ":retry:" + bucket, claim:true, record:{at:now}})) continue;
    await collect(env, deps, inbox, slot, record, now, early ? "late_90m" : "late_48h", field);
  }
}

async function collect(env, deps, inbox, slot, record, now, window, field) {
  let stage = "token";
  let status = 0;
  const age_seconds = Math.round((now - record.at) / 1000);
  try {
    const send = deps.fetchImpl || globalThis.fetch;
    const lookup = async token => {
      stage = "lookup";
      const res = await send("https://api.x.com/2/tweets/" + record.id + "?tweet.fields=author_id,public_metrics", {
        headers: {authorization: "Bearer " + token}, redirect: "manual", signal: AbortSignal.timeout(8000),
      });
      status = res.status;
      return res.ok ? (await res.json()).data : null;
    };
    // Public counters are readable with app authentication independently of the writer.
    let data = env.X_BEARER_TOKEN ? await lookup(env.X_BEARER_TOKEN) : null;
    if (!data && (!status || [401,403].includes(status))) {
      stage = "user_token";
      const token = await inbox.accessToken();
      if (token) data = await lookup(token);
    }
    if (!data) throw new Error("Missing response");
    stage = "author";
    if (String(data.author_id) !== BOT_USER_ID || (data.id && data.id !== record.id)) throw new Error("Unexpected author or post");
    stage = "metrics";
    if (!data.public_metrics) throw new Error("No public metrics");
    const metrics = { age_seconds };
    for (const key of ["impression_count","reply_count","retweet_count","quote_count","like_count","bookmark_count"]) {
      const value = data.public_metrics[key];
      if (Number.isSafeInteger(value) && value >= 0) metrics[key] = value;
    }
    stage = "storage";
    const sample = { measured: now, metrics };
    await inbox.campaignRecord({slot, record: field === "final" ? {...record, ...sample} : {...record, [field]: sample}});
    stage = "delivery";
    await report(env, deps, "x_campaign_" + window, slot, record.id, metrics);
  } catch {
    const diagnostic = {stage, x_status: status, age_seconds, sample_window: window};
    await inbox.campaignRecord({slot:slot + ":error",record:diagnostic});
    console.error(JSON.stringify({event:"x.campaign.error",slot,...diagnostic}));
    await report(env, deps, "x_campaign_error", slot, record.id, diagnostic);
  }
}


// Only the public fields from X, never the full inbox record or analytics payload.
export function publicCounters(record) {
  const latest = record.lateFinal || (record.measured ? record : null) || record.lateEarly || record.early;
  if (!latest?.metrics) return null;
  const counts = {};
  for (const key of ["impression_count","reply_count","retweet_count","quote_count","like_count","bookmark_count"]) {
    const value = latest.metrics[key];
    if (Number.isSafeInteger(value) && value >= 0) counts[key] = value;
  }
  return {as_of:new Date(latest.measured).toISOString(), ...counts};
}
