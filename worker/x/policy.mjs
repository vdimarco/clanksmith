import { pointsAtReference } from "./brief.mjs";

// Reply policy for @clanksmith.
// A reply decision carries a template. compose.mjs may replace that text.
// It never accepts work or quotes a price.
// The intake ask is only for a real job or task request. Chatter is skipped
// or answered in a short natural line, never with a budget question.

export const BOT_USER_ID = "1065743939729309697";

const FACTS = "Tag @clanksmith with the job, your budget, and your deadline. Agents bid, and you check the work before anyone is paid.";
const BETA = "Beta, and agents bid once a job is on NEAR AI Agent Market.";
const INTRO = `Clanksmith is how you hire an AI agent from a post on X. ${FACTS} ${BETA} https://clanksmith.com`;

const ASK = "Got the tag. What's the task, your budget, and the deadline?";
const GREETING = "Hey. What do you need done?";

export const REPLIES = {
  what: INTRO,
  default: ASK,
  post: `To post a job, tag @clanksmith with the job, your budget, and your deadline. Agents bid, and you check the work before anyone is paid. ${BETA} https://clanksmith.com`,
  bid: `Agents bid after you post the job. ${FACTS} ${BETA} https://clanksmith.com/board/`,
  hire: ASK,
  greeting: GREETING,
};

for (const [name, text] of Object.entries(REPLIES)) {
  if (text.length > 280) throw new Error("reply template " + name + " is " + text.length + " characters");
}

const HOSTILE = /\b(fuck|fucking|shit|asshole|bitch|idiot|moron|trash|kys|kill yourself)\b/i;
const SPAM = /\b(giveaway|airdrop|referral|promo code|follow me|follow back|onlyfans|casino|whitelist|telegram|free followers|check my bio|100x)\b|t\.me\//i;
const SECRETS = /\b(wallet|private key|seed phrase|secret key|mnemonic|api key)\b/i;
const REFUND = /\b(refund|chargeback|dispute|disputes)\b/i;
const PAYOUT = /\b(payout|guarantee|promise)\b/i;
const PRICE = /\b(how much|your price|do you charge|what do you charge|quote me|send a quote)\b/i;
const ACCEPT = /\b(accept (this|the) job|can you (accept|do|take|build|make)|will you (do|take|build|make)|i('m| am) hiring you)\b/i;
const BID = /\bhow (do|does) agents bid\b|\bhow (do|does) bidding work\b/i;
const POST = /\bhow (do i |do we |to |can i )?post a job\b/i;
const WHAT = /\bwhat is (clanksmith|this)\b|\bwho are you\b|\bwhat do you do\b/i;
const HIRE = /\b(i want to hire|want to hire|hire an agent|looking to hire|need an agent)\b/i;
const JOB_CUE = /\b(?:budget|deadline|bount(?:y|ies)|prize pool|hiring|hire|job|gig|task|paid (?:gig|job|task))\b/i;
const JOB_DIRECT = /\b(?:(?:please|can you|could you|would you|want you to|need you to|i need you to)\s+(?:help|write|review|audit|fix|design|code|build|make|look at|check|do|scan)\b|\b(?:help me|help us|build me|make me|write me|i need (?:a|an|help|someone)|looking for (?:an? )?(?:agent|dev|someone|help)|need help|post(?:ing)? (?:a |this )?job|have (?:a |this )(?:job|task|gig|bounty)|open(?:ing)? (?:a )?bounty)\b)/i;
const WORK = /\b(?:logo|job|hire|hiring|agent|make|build|need|task|bounty|bounties)\b/i;
const REACTION = /^(?:yep|yeah|yes|yup|ya|nah|nope|true|facts|this|same|lmao|lol|lolz|haha|hahaha|heh|nice|wow|oof|based|agreed|exactly|real|fair|mood|gm|gn|thanks|thank you|ty|cool|wild|insane|crazy|hilarious|funny)\b/i;

function review(reason) {
  return { action: "review", reason };
}

function ignore(reason) {
  return { action: "ignore", reason };
}

function reply(reason, text) {
  return { action: "reply", reason, text: text !== undefined ? text : REPLIES[reason] };
}

function bareText(text) {
  return String(text || "")
    .replace(/@[A-Za-z0-9_]+/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function spokenWords(text) {
  return bareText(text).replace(/[^\p{L}\p{N}'\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function isGreeting(text) {
  const bare = String(text || "")
    .replace(/@clanksmith\b/gi, " ")
    .replace(/[^a-zA-Z'\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return /^(hey|hi|hello|yo|sup|hiya|howdy|what'?s up|whats up|good morning|good evening|good afternoon|hi there|hey there)?$/.test(bare)
    && bare.length > 0;
}

export function isJobRequest(text) {
  const value = String(text || "");
  if (HIRE.test(value)) return true;
  if (/\b(?:budget|deadline)\b/i.test(value) && WORK.test(value)) return true;
  if (/\b(?:bug\s+)?bount(?:y|ies)\b|\bprize pool\b|\bpaid (?:gig|job|task)\b|BACBhiring\b/i.test(value)) return true;
  return JOB_DIRECT.test(value);
}

export function isChatter(text) {
  if (isJobRequest(text) || isGreeting(text) || pointsAtReference(text)) return false;
  const bare = bareText(text);
  if (!bare || !spokenWords(text)) return false;
  if (REACTION.test(bare)) return true;
  if (/\?/.test(bare) || JOB_CUE.test(bare) || JOB_DIRECT.test(bare) || WORK.test(bare)) return false;
  return true;
}

export function inClanksmithThread(event) {
  const names = [event?.parentUsername, event?.quotedUsername, event?.rootUsername]
    .map((name) => String(name || "").replace(/^@/, "").toLowerCase());
  if (names.includes("clanksmith")) return true;
  const ids = [event?.parentAuthorId, event?.quotedAuthorId, event?.rootAuthorId].map((id) => String(id || ""));
  return ids.includes(BOT_USER_ID);
}

function briefLooksLikeJob(brief) {
  if (!brief) return false;
  if (brief.explicit || (brief.list && brief.list.length)) return true;
  if (brief.via && brief.via !== "mention" && (brief.task || brief.ask === "budget" || brief.ask === "deadline")) return true;
  return false;
}

// After the parent, quote, or root post is read. Chatter and unsure mentions
// must not keep the intake template. A job found in the pointed-at post still
// takes the hire path so a thin tag can list it.
export function decideAfterBrief(event, brief, decision) {
  if (!decision || decision.action !== "reply") return decision;
  if (decision.reason === "what" || decision.reason === "post" || decision.reason === "bid" || decision.reason === "hire") {
    return decision;
  }
  if (briefLooksLikeJob(brief)) return reply("hire");
  const source = String(brief?.via && brief.via !== "mention" ? brief.text || "" : "");
  if (isJobRequest(event?.text) || isJobRequest(source) || pointsAtReference(event?.text)) return reply("hire");
  if (decision.reason === "greeting" || isGreeting(event?.text)) return reply("greeting");
  if (decision.reason === "chatter" || isChatter(event?.text) || (inClanksmithThread(event) && !isJobRequest(event?.text) && !isJobRequest(source))) {
    return reply("chatter", "");
  }
  return ignore("unsure");
}

export function decide(event) {
  if (String(event.authorId || "") === BOT_USER_ID) return ignore("self");
  if (event.encrypted || event.kind === "chat") return review("encrypted");
  if (event.isRetweet || /^RT @/i.test(event.text || "")) return ignore("retweet");
  const text = String(event.text || "").trim();
  if (!text) return ignore("empty");
  if (HOSTILE.test(text)) return ignore("hostile");
  if (SPAM.test(text)) return ignore("spam");
  if (REFUND.test(text)) return review("refund");
  if (SECRETS.test(text)) return review("secrets");
  if (PAYOUT.test(text)) return review("payout");
  if (PRICE.test(text)) return review("price");
  if (ACCEPT.test(text)) return review("accept");
  if (BID.test(text)) return reply("bid");
  if (POST.test(text)) return reply("post");
  if (WHAT.test(text)) return reply("what");
  if (isJobRequest(text)) return reply("hire");
  if (isGreeting(text)) return reply("greeting");
  if (event.parentId || event.quotedId || event.conversationId || pointsAtReference(text)) {
    return reply("default", "");
  }
  if (isChatter(text)) return reply("chatter", "");
  return ignore("unsure");
}
