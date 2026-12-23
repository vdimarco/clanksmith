// X recent search, mentions, held-review check, and candidate assembly.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchJson } from "./http.mjs";
import { leadFromPost, scorePost } from "./rubric.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const MAX_X_READS = 12;
export const SEEN_CAP = 4000;
export const BOT_USER_ID = "1065743939729309697";

export async function loadQueries(path = join(HERE, "queries.json")) {
  return JSON.parse(await readFile(path, "utf8"));
}

export function queryText(spec, extras = []) {
  const suffix = spec.suffix || "-is:retweet lang:en";
  const extra = (spec.negative_terms_to_add || extras).join(" ");
  return [spec.q || spec, suffix, extra].filter(Boolean).join(" ");
}

function tweetUrl(id, username) {
  if (username) return "https://x.com/" + username + "/status/" + id;
  return "https://x.com/i/status/" + id;
}

export function hydratePosts(payload) {
  const users = new Map((payload?.includes?.users || []).map(user => [user.id, user]));
  return (payload?.data || []).map(tweet => {
    const user = users.get(tweet.author_id) || {};
    return {
      id: String(tweet.id),
      text: tweet.text || "",
      created_at: tweet.created_at,
      author_id: tweet.author_id,
      in_reply_to: tweet.in_reply_to_user_id || tweet.referenced_tweets?.some(row => row.type === "replied_to"),
      user,
      url: tweetUrl(tweet.id, user.username),
    };
  });
}

async function xGet(url, { token, request, signal }) {
  return fetchJson(url, {
    request, signal, timeoutMs: 20000,
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
  });
}

export async function fetchHeldReviews({ token, request = fetch, signal }) {
  const result = await fetchJson("https://clanksmith.com/x/review", {
    request, signal, timeoutMs: 20000,
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
  });
  if (!result.ok) {
    const err = new Error("review");
    err.status = result.status;
    throw err;
  }
  const items = Array.isArray(result.data?.items) ? result.data.items : [];
  return items.filter(item => item && item.kind !== "chat");
}

export function newHeldItems(items, reported) {
  const seen = new Set(reported || []);
  return items.filter(item => item.id && !seen.has(String(item.id)));
}

export async function scanX({
  token, request = fetch, signal, state, queries, now = Date.now(), maxReads = MAX_X_READS,
}) {
  const spec = queries || await loadQueries();
  const since = { ...(state?.since_ids || {}) };
  const seen = new Set(state?.seen_post_ids || []);
  const posts = [];
  let reads = 0;
  const fields = "tweet.fields=created_at,author_id,in_reply_to_user_id,public_metrics,referenced_tweets&expansions=author_id&user.fields=created_at,verified,verified_type,public_metrics,description,name,username";

  if (reads < maxReads) {
    const params = new URLSearchParams({ max_results: "25" });
    if (since.mentions) params.set("since_id", since.mentions);
    const url = "https://api.x.com/2/users/" + (spec.mentions?.user_id || BOT_USER_ID) + "/mentions?" + fields + "&" + params;
    const result = await xGet(url, { token, request, signal });
    reads++;
    if (result.ok) {
      const rows = hydratePosts(result.data);
      if (result.data?.meta?.newest_id) since.mentions = result.data.meta.newest_id;
      for (const post of rows) {
        if (seen.has(post.id)) continue;
        posts.push({ ...post, query_id: "mentions" });
      }
    }
  }

  for (const query of spec.queries || []) {
    if (reads >= maxReads) break;
    const params = new URLSearchParams({
      query: queryText({ ...query, suffix: spec.suffix, negative_terms_to_add: spec.negative_terms_to_add }),
      max_results: "25",
      sort_order: "recency",
    });
    if (since[query.id]) params.set("since_id", since[query.id]);
    const url = "https://api.x.com/2/tweets/search/recent?" + fields + "&" + params;
    const result = await xGet(url, { token, request, signal });
    reads++;
    if (!result.ok) continue;
    const rows = hydratePosts(result.data);
    if (result.data?.meta?.newest_id) since[query.id] = result.data.meta.newest_id;
    for (const post of rows) {
      if (seen.has(post.id)) continue;
      posts.push({ ...post, query_id: query.id });
    }
  }

  const unique = [];
  const ids = new Set();
  for (const post of posts) {
    if (ids.has(post.id)) continue;
    ids.add(post.id);
    unique.push(post);
  }

  const scored = unique.map(post => {
    const rubric = scorePost(post, { now });
    return { post, rubric, lead: leadFromPost(post, rubric) };
  });

  return { posts: unique, scored, reads, since_ids: since, seen };
}

export function rememberPosts(state, posts, now) {
  const seen = [...(state?.seen_post_ids || [])];
  const have = new Set(seen);
  for (const post of posts) {
    if (!post?.id || have.has(post.id)) continue;
    seen.push(post.id);
    have.add(post.id);
  }
  return {
    ...(state || {}),
    seen_post_ids: seen.slice(-SEEN_CAP),
    last_scan_at: new Date(now).toISOString(),
  };
}

export function jobLeadText(lead) {
  const reward = lead.reward && lead.reward !== "reward not stated" ? " Reward " + lead.reward + "." : "";
  const url = lead.sourcePostUrl || lead.url;
  let text = (lead.title || "Open bounty").replace(/\s+/g, " ").trim();
  if (text.length > 160) text = text.slice(0, 157) + "...";
  text = text + "." + reward + " " + url;
  text = text.replaceAll(String.fromCharCode(0x2014), ",").replaceAll(String.fromCharCode(0x2013), ",");
  if (text.length > 280) text = text.slice(0, 277) + "...";
  return text;
}
