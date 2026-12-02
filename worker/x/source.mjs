// Fills in a parent, quoted, or thread-root post when the webhook did not include its text.
// The bearer token is a request header only. It is never logged.

import { hasJob, pointsAtReference, thinMention } from "./brief.mjs";

function expand(tweet) {
  if (!tweet) return "";
  let text = String(tweet.note_tweet?.text || tweet.text || "");
  const urls = [...(tweet.note_tweet?.entities?.urls || []), ...(tweet.entities?.urls || [])];
  for (const url of urls) {
    if (url?.url && url?.expanded_url) text = text.split(url.url).join(url.expanded_url);
  }
  return text.slice(0, 4000);
}

export async function readToken(env, tokenProvider) {
  if (typeof tokenProvider === "function") {
    try {
      const token = await tokenProvider();
      if (token) return String(token);
    } catch {
      return "";
    }
  }
  return String(env?.X_BEARER_TOKEN || env?.X_OAUTH2_USER_TOKEN || "");
}

// A tag that points at a post, or says almost nothing, takes its job from the post above it.
export function wantsParent(event) {
  return Boolean(event?.parentId && !event.parentText && (pointsAtReference(event.text) || thinMention(event.text)));
}

export function wantsQuote(event) {
  return Boolean(event?.quotedId && !event.quotedText && (event.isQuote || pointsAtReference(event.text) || thinMention(event.text)));
}

export function wantsRoot(event) {
  return Boolean(
    event?.conversationId
    && !event.rootText
    && event.conversationId !== String(event.id || "")
    && event.conversationId !== String(event.parentId || "")
    && thinMention(event.text)
    && !hasJob(event.parentText)
    && !hasJob(event.quotedText),
  );
}

export function wantsText(event) {
  return wantsParent(event) || wantsQuote(event) || wantsRoot(event);
}

async function fetchPost(id, { fetchImpl, token }) {
  if (!id || !token || typeof fetchImpl !== "function") return null;
  let res;
  try {
    res = await fetchImpl(
      "https://api.x.com/2/tweets/" + encodeURIComponent(id) + "?tweet.fields=text,author_id,entities,note_tweet,conversation_id&expansions=author_id&user.fields=username",
      { headers: { authorization: "Bearer " + token } },
    );
  } catch {
    return null;
  }
  if (!res?.ok || typeof res.json !== "function") return null;
  const payload = await res.json().catch(() => null);
  const text = expand(payload?.data);
  if (!text) return null;
  const authorId = payload?.data?.author_id;
  const username = (payload?.includes?.users || []).find((user) => String(user.id) === String(authorId))?.username || "";
  return { id: String(payload.data.id || id), text, username, authorId: authorId ? String(authorId) : "", conversationId: String(payload.data.conversation_id || "") };
}

// Reads the parent and the quoted post, then the thread root when the tag is still thin.
export async function hydrateEvent(event, { fetchImpl, token } = {}) {
  if (!event) return event;
  let next = event;
  if (wantsParent(next)) {
    const post = await fetchPost(next.parentId, { fetchImpl, token });
    if (post) {
      next = {
        ...next,
        parentText: post.text,
        parentUsername: post.username || next.parentUsername || "",
        parentAuthorId: post.authorId || next.parentAuthorId || "",
        conversationId: next.conversationId || post.conversationId,
      };
    }
  }
  if (wantsQuote(next)) {
    const post = await fetchPost(next.quotedId, { fetchImpl, token });
    if (post) next = { ...next, quotedText: post.text, quotedUsername: post.username || next.quotedUsername || "", quotedAuthorId: post.authorId || next.quotedAuthorId || "" };
  }
  if (wantsRoot(next)) {
    const post = await fetchPost(next.conversationId, { fetchImpl, token });
    if (post) next = { ...next, rootId: post.id, rootText: post.text, rootUsername: post.username, rootAuthorId: post.authorId || "" };
  }
  return next;
}
