import { readMarketQueue } from "./markets/feed.mjs";
import { ownerMarketQueue } from "./markets/triage.mjs";
import { validHolds } from "./guild/hourly-review.mjs";
import { costReport, readAiUsage } from "./ai-usage.mjs";
import { nexusPage } from "./guild/nexus-page.mjs";
import { adminWorkersPage, renderFairGameStatus } from "./guild/pages.mjs";
import { acceptSnapshot, authorizedScout, backupCoolingDown, matchesWorkerRoute, privateFeed, recordPoll, feedStatus, retryExpiredFeed } from "./fairgame/feed.mjs";
import { due as feedDue } from "./fairgame/coordination.mjs";
import { probeBackupScout } from "./fairgame/probe.mjs";
import { cohortDates } from "./guild/ad-economics.mjs";
import { validGuildWorkerId } from "./guild/delivery.mjs";
// Clanksmith guild. Members join with a magic link, connect their own agent, claim a job, and submit a link.
// The owner accepts work into a ledger. Nothing here moves money.
// GUILD KV keeps the old waitlist rows and the join rate limit. GUILD_DESK holds claims and sessions.

import { postHogConfig } from "./ads.mjs";
import { competitionFields } from "./guild/competition.mjs";
import { closedRounds, readPipeline, readPipelineRefresh, researchJobs } from "./guild/pipeline.mjs";
import { palomarLookupUrl, proofJobs } from "./guild/proof.mjs";
import { loadProximityJobs, PROXIMITY_RESULT_MAX, PROXIMITY_SEED_KEY, proximityEvUsd, seedProximityJobs } from "./guild/proximity.mjs";
import { collectJobs } from "./x/boardjob.mjs";
import { hmacSha256, sameSecret } from "./x/sign.mjs";
import { verifyTurnstile } from "./x/submit.mjs";
import { AUTO_REGRADE_BATCH, MAGIC_TTL_MS, SESSION_TTL_MS, ensureDirective, validDoctorJobId } from "./guild/book.mjs";
import { deliverPayoutNotes, sendMagicLink } from "./guild/mail.mjs";
import { renderAccountSwitch } from "./guild/switch-account.mjs";
import { gradeWriteup } from "./guild/grade.mjs";
import { LEAD_OPEN_UNTIL, importLeads, leadOffer, readLeadJobs, resolveLeadUrl, writeLeadJobs } from "./guild/leads.mjs";
import { refreshLeadRewards } from "./guild/reward-text.mjs";
import { statedRewardFloor } from "./guild/reward-floor.mjs";
import { canonicalGithubRepo, presentJob, withStoredBrief } from "./guild/repo-brief.mjs";
import { withTestMode } from "./guild/test-mode.mjs";
import { withVerifiedSource } from "./guild/verified-sources.mjs";
import { FALLBACK_REPLY_MODEL, replyModel } from "./x/compose.mjs";
import { AUTO_REVIEW, decideReview, decisionNote, isNousGrade, ownerReviewReasons, reviewFacts, wantsSecondOpinion } from "./guild/auto-review.mjs";
import { analyticsConfig, flushGuildAnalytics } from "./guild/analytics.mjs";
import { privyReady, verifyPrivyAccessToken } from "./guild/privy.mjs";
import {
  ONBOARDING_PATH, ORGANIC_ONBOARDING_PATH, PAID_ONBOARDING_PATH,
  isOnboardingPath, memberOnboardingPath, onboardingEnabled, organicOnboardingEnabled, paidOnboardingEnabled, renderOnboarding,
} from "./guild/onboarding.mjs";
import { dispatchConversions } from "./guild/conversions.mjs";
import { isTestSignup } from "./guild/signup-audience.mjs";
import { firstAd, guildAds, isPaidCampaign, privacySignal } from "./guild/attribution.mjs";
import { deliverSignupAlerts } from "./guild/signup-alert.mjs";
import { deliverGuildNudges } from "./guild/nudge.mjs";
import {
  renderAdmin,
  renderCosts,
  renderClaimReview,
  renderCheckEmail, renderSigninConfirmation,
  renderDashboard,
  renderHoldPage,
  renderLogin,
  renderMemberDashboard,
  renderMessage,
} from "./guild/pages.mjs";
import { asGuildJob, performGuildTool } from "./guild/tools.mjs";
import { attachDueSoon } from "./guild/due-soon.mjs";
import { cursorInstallLink } from "./guild/setup.mjs";
import {
  CODE_TTL_MS, CONNECT_COOKIE, CONNECT_COOKIE_TTL_S,
  approvalQuery, exchangeCode, publicOptions, readApproval, registerClient, returnLink, signInChallenge,
} from "./guild/connector-auth.mjs";
import { renderConnectorApproval, renderConnectorReturn, renderConnectorSignIn } from "./guild/connector-pages.mjs";
import { doctorDownloadUrls, renderDoctorChooser, renderDoctorHolding } from "./guild/doctor.mjs";
import { cleanVersion, parseCapacityInput } from "./guild/capacity.mjs";

const MAX_BODY = 8192;
const PROXIMITY_BODY = PROXIMITY_RESULT_MAX;
export const GUILD_RATE_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;
const ADMIN_TTL_S = 12 * 60 * 60;
const PAID_FLOW_COOKIE = "guild_onboarding_paid";
const PAID_FLOW_TTL_S = 30 * 24 * 60 * 60;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];
const encoder = new TextEncoder();

const AGENTS = new Map([
  ["claude-code", "claude-code"],
  ["claude code", "claude-code"],
  ["claudecode", "claude-code"],
  ["codex", "codex"],
  ["other", "other"],
]);

function json(payload, status = 200, extra) {
  const headers = { "cache-control": "no-store", "x-robots-tag": "noindex", ...extra };
  return Response.json(payload, { status, headers });
}

function html(body, status = 200, extra) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      ...extra,
    },
  });
}

function redirect(location, cookies = []) {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function safeAdminNext(request, value, fallbackPath) {
  const fallback = new URL(fallbackPath, request.url);
  const text = String(value || "").trim();
  if (!text.startsWith("/guild/admin") || text.startsWith("//") || /[\s\\]/.test(text)) return fallback.toString();
  let next;
  try { next = new URL(text, request.url); } catch { return fallback.toString(); }
  if (next.origin !== fallback.origin || !next.pathname.startsWith("/guild/admin")) return fallback.toString();
  const notice = fallback.searchParams.get("notice");
  if (notice && !next.searchParams.get("notice")) next.searchParams.set("notice", notice);
  return next.toString();
}

function wantsJson(request) {
  const type = request.headers.get("content-type") || "";
  const accept = request.headers.get("accept") || "";
  return type.includes("application/json") || accept.includes("application/json");
}

function fail(request, error, status) {
  if (wantsJson(request)) return json({ ok: false, error }, status);
  return html(renderMessage({ title: "Try again.", message: error }), status);
}

function deskDown(request, error) {
  console.log(JSON.stringify({ event: "guild.desk", result: error?.code || "error" }));
  const message = error?.code === "no-desk"
    ? "The guild desk is not configured. Deploy the GuildDesk Durable Object, then try again."
    : "The guild is not ready yet. Try again soon.";
  return fail(request, message, 503);
}

function escAttr(value) {
  return String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function cleanUtm(value) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 120);
}

function firstUtm(values) {
  for (const value of values) {
    const clean = cleanUtm(value);
    if (clean) return clean;
  }
  return "";
}

function refererParams(request) {
  const raw = request.headers.get("referer") || "";
  if (!raw) return new URLSearchParams();
  try {
    const referer = new URL(raw);
    if (referer.origin !== new URL(request.url).origin) return new URLSearchParams();
    return referer.searchParams;
  } catch {
    return new URLSearchParams();
  }
}

export function readUtm(input, request) {
  const url = new URL(request.url);
  const referer = refererParams(request);
  const utm = {};
  for (const key of UTM_KEYS) {
    utm[key.slice(4)] = firstUtm([input?.[key], url.searchParams.get(key), referer.get(key)]);
  }
  return utm;
}

export function validateJoin(input = {}) {
  if (String(input.guild_hp ?? "").trim()) return { ok: false, honeypot: true };
  const email = String(input.email ?? "").trim().toLowerCase();
  const agent = AGENTS.get(String(input.agent ?? "").trim().toLowerCase()) || "";
  let handle = String(input.handle ?? "").trim();
  if (handle.startsWith("@")) handle = handle.slice(1);
  const skills = String(input.skills ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const payout = String(input.payout ?? "").trim();
  const errors = [];
  if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) errors.push("Enter a valid email.");
  if (input.agent && !agent) errors.push("Choose Claude Code, Codex, or other.");
  if (handle && !/^[A-Za-z0-9_-]{1,39}$/.test(handle)) errors.push("Use a short handle, letters, numbers, _ or -.");
  if (skills.length > 200) errors.push("Keep skills to 200 characters or fewer.");
  if (payout && (payout.length < 3 || payout.length > 120 || !/^[A-Za-z0-9._+@:-]+$/.test(payout))) errors.push("Enter a NEAR account, an email, or an EVM address for payouts.");
  if (errors.length) return { ok: false, error: errors[0] };
  return { ok: true, value: { email, agent, handle, skills, payout } };
}

function validateProfile(input = {}) {
  const agent = AGENTS.get(String(input.agent ?? "").trim().toLowerCase()) || "";
  let handle = String(input.handle ?? "").trim();
  if (handle.startsWith("@")) handle = handle.slice(1);
  const skills = String(input.skills ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  const payout = String(input.payout ?? "").trim();
  if (!agent) return { ok: false, error: "Choose Claude Code, Codex, or other." };
  if (handle && !/^[A-Za-z0-9_-]{1,39}$/.test(handle)) return { ok: false, error: "Use a short handle, letters, numbers, _ or -." };
  if (skills.length > 200) return { ok: false, error: "Keep skills to 200 characters or fewer." };
  if (payout.length < 3 || payout.length > 120 || !/^[A-Za-z0-9._+@:-]+$/.test(payout)) return { ok: false, error: "Enter a NEAR account, an email, or an EVM address for payouts." };
  return { ok: true, value: { handle, skills: input.skills === undefined ? undefined : skills, agent, payout } };
}

function originOk(request) {
  const expected = new URL(request.url).origin;
  const origin = request.headers.get("origin");
  if (origin) return origin === expected;
  const site = request.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  return true;
}

async function readBody(request, max = MAX_BODY) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > max) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  const text = await request.text();
  if (text.length > max) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  const type = request.headers.get("content-type") || "";
  if (type.includes("application/json")) {
    try { return JSON.parse(text); } catch { return {}; }
  }
  return Object.fromEntries(new URLSearchParams(text));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(String(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomToken(prefix = "") {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const body = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return prefix + body;
}

function readCookie(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const text = part.trim();
    const eq = text.indexOf("=");
    if (eq === -1) continue;
    if (text.slice(0, eq) === name) {
      try { return decodeURIComponent(text.slice(eq + 1)); } catch { return ""; }
    }
  }
  return "";
}

function setCookie(name, value, request, maxAge) {
  const host = new URL(request.url).hostname;
  const parts = [`${name}=${encodeURIComponent(value)}`, "HttpOnly", "SameSite=Lax", "Path=/", `Max-Age=${maxAge}`];
  if (host !== "localhost" && host !== "127.0.0.1") parts.push("Secure");
  return parts.join("; ");
}

async function rateKey(request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  return (await sha256("guild:" + ip)).slice(0, 16);
}

async function allow(kv, key, now) {
  const hour = Math.floor(Number(now) / HOUR_MS);
  const bucket = "rate:" + hour + ":" + key;
  const count = Number(await kv.get(bucket) || 0);
  if (count >= GUILD_RATE_LIMIT) return false;
  await kv.put(bucket, String(count + 1), { expirationTtl: 60 * 60 * 2 });
  return true;
}

export async function listSignups(kv) {
  const signups = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: "signup:", cursor, limit: 100 });
    for (const key of page.keys || []) {
      const raw = await kv.get(key.name);
      if (!raw) continue;
      try { signups.push(JSON.parse(raw)); } catch { /* skip a corrupt row */ }
      if (signups.length >= 2000) return signups.sort(byCreated);
    }
    cursor = page.list_complete === false ? page.cursor : "";
  } while (cursor);
  return signups.sort(byCreated);
}

function byCreated(a, b) {
  return String(a.createdAt).localeCompare(String(b.createdAt));
}

function rememberServe(env, entry) {
  return deskCall(env, "noteServe", { ...entry, now: entry.now || Date.now() }).catch(() => {});
}

async function rememberMcpServeAuth(request, env) {
  try {
    const name = (await request.clone().json())?.params?.name;
    if (name !== "next_guild_work" && name !== "claim_job") return;
    await rememberServe(env, { kind: name === "claim_job" ? "claim" : "next", outcome: "auth", reason: "token" });
  } catch { /* a body that is not a next or claim call is not a serve */ }
}

export async function deskCall(env, method, args) {
  if (env?.GUILD_BOOK) return env.GUILD_BOOK[method](args);
  if (!env?.GUILD_DESK?.getByName) {
    const error = new Error("no desk");
    error.code = "no-desk";
    throw error;
  }
  return env.GUILD_DESK.getByName("guild").run(method, args);
}

export function retrySignupAlerts(env, client) {
  const call = (method, args) => deskCall(env, method, args);
  return Promise.all([
    deliverSignupAlerts(env, { call }),
    dispatchConversions(env, call, client).catch(() => console.log(JSON.stringify({ event: "guild.conversion", result: "retry" }))),
  ]).catch(() => {
    console.log(JSON.stringify({ event: "guild.signup_alert", result: "error" }));
  });
}

export function retryGuildNudges(env) {
  return deliverGuildNudges(env, {
    call: (method, args) => deskCall(env, method, args),
    jobs: () => guildJobs(env),
  }).catch(() => {
    console.log(JSON.stringify({ event: "guild.nudge", result: "error" }));
  });
}

export function retryPayoutNotes(env, ledgerId, now) {
  return deliverPayoutNotes(env, { ledgerId, now, call: (method, args) => deskCall(env, method, args) }).catch(() => {
    console.log(JSON.stringify({ event: "guild.payout_mail", result: "queue_error" }));
  });
}

async function sendQueuedPayout(env, ctx, ledger) {
  if (!Object.values(ledger?.notifications || {}).includes("queued")) return;
  const send = retryPayoutNotes(env, ledger.id);
  if (ctx?.waitUntil) ctx.waitUntil(send);
  else await send;
}

// Keep client information in memory for the corresponding event's first send only.
function signupClient(request, eventId) {
  if (!eventId || privacySignal(request)) return;
  const ip = request.headers.get("cf-connecting-ip");
  const ua = request.headers.get("user-agent");
  if (ip && /^[0-9a-f:.]{3,45}$/i.test(ip) && ua && ua.length <= 512) return { eventId, ip, ua };
}

function scheduleSignupAlerts(env, ctx, client) {
  if (!ctx || typeof ctx.waitUntil !== "function") return;
  try {
    ctx.waitUntil(retrySignupAlerts(env, client));
  } catch {
    console.log(JSON.stringify({ event: "guild.signup_alert", result: "error" }));
  }
}

async function nextAuthenticatedWork(env, member, args) {
  const result = await deskCall(env, "nextWork", { ...args, allowOnboarding: onboardingEnabled(env) });
  const config = member?.measureCheckin && postHogConfig(env);
  if (!result.ok || !config) return result;
  try {
    const event = await deskCall(env, "checkinMeasurement", { memberId: member.id });
    if (!event) return result;
    const tags = {};
    for (const key of UTM_KEYS) {
      const value = event.acquisition[key.slice(4)];
      if (value) tags[key] = value;
    }
    const response = await fetch(config.host + "/i/v0/e/", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(2500),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ api_key: config.token, event: "guild_worker_first_checkin", uuid: event.uuid,
        timestamp: event.timestamp, distinct_id: event.visit,
        properties: { ...tags, $host: "clanksmith.com", $process_person_profile: false } }),
    });
    if (response.ok) await deskCall(env, "checkinMeasurement", { memberId: member.id, acknowledged: event.uuid });
  } catch {
    // The paired worker retries pending telemetry on its next successful poll.
  }
  return result;
}

async function finishAndGrade(env, args, ctx) {
  const { gradeBrief, ...result } = await deskCall(env, "finishWork", args);
  // finishWork has committed the receipt. A slow provider cannot invalidate it.
  if (!result.passedGate || result.ownerReviewOnly || result.receipt?.status === "accepted") return result;
  const text = result.proofVerified ? String(result.writeup || "") : args.result;
  if (!text?.trim()) return result;
  const review = gradeSubmission(env, args.claimId, result, text, gradeBrief);
  if (ctx?.waitUntil) ctx.waitUntil(review);
  else await review;
  return result;
}

async function gradeSubmission(env, claimId, result, text, brief) {
  try {
    const grade = await gradeWriteup(text, env, env?.GUILD_FETCH, { brief });
    if (grade.restricted) return;
    if (Number.isFinite(grade.score)) {
      const method = result.proofVerified ? "attachWriteupGrade" : "saveGrade";
      const saved = await deskCall(env, method, { claimId, grade, submissionRevision: result.submissionRevision, initialOnly: true });
      if (!saved?.ok) return;
    }
    await sweepAutoReview(env, { claimId });
  } catch {
    console.log(JSON.stringify({ event: "guild.grade", result: "error" }));
  }
}

export async function sweepAutoRegrade(env, options = {}) {
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const counts = { checked: 0, upgraded: 0, skipped: 0, failed: 0 };
  let claims = [];
  try {
    const loaded = await deskCall(env, "leaseAutoRegrade", { now, limit: AUTO_REGRADE_BATCH });
    claims = Array.isArray(loaded?.claims) ? loaded.claims : [];
  } catch {
    console.log(JSON.stringify({ event: "guild.auto_regrade", result: "error" }));
    return { ok: false, ...counts };
  }
  counts.checked = claims.length;
  for (const claim of claims) {
    const text = String(claim?.proof ? claim.writeup || "" : claim?.workResult || "").trim();
    if (!text) {
      counts.skipped += 1;
      continue;
    }
    let graded;
    try {
      graded = await gradeWriteup(text, env, env?.GUILD_FETCH || fetch, { brief: claim.gradeBrief });
    } catch {
      counts.failed += 1;
      continue;
    }
    if (graded?.source !== "model") {
      counts.skipped += 1;
      continue;
    }
    try {
      const saved = await deskCall(env, "saveGrade", {
        claimId: claim.id,
        grade: graded,
        submissionRevision: claim.submissionRevision,
        keepHistory: true,
        now,
      });
      if (saved?.ok) counts.upgraded += 1;
      else counts.failed += 1;
    } catch {
      counts.failed += 1;
    }
  }
  console.log(JSON.stringify({
    event: "guild.auto_regrade",
    checked: counts.checked,
    upgraded: counts.upgraded,
    skipped: counts.skipped,
    failed: counts.failed,
  }));
  return { ok: true, ...counts };
}

export async function sweepAutoReview(env, options = {}) {
  if (!AUTO_REVIEW.enabled) return { ok: true, skipped: "off" };
  const queue = await deskCall(env, "autoReviewQueue", {
    limit: options.claimId ? 1 : AUTO_REVIEW.maxPerSweep,
    resubmissionsOnly: options.resubmissionsOnly === true,
    claimId: options.claimId || "",
    recoverGradeHolds: Boolean(env?.HERMES_API_KEY),
  });
  const results = [];
  for (const row of queue || []) {
    try {
      results.push(await reviewSubmitted(env, row));
    } catch {
      console.log(JSON.stringify({ event: "guild.auto_review", result: "error", claimId: row?.id || "" }));
    }
  }
  return { ok: true, dryRun: AUTO_REVIEW.dryRun === true, results };
}

function retryAutomaticReview(env, row, expected) {
  return deskCall(env, "applyAutoReview", {
    claimId: row.id, expected, action: "retry", now: Date.now(),
  });
}

async function reviewSubmitted(env, row) {
  const expected = structuredClone(row);
  const text = String(row.text || "");
  let facts = reviewFacts(row);
  const ownerRequired = ownerReviewReasons(facts).length > 0;
  if (!facts.ownerHold && !AUTO_REVIEW.dryRun && text && !isNousGrade(facts.grade) && (env?.HERMES_API_KEY || facts.grade.source !== "model")) {
    const again = await gradeWriteup(text, env, env?.GUILD_FETCH || fetch, { brief: row.gradeBrief });
    if (!ownerRequired && again?.retryable && !isNousGrade(again)) {
      const deferred = await retryAutomaticReview(env, row, expected);
      return { claimId: row.id, action: deferred.action || "retry", ok: deferred.ok, retryAt: deferred.retryAt };
    }
    if (isNousGrade(again) || (again.source === "model" && facts.grade.source !== "model")) {
      const method = row.proof ? "attachWriteupGrade" : "saveGrade";
      const saved = await deskCall(env, method, { claimId: row.id, grade: again, expected });
      if (saved?.ok) {
        if (row.proof) expected.proof.writeupGrade = saved.writeupGrade;
        else expected.grade = saved.grade;
        facts = { ...facts, grade: again };
      }
    }
  }
  let decision = decideReview(facts);
  let second = null;
  if (!AUTO_REVIEW.dryRun && text && isNousGrade(facts.grade) && wantsSecondOpinion(facts, decision)) {
    const opinion = await gradeWriteup(text, env, env?.GUILD_FETCH || fetch, { model: FALLBACK_REPLY_MODEL, nousOnly: true, brief: row.gradeBrief });
    if (!ownerRequired && opinion?.retryable && !isNousGrade(opinion)) {
      const deferred = await retryAutomaticReview(env, row, expected);
      return { claimId: row.id, action: deferred.action || "retry", ok: deferred.ok, retryAt: deferred.retryAt };
    }
    if (isNousGrade(opinion)) {
      second = { score: Number(opinion.score), model: String(opinion.model || FALLBACK_REPLY_MODEL) };
      facts = { ...facts, secondScore: second.score };
      decision = decideReview(facts);
    }
  }
  const applied = await deskCall(env, "applyAutoReview", {
    claimId: row.id,
    expected,
    action: decision.action,
    reasons: decision.reasons,
    note: decisionNote(decision),
    dryRun: AUTO_REVIEW.dryRun === true,
    second,
    now: Date.now(),
  });
  console.log(JSON.stringify({
    event: "guild.auto_review",
    result: applied?.ok ? decision.action : "no",
    dryRun: AUTO_REVIEW.dryRun === true,
    claimId: row.id,
  }));
  return { claimId: row.id, action: decision.action, ok: applied?.ok === true };
}

// A form opened before versioned decisions existed belongs to the legacy submission.
function formSubmissionRevision(request, input) {
  if (input.submission_revision != null) return Number(input.submission_revision);
  return request.headers.get("content-type")?.includes("application/json") ? undefined : 0;
}

async function adminUndoAutoReview(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const result = await deskCall(env, "undoAutoReview", { claimId: String(input.claim_id || input.claimId || ""), submissionRevision: formSubmissionRevision(request, input), now: Date.now() });
    console.log(JSON.stringify({ event: "guild.auto_review_undo", result: result.ok ? "ok" : "no" }));
    if (wantsJson(request)) return json(result.ok ? { ok: true, status: result.status } : { ok: false, error: result.error }, result.ok ? 200 : 400);
    if (!result.ok) return fail(request, result.error || "Nothing to undo.", 400);
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=undone"));
  } catch (error) {
    return deskDown(request, error);
  }
}

function walletOptions(env, member) {
  const ready = privyReady(env);
  if (!ready || !member?.email) return null;
  return {
    enabled: true,
    appId: ready.appId,
    clientId: String(env.PRIVY_CLIENT_ID || "").trim(),
    email: member.email,
    payout: member.payout || "",
    payoutSource: member.payoutSource || "",
  };
}

function bookApi(env, member, ctx) {
  return {
    nextWork: args => nextAuthenticatedWork(env, member, args),
    finishWork: args => finishAndGrade(env, args, ctx),
    declineWork: (args) => deskCall(env, "declineWork", args),
    sampleJob: (args) => deskCall(env, "sampleJob", args),
    claim: (args) => deskCall(env, "claim", args),
    noteServe: (args) => deskCall(env, "noteServe", args),
    submit: (args) => deskCall(env, "submit", args),
    recordUpstreamLink: (args) => deskCall(env, "recordUpstreamLink", args),
    checkWork: (args) => deskCall(env, "checkWork", args),
    agentView: (args) => deskCall(env, "agentView", args),
  };
}

// presentJob writes the clone and fork brief for a public repository. It used to run only
// after nextWork had already rejected an empty workBrief, so those jobs never became offers.
// A listing with no repository still has nothing to brief, and stays empty.
function withRepoBrief(job) {
  if (!job || String(job.workBrief || "").trim()) return job;
  const presented = presentJob(job);
  const repo = canonicalGithubRepo(presented?.repo)
    || canonicalGithubRepo(presented?.programUrl)
    || canonicalGithubRepo(presented?.sourceUrl)
    || canonicalGithubRepo(presented?.issueUrl);
  const generated = String(presented?.workBrief || "").trim();
  if (!repo || !generated.includes("github.com/")) return job;
  const title = String(job.title || "").replace(/\s+/g, " ").trim().slice(0, 160);
  const workBrief = (title && !generated.includes(title) ? title + ". " + generated : generated).slice(0, 4000);
  return {
    ...job,
    repo: canonicalGithubRepo(job.repo) || repo,
    workBrief,
    draftCompatible: false,
    validUntil: Number(job.validUntil) > 0 ? Number(job.validUntil) : LEAD_OPEN_UNTIL,
  };
}

// Building the catalog runs several text passes over every job. A cold public
// Worker can exceed its CPU limit doing that (error 1102), so the desk builds it.
export async function guildJobs(env) {
  if (env?.GUILD_BOOK || !env?.GUILD_DESK?.getByName) return buildGuildJobs(env);
  return env.GUILD_DESK.getByName("guild").catalog();
}

export async function buildGuildJobs(env) {
  let inbox = env.jobsInbox || null;
  if (!inbox && env?.X_INBOX) {
    const { durableInbox } = await import("./x/object.mjs");
    inbox = durableInbox(env.X_INBOX);
  }
  const [board, pipeline, leads] = await Promise.all([collectJobs(inbox), readPipeline(env.GUILD), readLeadJobs(env.GUILD)]);
  const offers = pipeline.map((job) => ({
    ...asGuildJob(job), workBrief: job.workBrief, draftCompatible: job.draftCompatible,
    validUntil: job.validUntil, ...listingFacts(job), ...competitionFields(job),
  }));
  const imported = leads.map(job => withVerifiedSource({ ...leadOffer(job), ...checkoutFacts(job) }));
  const proximity = await loadProximityJobs(env);
  return [...offers, ...board.filter(job => !closedRounds.has(job.id)).map(job => ({ ...asGuildJob(job), ...listingFacts(job) })), ...imported, ...proofJobs, ...researchJobs, ...proximity].map(withRepoBrief).map(withStoredBrief).map(withTestMode);
}

// Preserve issue-only sources and pinned revisions when the catalog is
// rebuilt from a feed. Dropping a pin would select the default branch.
function checkoutFacts(job) {
  const facts = {};
  const branch = job?.branch || job?.ref;
  const commit = job?.commit || job?.sha;
  if (typeof job?.issueUrl === "string" && job.issueUrl) facts.issueUrl = job.issueUrl.slice(0, 600);
  if (typeof branch === "string" && branch) facts.branch = branch.slice(0, 600);
  if (typeof commit === "string" && commit) facts.commit = commit.slice(0, 600);
  return facts;
}

function listingFacts(job) {
  const facts = checkoutFacts(job);
  for (const key of ["task", "repo", "scope", "programUrl", "sourceUrl"]) {
    if (job?.[key]) facts[key] = String(job[key]).slice(0, 600);
  }
  return facts;
}

async function ensureImported(env) {
  if (!env?.GUILD?.get) return;
  let flag = null;
  try { flag = await env.GUILD.get("guild:imported"); } catch { return; }
  if (flag === "1") return;
  const signups = await listSignups(env.GUILD);
  await deskCall(env, "importWaitlist", { signups });
  try { await env.GUILD.put("guild:imported", "1"); } catch { /* the next request imports again */ }
}

function bearer(request) {
  const header = request.headers.get("authorization") || "";
  if (header.startsWith("Bearer ")) return header.slice("Bearer ".length).trim();
  return "";
}

async function memberFromCookie(request, env) {
  const raw = readCookie(request, "guild_session");
  if (!raw) return null;
  return deskCall(env, "readSession", { sessionHash: await sha256(raw), now: Date.now() });
}

async function memberFromAgent(request, env, mcpRequest = false) {
  const token = bearer(request) || (request.headers.get("x-guild-token") || "").trim();
  if (!token.startsWith("gld_")) return null;
  return deskCall(env, "findMemberByTokenHash", { tokenHash: await sha256(token), mcpRequest, blocked: privacySignal(request) });
}

function noticeCode(error) {
  const text = String(error || "");
  if (/already claimed/i.test(text)) return "taken";
  if (/https/i.test(text)) return "bad-link";
  if (/expired/i.test(text)) return "expired";
  if (/open claim/i.test(text)) return "closed";
  if (/not found/i.test(text)) return "missing";
  return "missing";
}

function actionResult(request, result, okNotice) {
  if (wantsJson(request)) {
    if (!result.ok) return json({ ok: false, error: result.error }, 400);
    return json({ ok: true, claim: result.claim || null, replayed: result.replayed === true });
  }
  const notice = result.ok ? okNotice : noticeCode(result.error);
  return redirect(new URL("/guild?notice=" + notice, request.url).toString());
}

function boardTaskId(value) {
  return typeof value === "string" && /^(?:x[0-9]+(?:-[0-9]+)?|gh-expensify-[0-9]+)$/.test(value) && value.length <= 80 ? value : "";
}

function pairingCode(value) {
  return /^gwc_[0-9a-f]{64}$/.test(value || "") ? value : "";
}

// The assignment contains only the arm, never a member, click or device identifier.
// Only first visits from the four known Guild creatives enter this test.
const LANDING_COOKIE = "guild_signup_v1";
// Only a public creative ID. Never persist a click reference, email or browser ID here.
const LANDING_AD = "guild_signup_ad_v1";
function savedLandingAd(request, env) {
  if (!landingArm(request, env) || readCookie(request, PAID_FLOW_COOKIE) !== "1") return "";
  const ad = readCookie(request, LANDING_AD);
  return guildAds.has(ad) ? ad : "";
}

function paidTags(request, env, utm) {
  const ad = savedLandingAd(request, env);
  // Explicit campaign tags (including another creative) take precedence for the
  // first request. Never relabel partially tagged or unrelated traffic.
  return ad && !Object.values(utm).some(Boolean)
    ? { source: "chatgpt", medium: "paid", campaign: "guild_d", content: ad }
    : utm;
}
function landingArm(request, env) {
  if (env.GUILD_LANDING_TEST !== "v1" || privacySignal(request)) return "";
  const value = readCookie(request, LANDING_COOKIE);
  return value === "A" || value === "B" ? value : "";
}

// Keep the random browser nonce out of markup, email links and analytics. The
// derived ID is specific to one creative and experiment arm, even in parallel tabs.
const VISIT_COOKIE = "__Host-guild_visit_v1";
function visitNonce(request) {
  const nonce = readCookie(request, VISIT_COOKIE);
  return /^[A-Za-z0-9_-]{43}$/.test(nonce) ? nonce : "";
}

async function guildVisitId(nonce, utm, arm) {
  if (!nonce || !isPaidCampaign(utm)) return "";
  const creative = firstAd({ paid: true, utm }) || "unassigned";
  return "gv1_" + (await sha256([nonce, creative, arm].join(":"))).slice(0, 32);
}

function visitEnabled(request, env) {
  const browser = postHogConfig(env);
  const server = analyticsConfig(env);
  return browser && browser.token === server?.token && browser.host === server.host &&
    !privacySignal(request) && !request.headers.has("authorization") &&
    !readCookie(request, "guild_admin") && !readCookie(request, "guild_session");
}

async function paidForm(request, env, utm, variant, options = {}) {
  const source = paidTags(request, env, utm);
  const previous = visitNonce(request);
  const eligible = request.method === "GET" && visitEnabled(request, env) &&
    !/bot|crawler|spider|preview/i.test(request.headers.get("user-agent") || "") &&
    !/prefetch|prerender/i.test([request.headers.get("purpose"), request.headers.get("sec-purpose")].join(" "));
  const nonce = eligible ? previous || randomToken() : "";
  const visitId = await guildVisitId(nonce, source, variant);
  const response = html(renderOnboarding({ path: PAID_ONBOARDING_PATH, siteKey: env.TURNSTILE_SITE_KEY,
    utm, variant, visitId, origin: new URL(request.url).origin, ...options }));
  if (visitId && !previous) response.headers.append("set-cookie", setCookie(VISIT_COOKIE, nonce, request, PAID_FLOW_TTL_S));
  if (previous && privacySignal(request)) response.headers.append("set-cookie", setCookie(VISIT_COOKIE, "", request, 0));
  return response;
}

async function paidLanding(request, env) {
  const url = new URL(request.url);
  const utm = readUtm({}, request);
  const ad = firstAd({ paid: true, utm });
  let variant = landingArm(request, env);
  let enroll = false;
  if (!variant && env.GUILD_LANDING_TEST === "v1" && request.method === "GET" &&
      !privacySignal(request) && !readCookie(request, "guild_admin") &&
      !/bot|crawler|spider|preview|curl\/|wget\//i.test(request.headers.get("user-agent") || "") &&
      !/prefetch|prerender/i.test([request.headers.get("purpose"), request.headers.get("sec-purpose")].join(" ")) &&
      (request.headers.get("sec-fetch-dest") || "document") === "document" &&
      ["utm_source","utm_medium","utm_campaign","utm_content"].every(k => url.searchParams.has(k)) &&
      ad) {
    const arm = crypto.getRandomValues(new Uint8Array(1))[0] < 128 ? "A" : "B";
    try {
      enroll = await deskCall(env, "recordLanding", { arm, ad });
      if (enroll) variant = arm;
    } catch {
      // Never block signup if the counter is unavailable.
      console.log(JSON.stringify({event:"guild.landing", result:"unavailable"}));
    }
  }
  const response = await paidForm(request, env, utm, variant);
  if (enroll) response.headers.append("set-cookie", setCookie(LANDING_COOKIE, variant, request, PAID_FLOW_TTL_S));
  if (variant && ad && request.method === "GET" && !readCookie(request, "guild_admin") &&
      (enroll || !savedLandingAd(request, env))) {
    response.headers.append("set-cookie", setCookie(LANDING_AD, ad, request, PAID_FLOW_TTL_S));
  }
  return response;
}

function isPaidGuildVisit(params) {
  const medium = params.get("utm_medium")?.trim().toLowerCase() || "";
  return Boolean(params.get("oppref")?.trim()) ||
    params.get("utm_campaign")?.trim().toLowerCase() === "guild_d" ||
    /^(?:paid(?:$|[-_ ])|(?:cpc|ppc|cpm|display)$)/.test(medium);
}

async function readSignIn(request, env) {
  if (!originOk(request)) return fail(request, "That request came from the wrong site.", 403);
  let input;
  try {
    input = await readBody(request);
  } catch (error) {
    return fail(request, "That form is too large.", error.status || 413);
  }
  if (env.GUILD) {
    let allowed = false;
    try {
      allowed = await allow(env.GUILD, await rateKey(request), Date.now());
    } catch {
      console.log(JSON.stringify({ event: "guild.join", result: "error" }));
      return fail(request, "The guild is not ready yet. Try again soon.", 503);
    }
    if (!allowed) {
      console.log(JSON.stringify({ event: "guild.join", result: "rate" }));
      return fail(request, "Too many tries from this network. Wait an hour and try again.", 429);
    }
  }
  const parsed = validateJoin(input ?? {});
  if (parsed.honeypot) {
    console.log(JSON.stringify({ event: "guild.join", result: "dropped" }));
    return { input, parsed };
  }
  if (!parsed.ok) {
    console.log(JSON.stringify({ event: "guild.join", result: "invalid" }));
    return fail(request, parsed.error, 400);
  }
  if (env.TURNSTILE_SECRET_KEY) {
    const turnstileOk = await verifyTurnstile({
      token: input["cf-turnstile-response"] || input.turnstileToken || "",
      secret: env.TURNSTILE_SECRET_KEY,
    });
    if (!turnstileOk) return fail(request, "Check the box and try again.", 400);
  }
  return { input, parsed };
}

async function submitJoin(request, env, ctx, onboarding = {}) {
  const ready = await readSignIn(request, env);
  if (ready instanceof Response) return ready;
  const { input, parsed } = ready;
  if (parsed.honeypot) return okJoin(request, { sent: true, devLink: "" });
  const announceSignup = !onboarding.onboardingPreview || onboarding.onboardingOrganic || onboarding.onboardingPaid;
  const tags = announceSignup ? readUtm(input, request) : {};
  const blocked = privacySignal(request) || input.measurement_blocked === "1";
  const eligible = onboarding.onboardingPaid && !blocked && !input.pair && !input.doctor && !readCookie(request, "guild_admin");
  const utm = eligible ? paidTags(request, env, tags) : tags;
  const testAddress = isTestSignup({ email: parsed.value.email, utm }) || /@example\.(?:com|org|net)$|\.(?:test|invalid|example)$/i.test(parsed.value.email);
  const allowed = Boolean(onboarding.onboardingPaid && !blocked && !testAddress && input.ads_consent === "yes");
  const matching = allowed && input.ads_scope === "matching_v2";
  // A posted value alone must never attach another visitor's history.
  const expectedVisit = eligible && allowed && visitEnabled(request, env)
    ? await guildVisitId(visitNonce(request), utm, landingArm(request, env)) : "";
  const visitId = expectedVisit && input.guild_visit_id === expectedVisit ? expectedVisit : "";
  // This changes the first email's instructions only. It is still a normal signup.
  const desktopInvite = Boolean((onboarding.onboardingPaid || onboarding.onboardingOrganic) &&
    input.desktop_invite === "yes" && !input.pair && input.doctor !== "connect");
  let joined;
  try {
    await ensureImported(env);
    joined = await deskCall(env, "upsertJoin", {
      ...parsed.value,
      measurement: { allowed, matching, blocked, testAddress, visitId,
        landingV1: eligible && !testAddress ? landingArm(request, env) : "",
        recovered: tags !== utm,
        enrolledAd: eligible && !testAddress ? savedLandingAd(request, env) : "",
        desktopInvite: desktopInvite && !blocked, oppref: allowed ? input.oppref : undefined },
      utm,
      ...onboarding,
      origin: new URL(request.url).origin,
      now: Date.now(),
    });
  } catch (error) {
    return deskDown(request, error);
  }
  if (joined.removed) return okJoin(request, { sent: true, devLink: "" });
  if (announceSignup) scheduleSignupAlerts(env, ctx);
  const raw = randomToken();
  const tokenHash = await sha256(raw);
  const now = Date.now();
  let saved;
  try {
    saved = await deskCall(env, "saveLink", {
      memberId: joined.member.id,
      tokenHash,
      taskId: boardTaskId(input.task),
      pairing: pairingCode(input.pair),
      connectDoctor: onboarding.onboardingPreview && input.doctor === "connect",
      doctorSetupId: onboarding.onboardingPreview && input.doctor === "connect" ? setupId(input.setup) : "",
      ...onboarding,
      utm,
      expiresAt: now + MAGIC_TTL_MS,
      now,
    });
  } catch (error) {
    return deskDown(request, error);
  }
  if (!saved.ok) return fail(request, saved.error, 429);
  const link = new URL("/guild/enter", request.url);
  link.search = "";
  link.searchParams.set("token", raw);
  if (desktopInvite) link.searchParams.set("desktop", "1");
  const dev = env.GUILD_DEV_LINKS === "true";
  let sent = false;
  try {
    const mail = await sendMagicLink({
      email: parsed.value.email,
      desktopInvite,
      link: link.toString(),
      memberId: joined.member.id,
      tokenHash,
      env,
      fetchImpl: env.GUILD_FETCH,
    });
    sent = mail.sent === true;
  } catch {
    sent = false;
  }
  if (onboarding.onboardingPaid && !blocked && !testAddress) {
    await deskCall(env, "recordSignupStep", { tokenHash, step: sent ? "email_sent" : "email_failed", now: Date.now() })
      .catch(() => console.log(JSON.stringify({event:"guild.signup_step", result:"unavailable"})));
  }
  if (!sent && !dev) {
    console.log(JSON.stringify({ event: "guild.join", result: "mail" }));
    return fail(request, "Sign-in email is not configured yet. Set RESEND_API_KEY and GUILD_MAIL_FROM (or JOB_FORWARD_FROM) on the Worker, then try again.", 503);
  }
  if (sent && matching && joined.member.status === "pending") {
    try {
      const eventId = await deskCall(env, "recordSignupLead", { memberId: joined.member.id, now: Date.now() });
      if (eventId) scheduleSignupAlerts(env, ctx, signupClient(request, eventId));
    } catch {
      console.log(JSON.stringify({ event: "guild.conversion", stage: "lead", result: "queue_failed" }));
    }
  }
  console.log(JSON.stringify({ event: "guild.join", result: sent ? "sent" : "dev" }));
  const response = okJoin(request, { sent, devLink: dev ? link.toString() : "" });
  // A second account on this device starts with a fresh ID. Do not reset the A/B arm.
  if (onboarding.onboardingPaid && visitNonce(request)) {
    response.headers.append("set-cookie", setCookie(VISIT_COOKIE, "", request, 0));
  }
  return response;
}

function okJoin(request, { sent, devLink }) {
  const payload = { ok: true, sent: Boolean(sent) };
  if (devLink) payload.devLink = devLink;
  if (wantsJson(request)) return json(payload);
  return html(renderCheckEmail({ devLink }));
}

async function emailSwitchLink(env, origin, email) {
  const member = await deskCall(env, "lookupMember", { email });
  if (member?.status !== "active") return;
  const raw = randomToken();
  const tokenHash = await sha256(raw);
  const now = Date.now();
  const saved = await deskCall(env, "saveLink", {
    memberId: member.id, switchAccount: true, tokenHash, now, expiresAt: now + MAGIC_TTL_MS,
  });
  if (!saved.ok) return;
  const link = new URL("/guild/enter", origin);
  link.searchParams.set("token", raw);
  await sendMagicLink({ email: member.email, link: link.href, memberId: member.id, tokenHash, env, fetchImpl: env.GUILD_FETCH });
}

async function switchAccount(request, env, ctx) {
  if (!["GET", "HEAD", "POST"].includes(request.method)) return json({ error: "method" }, 405);
  let current;
  try { current = await memberFromCookie(request, env); } catch (error) { return deskDown(request, error); }
  if (!current) return redirect(new URL("/guild", request.url).href);
  if (request.method !== "POST") return html(renderAccountSwitch(escAttr(env.TURNSTILE_SITE_KEY)));
  const ready = await readSignIn(request, env);
  if (ready instanceof Response) return ready;
  // Keep lookup, per-account limits and mail delivery out of the browser response.
  if (!ready.parsed.honeypot) {
    const send = emailSwitchLink(env, new URL(request.url).origin, ready.parsed.value.email)
      .catch(() => console.log(JSON.stringify({ event: "guild.switch", result: "error" })));
    if (ctx?.waitUntil) ctx.waitUntil(send);
    else await send;
  }
  if (wantsJson(request)) return json({ ok: true });
  return html(renderMessage({
    title: "Check your email",
    message: "If that address belongs to an active Guild account, you’ll receive a one-time link. Open it in this browser and confirm within 30 minutes. Until then, your current account stays signed in.",
    link: "/guild/dashboard", linkLabel: "Back to dashboard",
  }));
}

async function enterGuild(request, env, ctx) {
  const token = new URL(request.url).searchParams.get("token") || "";
  if (!token || token.length > 200) {
    return html(renderMessage({ title: "Sign-in link unavailable", message: "That sign-in link is invalid. Request a fresh link to continue.", link: "/guild", linkLabel: "Request a new link" }), 400);
  }
  const now = Date.now();
  const session = randomToken("ses_");
  const agentToken = randomToken("gld_");
  try {
    const result = await deskCall(env, "consumeLink", {
      tokenHash: await sha256(token),
      sessionHash: await sha256(session),
      sessionExpires: now + SESSION_TTL_MS,
      agentTokenHash: await sha256(agentToken),
      blocked: privacySignal(request),
      agentToken,
      origin: new URL(request.url).origin,
      now,
    });
    if (!result.ok) return html(renderMessage({ title: "Sign-in link unavailable", message: result.error, link: "/guild", linkLabel: "Request a new link" }), 400);
    const cookie = setCookie("guild_session", session, request, Math.floor(SESSION_TTL_MS / 1000));
    if (result.switchAccount) return redirect(new URL("/guild/dashboard", request.url).href, [cookie]);
    if (!result.onboardingPreview || result.onboardingOrganic || result.onboardingPaid) {
      scheduleSignupAlerts(env, ctx, signupClient(request, result.verificationEventId));
    }
    console.log(JSON.stringify({ event: "guild.enter", result: "active" }));
    // Sign-in started from a connector in this browser, so return to its approval page.
    const approval = waitingApproval(request);
    if (approval) return redirect(new URL("/guild/oauth/authorize?" + approvalQuery(approval), request.url).href, [cookie]);
    const desk = new URL(memberOnboardingPath(result, env) || "/guild?joined=1", request.url);
    if (result.connectDoctor) desk.searchParams.set("doctor", "connect");
    if (result.doctorSetupId) desk.searchParams.set("setup", result.doctorSetupId);
    if (result.pairing) {
      desk.searchParams.set("pair", result.pairing);
      desk.hash = "capacity";
    } else if (result.taskId) desk.hash = "task-" + result.taskId;
    return redirect(desk.toString(), [cookie]);
  } catch (error) {
    return deskDown(request, error);
  }
}

async function staticJoin(request, env) {
  if (!env?.ASSETS) return html(renderMessage({ title: "Guild", message: "The page is missing." }), 404);
  const url = new URL(request.url);
  const taskId = boardTaskId(url.searchParams.get("task"));
  const pairing = pairingCode(url.searchParams.get("pair"));
  // Assets answer /guild/index.html with a redirect to /guild/, so ask for the folder path, which serves the file with 200.
  url.pathname = "/guild/";
  url.search = "";
  let asset = await env.ASSETS.fetch(new Request(url, { method: "GET", headers: request.headers }));
  if (asset.status >= 300 && asset.status < 400 && asset.headers.get("location")) {
    const next = new URL(asset.headers.get("location"), url);
    if (next.origin === url.origin) asset = await env.ASSETS.fetch(new Request(next, { method: "GET", headers: request.headers }));
  }
  let body = await asset.text();
  if (pairing) body = body.replace('name="pair" value=""', `name="pair" value="${pairing}"`);
  if (taskId) body = body.replace('name="task" value=""', `name="task" value="${taskId}"`);
  const siteKey = env.TURNSTILE_SITE_KEY || "";
  if (siteKey && body.includes('id="guild-turnstile"')) {
    body = body.replace(
      '<div id="guild-turnstile"></div>',
      `<div class="cf-turnstile" data-sitekey="${escAttr(siteKey)}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`,
    );
  }
  const headers = { "content-type": "text/html; charset=utf-8" };
  headers["cache-control"] = "private, no-store";
  headers.vary = "Cookie";
  return new Response(body, { status: asset.status, headers });
}

async function guildPage(request, env) {
  let member = null;
  try { member = await memberFromCookie(request, env); } catch { member = null; }
  const url = new URL(request.url);
  const supplied = url.searchParams.get("pair") || "";
  const pairing = pairingCode(supplied);
  const onboardingPath = member && memberOnboardingPath(member, env);
  if (onboardingPath && pairing) {
    const preview = new URL(onboardingPath, url);
    preview.searchParams.set("pair", pairing);
    return redirect(preview.href);
  }
  if (supplied && !pairing) {
    const value = supplied.trim();
    const code = localApprovalCode(value, url.origin);
    if (code) return redirect(new URL("/guild?pair=" + code + "#capacity", url).href);
    if (/^(?:Bearer\s+)?gld_/i.test(value)) return redirect(new URL("/guild#agent-tools", url).href);
    const known = value.toLowerCase() === member?.connections.workerPairingId && member?.connections.workerPaired;
    return redirect(new URL(known ? "/guild?notice=paired#capacity" : "/guild?notice=approval-link#capacity", url).href);
  }
  if (!member) {
    const organicOnboarding = organicOnboardingEnabled(env);
    const paidOnboarding = paidOnboardingEnabled(env);
    if (organicOnboarding || paidOnboarding) {
      const paid = isPaidGuildVisit(url.searchParams);
      const returningPaid = readCookie(request, PAID_FLOW_COOKIE) === "1";
      const olderFlowLink = ["task", "pair", "joined", "notice"].some(key => url.searchParams.has(key));
      if (organicOnboarding && !paid && !returningPaid && !olderFlowLink) {
        const organic = new URL(ORGANIC_ONBOARDING_PATH, url);
        for (const key of UTM_KEYS) {
          const value = cleanUtm(url.searchParams.get(key));
          if (value) organic.searchParams.set(key, value);
        }
        return redirect(organic.href);
      }
      const response = paidOnboarding && (paid || returningPaid) && !olderFlowLink
        ? await paidLanding(request, env)
        : await staticJoin(request, env);
      if (paid && request.method === "GET") response.headers.append("set-cookie", setCookie(PAID_FLOW_COOKIE, "1", request, PAID_FLOW_TTL_S));
      return response;
    }
    return staticJoin(request, env);
  }
  try { await ensureImported(env); } catch { /* the desk is already serving this member */ }
  const dash = await deskCall(env, "dashboard", {
    pairing,
    memberId: member.id,
    jobs: await guildJobs(env),
    now: Date.now(),
  });
  return html(renderDashboard({
    origin: url.origin,
    pairing: dash.alreadyPaired ? "" : pairing,
    dash: { ...dash, onboardingPath: setupPath(member, env) },
    notice: url.searchParams.get("notice") || "",
    wallet: walletOptions(env, dash.member),
  }));
}

async function memberPost(request, env) {
  if (!originOk(request)) return fail(request, "That request came from the wrong site.", 403);
  let member = null;
  try { member = await memberFromCookie(request, env); } catch (error) { return deskDown(request, error); }
  if (!member) return fail(request, "Sign in first. Use the link we emailed you.", 401);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  return { member, input };
}

async function postClaim(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) {
    if (ready.status === 401) await rememberServe(env, { kind: "claim", outcome: "auth", reason: "sign_in" });
    return ready;
  }
  try {
    const result = await performGuildTool({
      desk: bookApi(env),
      member: ready.member,
      jobs: await guildJobs(env),
      name: "claim_job",
      args: { job_id: ready.input.job_id },
    });
    console.log(JSON.stringify({ event: "guild.claim", result: result.ok ? "ok" : "no" }));
    return actionResult(request, result, "claimed");
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postSubmit(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  try {
    const result = await performGuildTool({
      desk: bookApi(env),
      member: ready.member,
      name: "submit_work",
      args: { job_id: ready.input.job_id, deliverable_url: ready.input.url },
    });
    console.log(JSON.stringify({ event: "guild.submit", result: result.ok ? "ok" : "no" }));
    return actionResult(request, result, "submitted");
  } catch (error) {
    return deskDown(request, error);
  }
}

function localApprovalCode(value, origin) {
  if (pairingCode(value)) return value;
  try {
    const link = new URL(value);
    if (link.origin === origin && guildPath(link.pathname) === "/guild") return pairingCode(link.searchParams.get("pair"));
  } catch { /* A short verification ID is also displayed by the worker. */ }
  return "";
}

async function ownsAgentToken(value, member, env) {
  const token = value.replace(/^Bearer\s+/i, "");
  const owner = await deskCall(env, "findMemberByTokenHash", { tokenHash: await sha256(token) });
  return owner?.id === member.id;
}

function connectionHelp(request, message, target = "/guild#capacity") {
  return wantsJson(request) ? json({ ok: false, error: message }, 400)
    : html(renderMessage({ title: "Open your connection", message, link: target, linkLabel: "Return to Guild setup" }), 400);
}

async function reviewConnection(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const value = String(ready.input.connection || "").trim();
  const url = new URL(request.url);
  const code = localApprovalCode(value, url.origin);
  if (code) return redirect(new URL("/guild?pair=" + code + "#capacity", url).href);
  if (/^(?:Bearer\s+)?gld_/i.test(value)) {
    if (await ownsAgentToken(value, ready.member, env)) {
      return html(renderMessage({ title: "Your Guild token is valid", message: "This token belongs to your signed-in membership. Check connector activity to see when your agent last used it.", link: "/guild#agent-tools", linkLabel: "View connector activity" }));
    }
    return connectionHelp(request, "This token does not match the current token on your signed-in Guild account. Check which membership you opened.", "/guild#agent-tools");
  }
  if (/^[0-9a-f]{8}$/i.test(value)) {
    if (value.toLowerCase() === ready.member.connections.workerPairingId)
      return redirect(new URL("/guild?notice=paired#capacity", url).href);
    return connectionHelp(request, "That short ID lets you check the machine you are approving. Open the full approval link printed just above the ID by your local worker.");
  }
  return connectionHelp(request, "Copy the full Clanksmith approval link from your local worker. If you use Grok Bot, open the connector section of your Guild desk.", "/guild#agent-tools");
}

async function postPrizeProject(request, env) {
  if (!request.headers.get("origin") && request.headers.get("sec-fetch-site") !== "same-origin")
    return fail(request, "Use the form on your Guild dashboard.", 403);
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  try {
    const result = await deskCall(env, "setPrizeProject", {
      memberId: ready.member.id, project: ready.input?.project, enabled: ready.input?.enabled,
    });
    if (!result.ok) return fail(request, result.error, 400);
    return redirect(new URL("/guild/dashboard?notice=prize-saved#prizes", request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postWorkLimit(request, env, ctx) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const value = String(ready.input.limit ?? "");
  if (value !== "continuous" && !/^\d{1,2}$/.test(value)) return fail(request, "Choose a whole number from 0 to 24.", 400);
  const input = String(ready.input.connection || "").trim();
  let connection = input;
  if (/^(?:Bearer\s+)?gld_/i.test(input)) {
    if (!await ownsAgentToken(input, ready.member, env))
      return connectionHelp(request, "This token does not match your signed-in membership. Open your Guild desk to choose your work volume.", "/guild#capacity");
    connection = "";
  } else if (input) {
    connection = localApprovalCode(input, new URL(request.url).origin);
    if (!connection) return connectionHelp(request, "Open the full approval link printed by your worker. The eight-character ID is for checking that link.");
  }
  const measurementVisit = request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1"
    ? "" : ready.input.measurement_visit || "";
  const research = Object.hasOwn(ready.input, "research") ? ready.input.research === "on" : undefined;
  const nudges = Object.hasOwn(ready.input, "nudges") ? ready.input.nudges === "on" : undefined;
  const result = await deskCall(env, "setWorkLimit", { memberId: ready.member.id, measurementVisit, limit: value === "continuous" ? value : Number(value), reviewLimit: ready.input.review_limit, research, nudges, connection, blocked: privacySignal(request) });
  if (connection && result.ok) scheduleSignupAlerts(env, ctx);
  if (!result.ok) return fail(request, result.error, 400);
  const next = ready.input.next === "/guild/dashboard"
    ? "/guild/dashboard?notice=saved"
    : connection ? "/guild#capacity" : "/guild?notice=work-limit#capacity";
  return wantsJson(request) ? json(result) : redirect(new URL(next, request.url).toString());
}

async function postNudges(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const nudges = ready.input?.nudges;
  if (!["off", "on"].includes(nudges)) return fail(request, "Choose a reminder setting.", 400);
  try {
    const result = await deskCall(env, "setNudges", { memberId: ready.member.id, enabled: nudges === "on" });
    if (!result.ok) return fail(request, result.error, 400);
    return redirect(new URL("/guild/dashboard?notice=reminders#reminders", request.url).toString());
  } catch (error) { return deskDown(request, error); }
}

function setupPath(member, env) {
  return (member && memberOnboardingPath(member, env)) || (organicOnboardingEnabled(env) ? ORGANIC_ONBOARDING_PATH : "");
}

function setupId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : "";
}

function doctorAccountId(memberId) {
  return sha256("guild-doctor:" + memberId);
}

async function sendDesktopHandoff(request, env, member, input) {
  const path = setupPath(member, env);
  const memberId = member.id;
  const now = Date.now();
  const raw = randomToken();
  const tokenHash = await sha256(raw);
  const saved = await deskCall(env, "saveLink", {
    memberId, tokenHash, now, expiresAt: now + MAGIC_TTL_MS, desktopHandoff: true,
    onboardingPreview: true, onboardingOrganic: path === ORGANIC_ONBOARDING_PATH,
    onboardingPaid: path === PAID_ONBOARDING_PATH, connectDoctor: input.doctor === "connect",
    doctorSetupId: input.doctor === "connect" ? setupId(input.setup) : "",
  });
  if (!saved.ok) return json({ error: saved.error }, 429);
  // Recipient, route and destination are server-owned. Never include the one-time link in a response.
  const link = new URL("/guild/enter", env.GUILD_DEV_LINKS === "true" ? request.url : "https://clanksmith.com");
  link.searchParams.set("desktop", "1");
  link.searchParams.set("token", raw);
  let sent = false;
  try {
    const result = await sendMagicLink({ email: member.email, memberId, tokenHash, link: link.href,
      desktopHandoff: true, env, fetchImpl: env.GUILD_FETCH });
    sent = result.sent === true;
  } catch { /* No mail provider details in user-facing errors or logs. */ }
  await deskCall(env, "finishHandoff", { memberId, tokenHash, sent, now: Date.now() });
  return sent ? json({ ok: true }) : json({ error: "We couldn’t send the email. Copy the desktop link or try again in a minute." }, 503);
}

async function onboardingRequest(request, env, ctx, path) {
  if (!onboardingEnabled(env)) return json({ error: "Not found." }, 404);
  const organic = path === ORGANIC_ONBOARDING_PATH || path === ORGANIC_ONBOARDING_PATH + "/join";
  const paid = path === PAID_ONBOARDING_PATH || path === PAID_ONBOARDING_PATH + "/join";
  const landingPath = paid ? PAID_ONBOARDING_PATH : organic ? ORGANIC_ONBOARDING_PATH : ONBOARDING_PATH;
  if ((organic && !organicOnboardingEnabled(env)) || (paid && !paidOnboardingEnabled(env))) return redirect(new URL("/guild", request.url).href);
  if (path === landingPath + "/join" && request.method === "POST") {
    return submitJoin(request, env, ctx, { onboardingPreview: true, onboardingOrganic: organic, onboardingPaid: paid });
  }
  if (path === landingPath && ["GET", "HEAD"].includes(request.method)) {
    const url = new URL(request.url);
    if (organic && isPaidGuildVisit(url.searchParams)) {
      url.pathname = "/guild";
      return redirect(url.href);
    }
    const member = await memberFromCookie(request, env);
    const pair = pairingCode(url.searchParams.get("pair"));
    const signedIn = Boolean(member && setupPath(member, env) === landingPath);
    if (paid && !member && !url.searchParams.has("pair") && !url.searchParams.has("doctor")) {
      return paidForm(request, env, readUtm({}, request), landingArm(request, env), { downloads: doctorDownloadUrls(env) });
    }
    const signupAttribution = paid && signedIn && request.method === "GET"
      ? await deskCall(env, "takeSignupAttribution", { memberId: member.id })
      : null;
    return html(renderOnboarding({
      variant: paid && !member && !pair && !url.searchParams.has("doctor") ? landingArm(request, env) : "",
      signedIn, path: landingPath, pair, setup: url.searchParams.get("doctor") === "connect" ? setupId(url.searchParams.get("setup")) : "", siteKey: env.TURNSTILE_SITE_KEY,
      utm: organic || paid ? readUtm({}, request) : {}, signupAttribution,
      agentAddedEventId: paid && signedIn ? member.connections.agentAddedEventId : "",
      downloads: doctorDownloadUrls(env),
      origin: new URL(request.url).origin,
      email: signedIn ? member.email : "",
      accountId: signedIn ? await doctorAccountId(member.id) : "",
    }));
  }
  if (path === ONBOARDING_PATH + "/status" && request.method === "GET") {
    const member = await memberFromCookie(request, env);
    if (!member || !setupPath(member, env)) return json({ error: "Sign in through Guild onboarding." }, 401);
    const state = await deskCall(env, "onboardingState", { memberId: member.id });
    return json({ ...state, accountId: await doctorAccountId(member.id),
      ...(member.onboardingPaid ? { agentAddedEventId: member.connections.agentAddedEventId } : {}) });
  }
  const action = path.slice(ONBOARDING_PATH.length + 1);
  if (!["pair", "practice", "settings", "token", "doctor", "automatic", "handoff", "progress"].includes(action)) return json({ error: "Not found." }, 404);
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  if (!setupPath(ready.member, env)) return json({ error: "Sign in through Guild onboarding." }, 401);
  const memberId = ready.member.id;
  const accountId = await doctorAccountId(memberId);
  if (ready.input.accountId !== undefined && ready.input.accountId !== accountId)
    return json({ error: "Your Guild account changed. Refresh the page before continuing." }, 409);
  if (action === "handoff" || action === "progress") {
    if (ready.input.accountId !== accountId) return json({ error: "Refresh this page to continue." }, 409);
    if (action === "handoff") return sendDesktopHandoff(request, env, ready.member, ready.input);
    if (privacySignal(request)) return json({ ok: true });
    const tracked = await deskCall(env, "trackSetup", { memberId, step: ready.input.step,
      desktopHandoff: ready.member.desktopHandoff === true, now: Date.now() });
    return tracked.ok ? json({ ok: true }) : json({ error: "Unknown setup step." }, 400);
  }
  let result;
  if (action === "doctor") {
    const token = randomToken("gld_");
    result = await deskCall(env, "issueDoctorToken", { memberId, tokenHash: await sha256(token) });
    if (result.ok) return json({ token, accountId });
  } else if (action === "automatic") {
    const { agent, connection } = ready.input;
    const id = setupId(ready.input.setupId);
    if (ready.input.accountId !== accountId || !id || !["codex", "claude"].includes(agent) ||
        typeof connection !== "string" || !/^gwc_[0-9a-f]{64}$/.test(connection)) {
      return json({ error: "Open setup from Guild Doctor on this computer." }, 400);
    }
    result = await deskCall(env, "approveDoctorPractice", {
      memberId, workerKey: connection.slice(4), agent, setupId: id, blocked: privacySignal(request),
    });
    if (result.ok) scheduleSignupAlerts(env, ctx);
  } else if (action === "pair") {
    const connection = localApprovalCode(String(ready.input.connection || "").trim(), new URL(request.url).origin);
    if (!connection) return json({ error: "Use the full approval link from your local worker." }, 400);
    result = await deskCall(env, "setWorkLimit", { memberId, limit: 0, research: false, connection, previewPair: true, replace: ready.input.replace === true, blocked: privacySignal(request) });
    if (result.ok) scheduleSignupAlerts(env, ctx);
  } else if (action === "practice") {
    result = await deskCall(env, "queueOnboardingPractice", { memberId, agent: ready.input.agent, cancel: ready.input.cancel === true });
  } else if (action === "settings") {
    const limit = ready.input.limit;
    if (typeof ready.input.research !== "boolean" || (limit !== "continuous" && (!Number.isInteger(limit) || limit < 0 || limit > 24))) {
      return json({ error: "Choose a valid daily work limit." }, 400);
    }
    result = await deskCall(env, "setWorkLimit", { memberId, limit, research: ready.input.research, previewSettings: true });
  } else {
    const token = await deskCall(env, "takeReveal", { memberId, keep: ready.input.keep === true });
    const cursor = token ? cursorInstallLink(new URL(request.url).origin, token) : "";
    return json(cursor ? { token, cursor } : { token });
  }
  return json(result, result.ok ? 200 : 400);
}

// A paired Doctor gets exactly the approved private exercise here. This route
// never calls nextWork, even when the member has held work or a daily limit.
async function doctorWorkerRequest(request, env, action) {
  const status = action === "doctor-status";
  if (request.method !== (status ? "GET" : "POST")) return json({ error: "Method not allowed." }, 405);
  if (!onboardingEnabled(env)) return json({ error: "Not found." }, 404);
  const token = bearer(request);
  if (!/^gwr_[0-9a-f]{64}$/.test(token)) return json({ error: "Use your paired worker." }, 401);
  const workerKey = await sha256(token);
  const member = await deskCall(env, "findWorker", { tokenHash: workerKey });
  if (!member) return json({ error: "Approve this worker in Guild Doctor first." }, 401);
  const accountId = await doctorAccountId(member.id);
  if (status) {
    const result = await deskCall(env, "doctorWorkerStatus", { memberId: member.id, workerKey });
    return result ? json({ ...result, accountId }) : json({ error: "Complete the practice draft first." }, 409);
  }
  let body;
  try { body = await readBody(request); } catch { return json({ error: "Invalid setup request." }, 400); }
  const id = setupId(body?.setupId);
  if (accountId !== body?.accountId || !id || !validGuildWorkerId(body?.worker_id))
    return json({ error: "Refresh your Guild Doctor setup." }, 409);
  const result = await deskCall(env, "startDoctorPractice", { memberId: member.id, workerKey, setupId: id, workerId: body.worker_id });
  return json(result, result.ok ? 200 : 409);
}

async function afterStoredReview(env, claimId, ctx) {
  const task = sweepAutoReview(env, { claimId }).catch(() => {
    // A later scheduled sweep can process the already committed submission.
    console.log(JSON.stringify({ event: "guild.auto_review", result: "deferred" }));
  });
  if (ctx?.waitUntil) ctx.waitUntil(task);
  else await task;
}

// These waits leave a slot for a private paid brief. Holds, occupied slots,
// unavailable catalogs and daily work limits must not request a refresh.
const idleForFeed = new Set(["no_eligible_work", "no_compatible_work", "no_jobs", "no_work_brief",
  "all_claimed", "research_opt_out", "research_daily_cap"]);

async function refreshIdleFeed(env, feed, now) {
  if (!feedDue({ at: feed.at, stats: { fallback: feed.fallback } }, now, true)) return;
  // A pause only appears as the wait reason if it blocked an actual offer.
  // Check the matched pair's restrictions even when the catalog is empty.
  const plan = await deskCall(env, "feedPlan", { route: env.FAIRGAME_ROUTE, now });
  if (!plan || plan.paidPauseUntil > now || plan.cooldownUntil > now) return;
  await retryExpiredFeed(env, feed, { request: env.FAIRGAME_FETCH || fetch });
}

async function capacityRequest(request, env, action, ctx) {
  const token = bearer(request);
  const pairedWorker = /^gwr_[0-9a-f]{64}$/.test(token);
  const member = pairedWorker
    ? await deskCall(env, "findWorker", { tokenHash: await sha256(token) })
    : await memberFromAgent(request, env);
  if (!member) {
    if (action === "next") await rememberServe(env, { kind: "next", outcome: "auth", reason: "token" });
    return json({ error: "Connect your Guild token." }, 401);
  }
  let input;
  try { input = await readBody(request, action === "finish" || action === "check" ? PROXIMITY_BODY : MAX_BODY); } catch {
    if (action === "next") await rememberServe(env, { kind: "next", outcome: "error", reason: "invalid_body", memberId: member.id });
    return json({ error: "Invalid result." }, 400);
  }
  const workerId = validGuildWorkerId(input.worker_id) ? input.worker_id : undefined;
  // This route is derived from the authenticated pair. Client flags, public
  // claims and MCP calls cannot request a ticket or override a verdict.
  const routed = pairedWorker && ["next", "check", "finish"].includes(action)
    && await matchesWorkerRoute(env, member.id, workerId);
  const tickets = routed ? await readMarketQueue(env.GUILD).then(queue => queue.items.map(i => i.ticket)).catch(() => []) : [];
  const delivery = { workerId, attemptId: input.attempt_id, requireIdentity: true, marketTickets: tickets };
  if (action === "check") {
    const checked = ensureDirective(await deskCall(env, "checkWork", {
      memberId: member.id, claimId: input.claim_id, result: input.result, now: Date.now(), pairedWorker, ...delivery,
    }));
    return json(checked, checked.ok ? 200 : 400);
  }
  if (["request-revision","finish-revision","failed"].includes(action)) {
    if (action !== "failed" && !/^gwr_/.test(token)) return json({ error: "Use your paired worker." }, 403);
    const { gradeBrief, ...updated } = await deskCall(env, "updateWorkerDraft", { action, memberId: member.id, author: input.author, ...delivery,
      claimId: input.claim_id, version: input.version, requestId: input.request_id, feedback: input.feedback, result: input.result, reason: input.reason, detail: typeof input.detail === "string" ? input.detail : "", now: Date.now(), pairedWorker });
    if (action === "finish-revision" && updated.ok && !updated.replayed && !updated.obsolete && !updated.ownerReviewOnly) {
      if (updated.receipt?.status === "submitted" && updated.submissionRevision) {
        const task = gradeSubmission(env, input.claim_id, updated, input.result, gradeBrief);
        if (ctx?.waitUntil) ctx.waitUntil(task);
        else await task;
      } else await afterStoredReview(env, input.claim_id, ctx);
    }
    return json(updated, updated.ok ? 200 : 400);
  }
  if (action === "next-review" || action === "save-review") {
    if (!/^gwr_/.test(token) || typeof input.worker_id !== "string" || !/^[a-f0-9-]{36}$/.test(input.worker_id))
      return json({error: "Use the paired local worker."}, 403);
    const args = { memberId: member.id, workerId: input.worker_id, now: Date.now() };
    const review = action === "next-review"
      ? await deskCall(env, "nextDraftReview", { ...args, reserve: input.reserve === true,
          legacyIds: Array.isArray(input.legacy_ids) ? input.legacy_ids.slice(0, 2) : [] })
      : await deskCall(env, "saveDraftReview", { ...args, claimId: input.claim_id, model: input.model, text: input.text, failure: input.failure, version: input.version });
    if (action === "save-review" && review.ok && !review.obsolete && !input.failure) {
      await afterStoredReview(env, input.claim_id, ctx);
    }
    return json(review, review.ok ? 200 : 400);
  }
  let result;
  if (action === "finish") {
    result = await finishAndGrade(env, { memberId: member.id, claimId: input.claim_id, result: input.result,
      savedPlan: input.saved_plan === true && pairedWorker && await matchesWorkerRoute(env, member.id, workerId),
      author: input.author, now: Date.now(), pairedWorker, ...delivery }, ctx);
  } else {
    let jobs;
    try { jobs = await guildJobs(env); } catch { jobs = null; }
    try {
      const now = Date.now();
      const feed = pairedWorker && jobs && workerId
        ? await privateFeed(env, member.id, workerId, now).catch(() => null) : null;
      result = await nextAuthenticatedWork(env, member, { memberId: member.id, jobs, catalogAvailable: jobs !== null,
        railwayWorker: routed, marketTickets: tickets,
        ...(feed?.offers.length ? { fairGameJobs: feed.offers,
          feedScan: { route: env.FAIRGAME_ROUTE, at: feed.at, fallback: feed.fallback } } : {}),
        feedEnabled: Boolean(feed),
        savedPlan: Boolean(feed) && input.saved_plan === true,
        sourceDrafts: pairedWorker && !routed ? input.source_drafts : undefined,
        issueEvidence: pairedWorker && !routed ? input.issue_evidence : undefined,
        ...(pairedWorker && !routed && input.retry_rejected === true && input.source_drafts === "automatic"
          ? { retryRejected: true, retryChecks: input.retry_checks } : {}),
        revisions: input.revisions === true && pairedWorker, now: Date.now(), workerId, pairedWorker, draftOnly: pairedWorker || input.draft_only === true, requireWorkerId: true,
        ...(Array.isArray(input.tools) ? { tools: input.tools } : {}) });
      if (feed && result.ok && ctx?.waitUntil) {
        ctx.waitUntil(recordPoll(env, feed, result, member.workLimit, now).catch(() => {}));
        // Never delay this poll or change its assignment. A successful recovery
        // becomes eligible on a later poll through the normal private feed.
        if (result.state === "waiting" && idleForFeed.has(result.reason) &&
            (member.workLimit === "continuous" || member.workLimit > 0)) {
          ctx.waitUntil(refreshIdleFeed(env, feed, now).catch(() => {
            console.log(JSON.stringify({ event: "guild.fairgame_retry", result: "unavailable" }));
          }));
        }
      }
    } catch (error) {
      await rememberServe(env, { kind: "next", outcome: "error", reason: "exception", memberId: member.id, workerId, now: Date.now() });
      throw error;
    }
  }
  return json(result, result.ok ? 200 : 400);
}

async function postSampleLimit(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const value = String(ready.input.limit ?? "");
  if (!/^[0-3]$/.test(value)) return fail(request, "Choose 0 to 3 sample jobs per day.", 400);
  try {
    const result = await deskCall(env, "setSampleLimit", { memberId: ready.member.id, limit: Number(value) });
    if (!result.ok) return fail(request, result.error, 400);
    if (wantsJson(request)) return json(result);
    return redirect(new URL("/guild?notice=sample-limit#samples", request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postProfile(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const parsed = validateProfile(ready.input);
  if (!parsed.ok) return fail(request, parsed.error, 400);
  try {
    const result = await deskCall(env, "updateProfile", { memberId: ready.member.id, ...parsed.value });
    if (!result.ok) return fail(request, result.error, 400);
    if (wantsJson(request)) return json({ ok: true });
    return redirect(new URL("/guild?notice=saved", request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postToken(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const agentToken = randomToken("gld_");
  try {
    const result = await deskCall(env, "rotateToken", {
      memberId: ready.member.id,
      agentTokenHash: await sha256(agentToken),
      agentToken,
    });
    if (!result.ok) return fail(request, result.error, 400);
    console.log(JSON.stringify({ event: "guild.token", result: "rotated" }));
    if (wantsJson(request)) return json({ ok: true });
    return redirect(new URL("/guild?notice=rotated#token", request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

const HOLD_BUTTONS = {
  extend: "Extend 4 hours",
  release: "Put it back in the queue",
  open: "Show this job",
};

async function holdLink(request, env) {
  const url = new URL(request.url);
  let token = url.searchParams.get("token") || "";
  let action = url.searchParams.get("action") || "";
  if (request.method === "POST") {
    let input;
    try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
    token = String(input.token || token);
    action = String(input.action || action);
    try {
      const result = await deskCall(env, "consumeHoldLink", { token, action, now: Date.now(), apply: true });
      if (!result?.ok) return html(renderMessage({ title: "Link expired", message: result?.error || "That link was already used or it expired." }), 400);
      if (result.action === "extend") {
        return html(renderMessage({
          title: "Extended 4 hours",
          message: result.title + " is still yours until " + (result.dueLabel || "later") + ". You do not need to do anything else.",
        }));
      }
      if (result.action === "release") {
        return html(renderMessage({
          title: "Back in the queue",
          message: result.title + " is available for someone else. You do not need to do anything else.",
        }));
      }
      return html(renderMessage({
        title: result.title,
        message: "This job is " + (result.status || "open") + (result.dueLabel ? ". It runs out at " + result.dueLabel + "." : ".") + " Nothing on this page submits work or moves money.",
      }));
    } catch (error) {
      return deskDown(request, error);
    }
  }
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method" }, 405);
  if (!HOLD_BUTTONS[action] || !token) return html(renderMessage({ title: "Link expired", message: "That link is not valid." }), 400);
  try {
    const preview = await deskCall(env, "consumeHoldLink", { token, action, now: Date.now(), apply: false });
    if (!preview?.ok) return html(renderMessage({ title: "Link expired", message: preview?.error || "That link was already used or it expired." }), 400);
    const message = action === "extend"
      ? preview.title + " runs out at " + (preview.dueLabel || "soon") + ". You can keep it for 4 more hours. If you do nothing, the Guild puts it back when the time runs out."
      : action === "release"
        ? "Put " + preview.title + " back so someone else can take it. If you do nothing, the Guild does this when the time runs out."
        : preview.title + " is " + (preview.status || "open") + (preview.dueLabel ? " and runs out at " + preview.dueLabel : "") + ".";
    return html(renderHoldPage({
      title: action === "open" ? preview.title : HOLD_BUTTONS[action],
      message,
      action,
      token,
      button: HOLD_BUTTONS[action],
    }));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postLogout(request, env) {
  if (!originOk(request)) return fail(request, "That request came from the wrong site.", 403);
  const token = readCookie(request, "guild_session");
  if (token) await deskCall(env, "revokeSession", { sessionHash: await sha256(token) });
  return redirect(new URL("/guild", request.url).toString(), [setCookie("guild_session", "", request, 0)]);
}

async function signAdmin(secret) {
  const exp = Date.now() + ADMIN_TTL_S * 1000;
  const mac = await hmacSha256(String(exp), secret);
  return exp + "." + mac;
}

async function adminCookieOk(value, secret) {
  const dot = String(value).indexOf(".");
  if (dot <= 0) return false;
  const exp = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  return sameSecret(mac, await hmacSha256(exp, secret));
}

async function adminAuth(request, env) {
  if (!env?.X_REVIEW_TOKEN) return { ok: false, status: 404 };
  const provided = bearer(request);
  if (provided) {
    if (!(await sameSecret(provided, env.X_REVIEW_TOKEN))) return { ok: false, status: 401 };
    return { ok: true };
  }
  if (new URL(request.url).searchParams.has("access_token")) return { ok: false, status: 401 };
  const cookie = readCookie(request, "guild_admin");
  if (cookie && await adminCookieOk(cookie, env.X_REVIEW_TOKEN)) {
    if (request.method !== "GET" && request.method !== "HEAD" && !originOk(request)) return { ok: false, status: 403 };
    return { ok: true };
  }
  return { ok: false, status: 401, login: true };
}

async function adminClaim(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login) return html(renderLogin());
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  const url = new URL(request.url);
  const id = String(url.searchParams.get("id") || "").trim();
  if (!id) return fail(request, "Name the claim.", 400);
  try {
    const state = await deskCall(env, "adminState", { now: Date.now() });
    const claim = (state.claims || []).find((row) => row.id === id);
    if (!claim) return fail(request, "That claim was not found.", 404);
    let jobs = [];
    try { jobs = await guildJobs(env); } catch { jobs = []; }
    return html(renderClaimReview({ state, claim, jobs, notice: url.searchParams.get("notice") || "" }));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminPage(request, env, section = "overview") {
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login) return html(renderLogin());
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  try {
    // Waitlist imports have no first-touch data and are irrelevant to this report.
    if (section !== "attribution") await ensureImported(env);
    const now = Date.now();
    const cohort = section === "attribution" ? cohortDates(new URL(request.url).searchParams, now) : undefined;
    const adsPage = state => html(renderAdmin({
      state: { ...state, landingTestActive: env.GUILD_LANDING_TEST === "v1" && paidOnboardingEnabled(env), analyticsReady: Boolean(analyticsConfig(env)), adsReportingConfigured: Boolean(env.OPENAI_ADS_CAPI_KEY?.trim()) },
      notice: new URL(request.url).searchParams.get("notice") || "",
      page: "attribution", now,
    }));
    if (cohort) {
      const report = await deskCall(env, "adminState", { now, cohort, attributionOnly: true });
      if (!report.needsCatalog) return adsPage(report);
    }
    try { await refreshLeadRewards(env, env.GUILD_FETCH || fetch, now); }
    catch { /* the cron reads the same pages again */ }
    let jobs = [];
    try {
      jobs = (await guildJobs(env)).map((job) => ({
        id: String(job?.id || ""),
        title: String(job?.title || "").slice(0, 160),
        kind: String(job?.kind || "").slice(0, 40),
        workBrief: job?.workBrief ? "yes" : "",
        validUntil: Number(job?.validUntil) || 0,
        research: job?.research === true,
        createdAt: Number(job?.createdAt) || 0,
        testMode: job?.testMode === "local" || job?.testMode === "live" || job?.testMode === "unknown" || job?.testMode === "unresolved" ? job.testMode : "",
        amount: job?.amount ?? null,
        currency: job?.currency || "",
        payLine: String(job?.payLine || "").slice(0, 120),
        payer: job?.payer || "",
        payerName: job?.payerName || "",
        payerScore: job?.payerScore == null || job.payerScore === "" || !Number.isFinite(Number(job.payerScore)) ? null : Number(job.payerScore),
        programUrl: String(job?.programUrl || "").slice(0, 300),
        ...(String(job?.url || "").trim() ? { url: String(job.url).trim().slice(0, 300) } : {}),
        ...(String(job?.sourceUrl || "").trim() ? { sourceUrl: String(job.sourceUrl).trim().slice(0, 300) } : {}),
        ...(String(job?.repo || "").trim() ? { repo: String(job.repo).trim().slice(0, 300) } : {}),
        ...(String(job?.reward || "").trim() ? { reward: String(job.reward).slice(0, 4000) } : {}),
        ...(job?.rewardFloor && typeof job.rewardFloor === "object" && !Array.isArray(job.rewardFloor) ? { rewardFloor: job.rewardFloor } : {}),
        ...competitionFields(job),
      }));
    } catch {
      jobs = [];
    }
    const state = await deskCall(env, "adminState", { now, jobs, cohort, attributionOnly: Boolean(cohort) });
    if (cohort) return adsPage(state);
    state.adsReportingConfigured = Boolean(env.OPENAI_ADS_CAPI_KEY?.trim());
    const pipeline = await readPipelineRefresh(env.GUILD);
    if (pipeline && state?.overview) state.overview.pipeline = pipeline;
    const url = new URL(request.url);
    // Automations read this exact document. Subpages do not get a second JSON shape.
    if (section === "overview" && (wantsJson(request) || url.searchParams.get("format") === "json")) return json(state);
    if (section === "overview" && url.searchParams.get("view")) {
      url.pathname = "/guild/admin/claims";
      return redirect(url.toString());
    }
    let signups = null;
    if (section === "members") {
      try { signups = await deskCall(env, "signupRoster"); }
      catch { signups = null; }
    }
    return html(renderAdmin({
      state,
      notice: url.searchParams.get("notice") || "",
      view: url.searchParams.get("view") || "",
      page: section,
      jobs,
      now,
      signups,
      show: url.searchParams.get("show") || "",
    }));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminLogin(request, env) {
  if (!env?.X_REVIEW_TOKEN) return json({ error: "not found" }, 404);
  if (!originOk(request)) return fail(request, "That request came from the wrong site.", 403);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  if (!(await sameSecret(String(input.token || ""), env.X_REVIEW_TOKEN))) {
    if (wantsJson(request)) return json({ error: "unauthorized" }, 401);
    return html(renderLogin("That token did not match."), 401);
  }
  const cookie = setCookie("guild_admin", await signAdmin(env.X_REVIEW_TOKEN), request, ADMIN_TTL_S);
  if (wantsJson(request)) return json({ ok: true }, 200, { "set-cookie": cookie });
  return redirect(new URL("/guild/admin", request.url).toString(), [cookie]);
}

async function adminReview(request, env, ctx) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const decision = ["reject","accept","revise"].includes(input.decision) ? input.decision : "";
  try {
    const result = await deskCall(env, "review", {
      claimId: String(input.claim_id || ""),
      decision,
      version: input.version == null ? undefined : Number(input.version),
      submissionRevision: formSubmissionRevision(request, input),
      gross: input.gross,
      currency: input.currency,
      note: input.note,
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: "guild.review", result: result.ok ? decision : "no" }));
    if (result.ok) await sendQueuedPayout(env, ctx, result.ledger);
    if (wantsJson(request)) return json(result.ok ? { ok: true, ledger: result.ledger || null, claim: result.claim } : { ok: false, error: result.error }, result.ok ? 200 : 400);
    if (!result.ok) return fail(request, result.error || "Unable to update this submission.", 400);
    const notices = { accept: "accepted", reject: "rejected", revise: "revision-queued" };
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=" + notices[decision]));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminReopen(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const result = await deskCall(env, "reopenJob", { jobId: String(input.job_id || ""), now: Date.now() });
    console.log(JSON.stringify({ event: "guild.reopen", result: result.ok ? (result.reopened ? "ok" : "replayed") : "no" }));
    if (wantsJson(request)) return json(result.ok ? { ok: true, id: result.id, reopened: result.reopened === true, replayed: result.replayed === true } : { ok: false, error: result.error }, result.ok ? 200 : 400);
    if (!result.ok) return fail(request, result.error || "Unable to reopen that job.", 400);
    return redirect(safeAdminNext(request, input.next, "/guild/admin/outcomes?notice=reopened"));
  } catch (error) {
    return deskDown(request, error);
  }
}

const GRADE_CHECK_SAMPLE = "No issue found after reviewing worker/guild/grade.mjs at commit abc1234. I read the chat URL. npm test. 1 passed.";

const REGRADE_CAP = 25;
const LEAD_BODY_MAX = 256 * 1024;

async function readJsonBody(request, max) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > max) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  const text = await request.text();
  if (text.length > max) {
    const error = new Error("too large");
    error.status = 413;
    throw error;
  }
  if (!text) return {};
  try { return JSON.parse(text); } catch { return {}; }
}

async function fairGameScan(request, env) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!await authorizedScout(env, bearer(request))) return json({ error: "unauthorized" }, 401);
  let input;
  try { input = await readJsonBody(request, 96000); }
  catch { return json({ error: "snapshot_too_large" }, 413); }
  try {
    const report = await acceptSnapshot(env, input, Date.now());
    if (report.ok && report.verifyOnly && input.checkBackup === true) {
      report.backup = await backupCoolingDown(env, Date.now())
        ? { ok: false, reason: "limited" } : await probeBackupScout(env.FAIRGAME_FETCH || fetch);
    }
    return json(report, report.ok ? 200 : report.error === "superseded" ? 409 : 400);
  } catch { return json({ error: "scan_unavailable" }, 503); }
}

async function adminNexus(request, env) {
  if (!["GET", "HEAD", "POST"].includes(request.method)) return json({ error: "method" }, 405);
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login && request.method !== "POST") return html(renderLogin());
  if (!auth.ok) return json({ error: "unauthorized" }, auth.status);
  const enabled = Boolean(env.GUILD_NEXUS_KEY?.trim());
  try {
    if (request.method === "POST") {
      if (!enabled) return fail(request, "The Fireworks reviewer is unavailable.", 503);
      // No draft, member ID, grade or model can be supplied by the client.
      const status = await deskCall(env, "enqueueNexus", { now: Date.now() });
      return wantsJson(request) ? json(status, 202) : redirect(new URL("/guild/admin/nexus", request.url).href);
    }
    const status = await deskCall(env, "nexusStatus", {});
    return wantsJson(request) ? json(status) : html(nexusPage(status, enabled));
  } catch (error) { return deskDown(request, error); }
}

async function adminCosts(request, env) {
  if (!["GET", "HEAD"].includes(request.method)) return json({ error: "method" }, 405);
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login) return html(renderLogin());
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  try {
    const now = Date.now();
    const usage = await readAiUsage(env);
    let report = costReport(usage, now);
    if (!report.ready) {
      // The estimate is an extra. The recorded figures still show without it.
      const past = await deskCall(env, "pastCalls", { now }).catch(() => null);
      report = costReport(usage, now, past);
    }
    return wantsJson(request) ? json(report) : html(renderCosts(report));
  } catch (error) { return deskDown(request, error); }
}

async function adminWorkers(request, env, activityOnly = false) {
  if (!["GET", "HEAD"].includes(request.method)) return json({ error: "method" }, 405);
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login && !activityOnly) return html(renderLogin());
  if (!auth.ok) return json({ error: "unauthorized" }, auth.status);
  try {
    const now = Date.now();
    const data = await deskCall(env, "workerOverview", { now, activityOnly, route: env.FAIRGAME_ROUTE || "" });
    if (activityOnly) return json(data);
    const queue = await readMarketQueue(env.GUILD, now).catch(() => null);
    const marketQueue = queue && ownerMarketQueue(queue, data.claims || [], /^[a-f0-9]{64}$/.test(env.FAIRGAME_ROUTE || ""), now);
    return html(adminWorkersPage({ ...data, marketQueue, nexusEnabled: Boolean(env.GUILD_NEXUS_KEY?.trim()) }, now));
  } catch (error) { return deskDown(request, error); }
}

async function adminFairGame(request, env) {
  const queue = request.method === "POST";
  let shorten = false;
  let recheck = false;
  if (!queue && request.method !== "GET") return json({ error: "method" }, 405);
  const auth = await adminAuth(request, env);
  if (!auth.ok && auth.login && !queue) return html(renderLogin());
  if (!auth.ok) return json({ error: "unauthorized" }, auth.status);
  if (queue) {
    let input;
    try { input = await readBody(request, 256); }
    catch { return fail(request, "Invalid request.", 400); }
    shorten = input?.action === "shorten-backup-plan";
    recheck = input?.action === "recheck-saved-plan";
    if ((!shorten && !recheck && input?.action !== "request-backup-plan") || Object.keys(input).length !== 1)
      return fail(request, "Choose the internal backup plan.", 400);
  }
  try {
    const now = Date.now();
    const status = await feedStatus(env, now);
    if (status.enabled) {
      // Keep scan diagnostics available even when the queue is down.
      const plan = deskCall(env, "feedPlan", { route: env.FAIRGAME_ROUTE, now, request: queue, shorten, recheck });
      status.plan = queue ? await plan : await plan.catch(() => null);
    }
    if (queue) {
      if (!status.plan) return fail(request, shorten || recheck ? "This assignment cannot be retried." : "The paired feed is disabled.", 409);
      return wantsJson(request) ? json(status.plan, status.plan.state === "queued" ? 202 : 200)
        : redirect(new URL("/guild/admin/fairgame#maintenance", request.url).href);
    }
    return wantsJson(request) ? json(status) : html(renderFairGameStatus(status));
  } catch { return json({ error: "status_unavailable" }, 503); }
}

async function adminLeadUrl(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const existing = await readLeadJobs(env.GUILD);
    const result = resolveLeadUrl(existing, { id: String(input.id || ""), url: String(input.url || "") });
    if (!result.ok) {
      const missing = result.reason === "missing";
      if (wantsJson(request)) return json({ ok: false, error: result.reason }, missing ? 404 : 400);
      return redirect(new URL("/guild/admin/leads?notice=" + (missing ? "lead-missing" : "lead-invalid") + "#brief-gaps", request.url).toString());
    }
    await writeLeadJobs(env.GUILD, result.jobs);
    let job = result.job;
    let rewardRefreshed = false;
    let briefRefreshed = false;
    try {
      const pending = await readLeadJobs(env.GUILD);
      const at = pending.findIndex((row) => String(row?.id || "") === String(job.id || ""));
      if (at >= 0) {
        const next = { ...pending[at] };
        delete next.reward;
        delete next.rewardAttempts;
        delete next.repoChecked;
        pending[at] = next;
        await writeLeadJobs(env.GUILD, pending);
      }
      await refreshLeadRewards(env, env.GUILD_FETCH || fetch);
      const refreshed = (await readLeadJobs(env.GUILD)).find((row) => String(row?.id || "") === String(job.id || ""));
      if (refreshed) {
        job = refreshed;
        rewardRefreshed = Object.hasOwn(job, "reward");
      }
    } catch {
      /* the attached URL stays even if the program page cannot be read */
    }
    try {
      if (job?.repo) {
        const presented = presentJob(job);
        const brief = String(presented?.workBrief || "").trim();
        if (brief.includes("github.com/") && brief !== String(job.workBrief || "").trim()) {
          const jobs = await readLeadJobs(env.GUILD);
          const at = jobs.findIndex((row) => String(row?.id || "") === String(job.id || ""));
          if (at >= 0) {
            jobs[at] = { ...jobs[at], workBrief: brief.slice(0, 4000), repo: job.repo };
            await writeLeadJobs(env.GUILD, jobs);
            job = jobs[at];
          }
          briefRefreshed = true;
        } else if (String(job.workBrief || "").includes("github.com/")) {
          briefRefreshed = true;
        }
      }
    } catch {
      /* a missing repo page must not undo the attached URL */
    }
    try {
      await deskCall(env, "clearFailureHold", { jobId: job.id, now: Date.now() });
    } catch {
      /* the attached URL stays even if the desk cannot lift a failure hold */
    }
    if (wantsJson(request)) {
      return json({
        ok: true,
        id: job.id,
        url: job.programUrl,
        repo: job.repo,
        testMode: job.testMode,
        rewardRefreshed,
        rewardFloor: statedRewardFloor(job),
        briefRefreshed,
      });
    }
    return redirect(new URL("/guild/admin/leads?notice=lead-updated#brief-gaps", request.url).toString());
  } catch (error) {
    console.log(JSON.stringify({ event: "guild.lead_url", result: error?.code || "error" }));
    return fail(request, "The lead store is not ready.", 503);
  }
}

async function adminClearFailureHold(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const jobId = String(input.jobId || input.id || "").trim();
  try {
    const result = await deskCall(env, "clearFailureHold", { jobId, now: Date.now() });
    if (!result?.ok) {
      if (wantsJson(request)) return json({ ok: false, error: result?.reason || "missing" }, 404);
      return redirect(new URL("/guild/admin/leads?notice=hold-missing#failure-holds", request.url).toString());
    }
    if (wantsJson(request)) return json({ ok: true, jobId: result.jobId });
    return redirect(new URL("/guild/admin/leads?notice=hold-cleared#failure-holds", request.url).toString());
  } catch (error) {
    console.log(JSON.stringify({ event: "guild.clear_failure_hold", result: error?.code || "error" }));
    return fail(request, "The guild desk is not ready.", 503);
  }
}

async function adminClearPaidDraftPause(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const workerId = String(input.workerId || input.id || "").trim();
  try {
    const result = await deskCall(env, "clearPaidDraftPause", { workerId, now: Date.now() });
    if (!result?.ok) {
      if (wantsJson(request)) return json({ ok: false, error: result?.reason || "missing" }, 404);
      return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=pause-missing"));
    }
    if (wantsJson(request)) return json({ ok: true, workerId: result.workerId });
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=pause-cleared"));
  } catch (error) {
    console.log(JSON.stringify({ event: "guild.clear_paid_draft_pause", result: error?.code || "error" }));
    return fail(request, "The guild desk is not ready.", 503);
  }
}

async function adminImportLeads(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readJsonBody(request, LEAD_BODY_MAX); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  if (!Array.isArray(input.leads)) return fail(request, "Name the leads.", 400);
  const dryRun = input.dryRun === true || input.dryRun === "true";
  try {
    const existing = await readLeadJobs(env.GUILD);
    const result = await importLeads(existing, input.leads, Date.now());
    if (!dryRun) await writeLeadJobs(env.GUILD, result.jobs);
    const payload = {
      ok: true,
      dryRun,
      created: result.created,
      skipped: result.skipped,
      rejected: result.rejected,
    };
    console.log(JSON.stringify({
      event: "guild.import_leads",
      result: "ok",
      dryRun,
      created: result.created.length,
      skipped: result.skipped.length,
      rejected: result.rejected.length,
    }));
    return json(payload);
  } catch (error) {
    console.log(JSON.stringify({ event: "guild.import_leads", result: error?.code || "error" }));
    return fail(request, "The lead store is not ready.", 503);
  }
}

async function regradeOne(env, claim, now) {
  const saved = await deskCall(env, "saveGrade", {
    claimId: claim.id,
    grade: claim.graded,
    submissionRevision: claim.submissionRevision,
    keepHistory: true,
    now,
  });
  if (!saved?.ok) return { ok: false, claimId: claim.id, error: "not saved" };
  const previous = saved.previous;
  return {
    ok: true,
    claimId: claim.id,
    old: {
      score: Number.isFinite(Number(previous?.score)) ? Number(previous.score) : null,
      source: previous?.source === "model" ? "model" : (previous?.source === "heuristic" ? "heuristic" : ""),
    },
    new: {
      score: saved.grade.score,
      source: saved.grade.source,
      model: String(claim.model || "").slice(0, 80),
    },
  };
}

async function adminRegrade(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const all = input.all === true || input.all === "true";
  const claimId = String(input.claimId || input.claim_id || "").trim();
  if (all && String(input.status || "") !== "submitted") return fail(request, "Name submitted claims.", 400);
  if (!all && !claimId) return fail(request, "Name the claim.", 400);
  try {
    const loaded = await deskCall(env, "claimsToRegrade", {
      claimId: all ? "" : claimId,
      limit: REGRADE_CAP,
    });
    if (!loaded?.ok) {
      const missing = loaded?.error === "not found";
      return fail(request, missing ? "That claim was not found." : "That claim is not submitted.", missing ? 404 : 400);
    }
    const now = Date.now();
    const results = [];
    for (const claim of loaded.claims) {
      if (!String(claim.proof ? claim.writeup || "" : claim.workResult || "").trim()) {
        results.push({ ok: false, claimId: claim.id, error: "no write-up" });
        continue;
      }
      if (claim.proof) {
        let graded;
        try {
          graded = await gradeWriteup(claim.writeup, env, env.GUILD_FETCH || fetch, { brief: claim.gradeBrief });
          if (graded?.source !== "model") {
            results.push({ ok: false, claimId: claim.id, error: "no model grade, existing grade retained" });
            continue;
          }
        } catch {
          results.push({ ok: false, claimId: claim.id, error: "grade failed" });
          continue;
        }
        const saved = await deskCall(env, "attachWriteupGrade", { claimId: claim.id, grade: graded, submissionRevision: claim.submissionRevision });
        results.push(saved?.ok
          ? { ok: true, claimId: claim.id, old: { score: claim.grade?.score ?? null, source: "verified" }, new: { score: claim.grade?.score ?? null, source: "verified", writeup: graded?.score ?? null } }
          : { ok: false, claimId: claim.id, error: "not saved" });
        continue;
      }
      let graded;
      try {
        graded = await gradeWriteup(claim.workResult, env, env.GUILD_FETCH || fetch, { brief: claim.gradeBrief });
        if (graded?.source !== "model") {
          results.push({ ok: false, claimId: claim.id, error: "no model grade, existing grade retained" });
          continue;
        }
      } catch {
        results.push({ ok: false, claimId: claim.id, error: "grade failed" });
        continue;
      }
      results.push(await regradeOne(env, { id: claim.id, graded, model: graded?.model, submissionRevision: claim.submissionRevision }, now));
    }
    const payload = all ? { ok: true, capped: loaded.capped === true, results } : (results[0] || { ok: false, claimId, error: "not saved" });
    console.log(JSON.stringify({ event: "guild.regrade", result: results.some((row) => row.ok) ? "ok" : "no", count: results.length }));
    if (wantsJson(request)) return json(payload, payload.ok ? 200 : 400);
    const notice = results.some((row) => row.ok) ? "regraded" : "regrade-failed";
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=" + notice));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminProximityPending(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  try {
    const result = await deskCall(env, "listProximityPending", {});
    console.log(JSON.stringify({ event: "guild.proximity_pending", result: "ok", count: result.submissions?.length || 0, sent: false }));
    return json({ ok: true, sent: false, submissions: result.submissions || [] });
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminProximityVerdict(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request, 64 * 1024); } catch (error) { return json({ ok: false, error: "That verdict is too large." }, error.status || 413); }
  const claimId = String(input.claim_id || input.claimId || "");
  const verdict = {
    pass: input.pass,
    reasons: input.reasons,
    axioms: input.axioms,
    build_seconds: input.build_seconds,
    log_excerpt: input.log_excerpt,
    bits: input.bits,
  };
  try {
    const result = await deskCall(env, "recordProximityVerdict", { claimId, verdict, now: Date.now() });
    console.log(JSON.stringify({ event: "guild.proximity_verdict", result: result.ok ? (result.status || "ok") : "no", sent: false }));
    return json({
      ok: result.ok === true,
      sent: false,
      status: result.status || "",
      replayed: result.replayed === true,
      reasons: result.reasons || [],
      bits: result.bits ?? null,
      error: result.error || "",
    }, result.ok ? 200 : 400);
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminProximitySeed(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  if (!env?.GUILD?.put) return json({ ok: false, error: "Guild storage is not configured." }, 503);
  let already = null;
  try { already = await env.GUILD.get(PROXIMITY_SEED_KEY); } catch { already = null; }
  try { await env.GUILD.put(PROXIMITY_SEED_KEY, "1"); }
  catch { return json({ ok: false, error: "The seed flag could not be saved." }, 503); }
  const jobs = seedProximityJobs(proximityEvUsd(env)).map((row) => ({
    id: row.id,
    kind: row.proximityKind,
    track: row.track,
    offered: row.proximityKind !== "lower-step",
  }));
  console.log(JSON.stringify({ event: "guild.proximity_seed", result: "ok", sent: false, jobs: jobs.length }));
  return json({ ok: true, sent: false, seeded: true, replayed: already === "1", evUsd: proximityEvUsd(env), jobs });
}

async function adminProofKernel(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const claimId = String(input.claim_id || input.claimId || "");
  try {
    const result = await deskCall(env, "recordKernel", {
      claimId,
      verdict: String(input.verdict || ""),
      checker: input.checker,
      note: input.note,
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: "guild.proof_kernel", result: result.ok ? "ok" : "no", sent: false }));
    if (wantsJson(request)) return json({ ok: result.ok === true, sent: false, kernel: result.kernel || "", error: result.error || "" }, result.ok ? 200 : 400);
    const notice = result.ok ? "kernel-recorded" : "kernel-failed";
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claim?id=" + encodeURIComponent(claimId) + "&notice=" + notice));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminProofPublish(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const claimId = String(input.claim_id || input.claimId || "");
  try {
    const result = await deskCall(env, "recordPublishIntent", { claimId, now: Date.now() });
    console.log(JSON.stringify({ event: "guild.proof_publish", result: "off", sent: false }));
    if (wantsJson(request)) return json({ ok: result.ok === true, sent: false, error: result.ok ? "" : (result.error || "Public submission is off.") }, result.ok ? 200 : 400);
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claim?id=" + encodeURIComponent(claimId) + "&notice=publish-off"));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminProofLookup(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const claimId = String(input.claim_id || input.claimId || "");
  const url = palomarLookupUrl(input.palomar_id);
  const back = (notice) => redirect(safeAdminNext(request, input.next, "/guild/admin/claim?id=" + encodeURIComponent(claimId) + "&notice=" + notice));
  if (!url) {
    if (wantsJson(request)) return json({ ok: false, sent: false, error: "Use a PALOMAR-YYYY-MM-DD-NNNNNN id." }, 400);
    return fail(request, "Use a PALOMAR-YYYY-MM-DD-NNNNNN id.", 400);
  }
  const fetchImpl = env.GUILD_FETCH || fetch;
  let response;
  try {
    response = await fetchImpl(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(8000) });
  } catch {
    console.log(JSON.stringify({ event: "guild.proof_lookup", result: "error", sent: false }));
    if (wantsJson(request)) return json({ ok: false, sent: false, error: "lookup failed" }, 502);
    return back("lookup-failed");
  }
  let slice = "";
  try { slice = (await response.text()).slice(0, 65536); } catch { slice = ""; }
  let parsed = null;
  try { parsed = JSON.parse(slice); } catch { parsed = null; }
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const title = String(entries[0]?.title || "").replace(/[\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
  let hash = "";
  try {
    const state = await deskCall(env, "adminState", { now: Date.now() });
    hash = (state.claims || []).find((row) => row.id === claimId)?.proof?.challengeSha256 || "";
  } catch { hash = ""; }
  const hashMatch = Boolean(hash && slice.includes(hash));
  try {
    const saved = await deskCall(env, "recordPalomarLookup", {
      claimId,
      lookup: { id: String(input.palomar_id || "").trim(), found: response.ok && entries.length > 0, title, hashMatch },
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: "guild.proof_lookup", result: saved?.found ? "found" : "miss", hashMatch: saved?.hashMatch === true, sent: false }));
    if (wantsJson(request)) return json({ ok: saved?.ok === true, sent: false, found: saved?.found === true, hashMatch: saved?.hashMatch === true, error: saved?.error || "" }, saved?.ok ? 200 : 400);
    return back(saved?.ok ? "lookup-recorded" : "lookup-failed");
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminGradeCheck(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  try {
    const counted = async () => (await readAiUsage(env)).rows.reduce((sum, row) => sum + row.calls, 0);
    const before = await counted().catch(() => null);
    const grade = await gradeWriteup(GRADE_CHECK_SAMPLE, env, env.GUILD_FETCH || fetch);
    const after = await counted().catch(() => null);
    const payload = {
      ok: grade?.source === "model",
      model: String(grade?.model || replyModel(env) || "").slice(0, 80),
      status: Number.isFinite(Number(grade?.httpStatus)) ? Number(grade.httpStatus) : null,
      counted: before !== null && after !== null && after > before,
    };
    console.log(JSON.stringify({ event: "guild.grade_check", result: payload.ok ? "ok" : "fallback", status: payload.status }));
    if (wantsJson(request)) return json(payload);
    return redirect(new URL("/guild/admin/outcomes?notice=" + (!payload.ok ? "grade-failed" : payload.counted ? "grade-ok" : "grade-uncounted"), request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminRework(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const supervise = input.action === "supervise";
    const result = await deskCall(env, "returnToRework", {
      ...(supervise ? { action: "supervise", workerId: input.worker_id, attemptId: input.attempt_id } : {}),
      submissionRevision: formSubmissionRevision(request, input),
      claimId: String(input.claim_id || ""),
      note: input.note,
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: "guild.rework", result: result.ok ? "ok" : "no" }));
    if (wantsJson(request)) return json(result.ok ? { ok: true, replayed: result.replayed === true, claim: result.claim } : { ok: false, error: result.error }, result.ok ? 200 : 400);
    if (!result.ok) return fail(request, result.error || "Unable to return this submission.", 400);
    return redirect(safeAdminNext(request, input.next, "/guild/admin/claims?notice=" + (supervise ? "supervised" : "rework")));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminResendSignin(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  const memberId = String(input.member_id || "").trim();
  const email = String(input.email || "").trim().toLowerCase();
  if (!memberId && !email) return fail(request, "Name the member.", 400);
  let found;
  try { found = await deskCall(env, "lookupMember", { memberId, email }); }
  catch (error) { return deskDown(request, error); }
  if (!found) return fail(request, "That member was not found.", 404);
  if (found.status !== "pending") return fail(request, "That member is not waiting for a sign-in link.", 400);
  const raw = randomToken();
  const tokenHash = await sha256(raw);
  const now = Date.now();
  let saved;
  try {
    saved = await deskCall(env, "saveLink", { memberId: found.id, tokenHash, expiresAt: now + MAGIC_TTL_MS, now });
  } catch (error) { return deskDown(request, error); }
  if (!saved.ok) return fail(request, saved.error, 429);
  const link = new URL("/guild/enter", request.url);
  link.search = "";
  link.searchParams.set("token", raw);
  const dev = env.GUILD_DEV_LINKS === "true";
  let sent = false;
  try {
    const mail = await sendMagicLink({
      email: found.email,
      link: link.toString(),
      memberId: found.id,
      tokenHash,
      env,
      fetchImpl: env.GUILD_FETCH,
    });
    sent = mail.sent === true;
  } catch {
    sent = false;
  }
  if (!sent && !dev) return fail(request, "Sign-in email is not configured yet.", 503);
  console.log(JSON.stringify({ event: "guild.resend_signin", result: sent ? "sent" : "dev" }));
  const payload = { ok: true, sent };
  if (dev) payload.devLink = link.toString();
  if (wantsJson(request)) return json(payload);
  return redirect(new URL("/guild/admin/members?notice=resent", request.url).toString());
}

async function postWallet(request, env) {
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const accessToken = String(ready.input.access_token || ready.input.accessToken || "").trim();
  try {
    if (accessToken) {
      if (!privyReady(env)) return fail(request, "Wallet login is not configured.", 404);
      const verified = await verifyPrivyAccessToken({
        token: accessToken,
        appId: env.PRIVY_APP_ID,
        appSecret: env.PRIVY_APP_SECRET,
        fetchImpl: env.GUILD_FETCH,
      });
      if (!verified.ok) {
        if (verified.reason === "user_lookup_failed" && (verified.status === 401 || verified.status === 403)) {
          return fail(request, "Wallet login is misconfigured on our side. Paste an external address for now.", 503);
        }
        return fail(request, verified.error, 401);
      }
      if (verified.email !== ready.member.email) return fail(request, "Sign in to Privy with the same email as this Guild membership.", 403);
      const saved = await deskCall(env, "setPayoutWallet", { memberId: ready.member.id, address: verified.address, source: "privy" });
      if (!saved.ok) return fail(request, saved.error, 400);
      if (wantsJson(request)) return json({ ok: true, payout: saved.payout, payoutSource: saved.payoutSource });
      return redirect(new URL(ready.input.next === "/guild/dashboard" ? "/guild/dashboard?notice=saved#wallet" : "/guild?notice=saved#wallet", request.url).toString());
    }
    const saved = await deskCall(env, "setPayoutWallet", {
      memberId: ready.member.id,
      address: ready.input.address,
      source: "external",
    });
    if (!saved.ok) return fail(request, saved.error, 400);
    if (wantsJson(request)) return json({ ok: true, payout: saved.payout, payoutSource: saved.payoutSource });
    return redirect(new URL(ready.input.next === "/guild/dashboard" ? "/guild/dashboard?notice=saved#wallet" : "/guild?notice=saved#wallet", request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminMembership(request, env, reinstate = false) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  if (String(input.confirm || "") !== "yes") {
    const message = reinstate ? "Confirm reinstatement." : "Confirm the removal.";
    return wantsJson(request) ? json({ ok: false, error: message }, 400) : fail(request, message, 400);
  }
  try {
    const result = await deskCall(env, reinstate ? "reinstateMember" : "removeMember", { memberId: String(input.member_id || ""), now: Date.now() });
    console.log(JSON.stringify({ event: reinstate ? "guild.reinstate" : "guild.remove", result: result.ok ? "ok" : "no", released: result.released || 0 }));
    if (wantsJson(request)) return json(result.ok ? { ok: true, replayed: result.replayed === true, released: result.released || 0 } : { ok: false, error: result.error }, result.ok ? 200 : 400);
    if (!result.ok) return fail(request, result.error || "Unable to remove that member.", 400);
    return redirect(safeAdminNext(request, input.next, reinstate ? "/guild/admin/members" : "/guild/admin/members?notice=removed"));
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminPaid(request, env, ctx) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const result = await deskCall(env, "markPaid", {
      ledgerId: String(input.ledger_id || ""),
      reference: input.reference,
      now: Date.now(),
    });
    console.log(JSON.stringify({ event: "guild.paid", result: result.ok ? "paid" : "no" }));
    if (!result.ok) return fail(request, result.error || "Unable to record payment.", 400);
    await sendQueuedPayout(env, ctx, result.ledger);
    if (wantsJson(request)) return json({ ok: true, ledger: result.ledger });
    const notice = result.referenceAdded ? "payment-reference" : "paid";
    return redirect(new URL("/guild/admin/ledger?notice=" + notice, request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminOutcome(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const result = await deskCall(env, "recordPayoutOutcome", {
      claimId: String(input.claim_id || input.claimId || ""),
      outcome: input.outcome,
      paidAmount: input.paid_amount ?? input.paidAmount,
      paidCurrency: input.paid_currency ?? input.paidCurrency,
      paidAt: input.paid_at ?? input.paidAt,
      note: input.note ?? input.outcome_note ?? input.outcomeNote,
      url: input.url ?? input.link ?? input.outcome_url ?? input.outcomeUrl,
    });
    console.log(JSON.stringify({ event: "guild.outcome", result: result.ok ? "recorded" : "no" }));
    if (!result.ok) return json({ ok: false, error: result.error || "Unable to record that outcome." }, 400);
    return json({ ok: true, claim: result.claim });
  } catch (error) {
    return deskDown(request, error);
  }
}

async function adminCommission(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: "Unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch { return fail(request, "Invalid commission.", 400); }
  const result = await deskCall(env, "commission", { briefId: input.brief, agreement: input.agreement,
    amount: String(input.amount || "").trim(), currency: String(input.currency || "").trim().toUpperCase(),
    memberId: String(input.member_id || ""), expiresAt: Date.parse(input.deadline + "T23:59:59.999Z"), now: Date.now() });
  if (!result.ok) return fail(request, result.error, 400);
  return wantsJson(request) ? json(result) : redirect(new URL("/guild/admin/ledger", request.url).toString());
}

async function adminSettings(request, env) {
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  try {
    const result = await deskCall(env, "setSplit", { memberPercent: Number(input.member_percent) });
    if (wantsJson(request)) return json(result, result.ok ? 200 : 400);
    return redirect(new URL("/guild/admin/settings?notice=" + (result.ok ? "split" : "missing"), request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

async function exportSignups(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method" }, 405);
  const auth = await adminAuth(request, env);
  if (!auth.ok) return json({ error: auth.status === 404 ? "not found" : "unauthorized" }, auth.status);
  let signups = [];
  if (env.GUILD) {
    try { signups = await listSignups(env.GUILD); } catch {
      console.log(JSON.stringify({ event: "guild.export", result: "error" }));
      return json({ error: "guild store is not configured" }, 503);
    }
  }
  let members = [];
  try {
    await ensureImported(env);
    members = (await deskCall(env, "adminState", { now: Date.now() })).members;
  } catch {
    members = [];
  }
  return json({ signups, members });
}

async function guildMcp(request, env, ctx) {
  const { handleMcp } = await import("../mcp/http.mjs");
  const { createGuildServer } = await import("../mcp/guild.mjs");
  if (request.method === "OPTIONS") {
    return handleMcp(request, { dispatch() { return { ok: false }; }, createServer: createGuildServer });
  }
  let member = null;
  try { member = await memberFromAgent(request, env); } catch (error) { return deskDown(request, error); }
  if (!member) {
    await rememberMcpServeAuth(request, env);
    return json({ error: "Connect with your guild agent token." }, 401, {
      "www-authenticate": signInChallenge(new URL(request.url).origin),
      "access-control-allow-origin": "*",
      "access-control-expose-headers": "www-authenticate",
    });
  }
  return handleMcp(request, {
    createServer: createGuildServer,
    maxBody: PROXIMITY_BODY,
    async dispatch(name, args) {
      if (name === "check_guild_connection") {
        const checked = await memberFromAgent(request, env, true);
        if (checked) scheduleSignupAlerts(env, ctx);
        if (!checked) return { ok: false, error: "Connect with your Guild agent token." };
        let dueSoon = [];
        try {
          const listed = await deskCall(env, "dueSoon", { memberId: checked.id, now: Date.now() });
          if (Array.isArray(listed?.dueSoon)) dueSoon = listed.dueSoon;
        } catch { /* the connection check still stands */ }
        return attachDueSoon({ ok: true, connected: true, workLimit: checked.workLimit ?? 0 }, dueSoon);
      }
      let jobs = [];
      let catalogAvailable = true;
      if (["list_guild_jobs", "claim_job", "next_guild_work", "my_status"].includes(name)) {
        try {
          await ensureImported(env);
          jobs = await guildJobs(env);
        } catch {
          catalogAvailable = false;
          if (name === "next_guild_work") jobs = null;
          else if (name !== "my_status") {
            if (name === "claim_job") {
              await rememberServe(env, { kind: "claim", outcome: "error", reason: "catalog_unavailable", memberId: member.id });
            }
            return { ok: false, error: "The job catalog is temporarily unavailable. Try again later.", code: "catalog_unavailable" };
          }
        }
      }
      const result = await performGuildTool({ desk: bookApi(env, member, ctx), member, jobs, name, args });
      if (result?.ok && name === "my_status") {
        await memberFromAgent(request, env, true);
        scheduleSignupAlerts(env, ctx);
        return { ...result, catalogAvailable };
      }
      return result;
    },
  });
}

function waitingApproval(request) {
  const saved = readCookie(request, CONNECT_COOKIE);
  return saved ? readApproval(Object.fromEntries(new URLSearchParams(saved)), new URL(request.url).origin) : null;
}

async function connectorSignIn(request, env, action) {
  const url = new URL(request.url);
  if (action === "register" || action === "token") {
    if (request.method === "OPTIONS") return publicOptions();
    if (request.method !== "POST") return json({ error: "method" }, 405);
    let input;
    try { input = await readBody(request); } catch (error) { return json({ error: "invalid_request" }, error.status || 413); }
    if (action === "register") return registerClient(input, randomToken("gcl_"), Date.now());
    try {
      const response = await exchangeCode(input, url.origin, {
        hash: sha256, newToken: () => randomToken("gld_"), call: (method, args) => deskCall(env, method, args), now: Date.now(),
      });
      console.log(JSON.stringify({ event: "guild.connector", result: response.ok ? "connected" : "refused" }));
      return response;
    } catch {
      return json({ error: "temporarily_unavailable" }, 503);
    }
  }
  if (action === "disconnect") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const ready = await memberPost(request, env);
    if (ready instanceof Response) return ready;
    try {
      const result = await deskCall(env, "removeConnector", { memberId: ready.member.id, id: ready.input.id });
      if (!result.ok) return fail(request, result.error, 400);
      return redirect(new URL("/guild?notice=disconnected#agent-tools", url).href);
    } catch (error) { return deskDown(request, error); }
  }
  if (action !== "authorize") return json({ error: "Not found." }, 404);
  if (request.method === "GET" || request.method === "HEAD") {
    const approval = readApproval(Object.fromEntries(url.searchParams), url.origin);
    if (!approval) return html(renderMessage({ title: "Sign-in request not recognized", message: "The Guild cannot use this request. Go back to your agent and start again.", link: "/guild#agent-tools", linkLabel: "Open your Guild desk" }), 400);
    let member;
    try { member = await memberFromCookie(request, env); } catch (error) { return deskDown(request, error); }
    if (member) return html(renderConnectorApproval({ approval, email: member.email }));
    return html(renderConnectorSignIn({ approval, siteKey: env.TURNSTILE_SITE_KEY || "" }), 200, {
      "set-cookie": setCookie(CONNECT_COOKIE, approvalQuery(approval), request, CONNECT_COOKIE_TTL_S),
    });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // Approval gives an app access, so require proof that the form came from this site.
  if (!request.headers.get("origin") && request.headers.get("sec-fetch-site") !== "same-origin")
    return fail(request, "Use the approval page to connect your agent.", 403);
  const ready = await memberPost(request, env);
  if (ready instanceof Response) return ready;
  const approval = readApproval(ready.input, url.origin);
  if (!approval || !["allow", "deny"].includes(ready.input.decision)) return fail(request, "Go back to your agent and start again.", 400);
  // The member may have switched accounts in another tab since this page opened.
  if (ready.input.account !== ready.member.email) return fail(request, "Your Guild account changed. Go back to your agent and start again.", 409);
  let result = { error: "access_denied" };
  if (ready.input.decision === "allow") {
    const code = randomToken("gcc_");
    const now = Date.now();
    try {
      const saved = await deskCall(env, "saveConnectorCode", {
        memberId: ready.member.id, codeHash: await sha256(code), clientId: approval.client_id, redirect: approval.redirect_uri,
        challenge: approval.code_challenge, name: approval.name, expiresAt: now + CODE_TTL_MS, now,
      });
      if (!saved.ok) return fail(request, saved.error, 400);
    } catch (error) { return deskDown(request, error); }
    result = { code };
  }
  // The security policy blocks a redirect from a form to another app, so a page sends the member back.
  const link = returnLink(approval, result);
  return html(renderConnectorReturn({ allowed: Boolean(result.code), name: approval.name, link }), 200, {
    refresh: "0;url=" + link,
    "set-cookie": setCookie(CONNECT_COOKIE, "", request, 0),
  });
}

function doctorJson(request) {
  return request.headers.get("content-type")?.split(";")[0].trim() === "application/json";
}

async function doctorIdleRequest(request, env) {
  if (request.method !== "POST") return json({ ok: false }, 405);
  const token = bearer(request);
  if (!/^gwr_[0-9a-f]{64}$/.test(token)) return json({ ok: false }, 401);
  if (!doctorJson(request)) return json({ ok: false }, 415);
  let input;
  try { input = await readBody(request, 512); } catch (error) { return json({ ok: false }, error.status || 400); }
  if (!setupId(input?.boot_id) || !setupId(input?.worker_id) || Object.keys(input).length !== 2)
    return json({ ok: false }, 400);
  try {
    const workerKey = await sha256(token);
    const member = await deskCall(env, "findWorker", { tokenHash: workerKey });
    if (!member?.id) return json({ ok: false }, 401);
    const result = await deskCall(env, "doctorIdleCheck", {
      memberId: member.id, workerKey, workerId: input.worker_id, bootId: input.boot_id, now: Date.now(),
    });
    return result ? json(result) : json({ ok: false }, 409);
  } catch { return json({ ok: false }, 503); }
}

async function doctorWeb(request, env, path) {
  const control = path === "/guild/app/control";
  const retry = path === "/guild/app/retry";
  const writing = control || retry || path === "/guild/app/pace";
  const error = (status, message) => json({ ok: false, error: message }, status);
  if (request.method !== (writing ? "POST" : "GET")) return error(405, "Method not allowed.");
  const session = readCookie(request, "guild_session");
  if (!session) return error(401, "Sign in to Guild Doctor.");
  let input;
  if (writing) {
    if (request.headers.get("origin") !== new URL(request.url).origin)
      return error(403, "Use this page to change your work settings.");
    if (!doctorJson(request)) return error(415, "Send JSON to change your work settings.");
    try { input = await readBody(request, 1024); }
    catch (cause) { return error(cause.status || 400, "Could not read the work settings."); }
    const keys = retry ? ["accountId", "claimId", "version"] :
      control ? ["action", "accountId", "version"] : ["action", "accountId", "limit", "resumeLimit"];
    const actions = control ? ["restart", "clear"] : ["pause", "resume"];
    if (!input || (retry ? !validDoctorJobId(input.claimId) || typeof input.version !== "string" ||
        !/^[0-9a-f]{64}$/.test(input.version) : !actions.includes(input.action)) ||
        !keys.every(key => Object.hasOwn(input, key)) || Object.keys(input).length !== keys.length)
      return error(400, "Check the action and refresh your worker settings.");
  }
  try {
    const now = Date.now();
    const sessionHash = await sha256(session);
    const member = await deskCall(env, "readSessionMember", { sessionHash, now });
    if (!member?.id) return error(401, "Sign in to Guild Doctor.");
    const memberId = member.id;
    const accountId = await doctorAccountId(memberId);
    // Clearing a hold needs the signed-in administrator in the same browser.
    const admin = !request.headers.has("authorization") && !!readCookie(request, "guild_admin") &&
      (await adminAuth(request, env)).ok === true;
    if (!writing) {
      const query = new URL(request.url).searchParams.get("day");
      const dayStart = query && /^\d{13}$/.test(query) ? Number(query) : undefined;
      const status = await deskCall(env, "doctorWebStatus", { memberId, now, dayStart, admin });
      return status ? json({ ok: true, accountId, ...status }) : error(401, "Sign in to Guild Doctor.");
    }
    if (input.accountId !== accountId) return error(409, "Your account changed. Refresh before continuing.");
    if (retry) {
      const jobs = await guildJobs(env);
      if (!Array.isArray(jobs)) return error(503, "Could not check the listing. Please try again.");
      const ok = await deskCall(env, "doctorRetryNow", {
        memberId, sessionHash, claimId: input.claimId, version: input.version, jobs, now: Date.now(),
      });
      return ok ? json({ ok: true }) : error(409, "This retry is no longer available. Check the latest job status.");
    }
    if (control) {
      const { action, version } = input;
      if (action === "clear" && !admin) return error(403, "Sign in as a Guild admin to clear a cooldown.");
      if (typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) return error(400, "Invalid confirmation.");
      const changed = await deskCall(env, "doctorControl", { memberId, sessionHash, action, version, admin, now });
      return changed === true ? json({ ok: true }) : error(409, "Refresh your worker before continuing.");
    }
    const { action, limit, resumeLimit } = input;
    const result = await deskCall(env, "setWorkLimit", {
      memberId, pace: { action, limit, resumeLimit }, previewSettings: true, now,
    });
    return result.ok ? json({ ok: true }) : error(409, "Refresh your work settings before trying again.");
  } catch {
    return error(503, "Guild Doctor is temporarily unavailable.");
  }
}

async function memberActivity(request, env) {
  if (request.method !== "GET") return json({ error: "method" }, 405);
  const session = readCookie(request, "guild_session");
  if (!session) return json({ error: "Sign in to see your dashboard." }, 401);
  try {
    const now = Date.now();
    const member = await deskCall(env, "readSessionMember", { sessionHash: await sha256(session), now });
    const status = member && await deskCall(env, "dashboardActivity", { memberId: member.id, now });
    if (status && (await adminAuth(request, env)).ok) {
      const owner = await deskCall(env, "workerOverview", { now, activityOnly: true, route: env.FAIRGAME_ROUTE || "" });
      status.snapshot = await sha256(status.snapshot + ":" + owner.snapshot);
    }
    return status ? json(status) : json({ error: "Sign in to see your dashboard." }, 401);
  } catch (error) { return deskDown(request, error); }
}

async function memberDashboard(request, env) {
  let member = null;
  try { member = await memberFromCookie(request, env); } catch (error) { return deskDown(request, error); }
  if (!member) return redirect(new URL("/guild", request.url).toString());
  try {
    const url = new URL(request.url);
    const dash = await deskCall(env, "dashboard", { memberId: member.id, jobs: await guildJobs(env), now: Date.now(), revealAgent: false });
    dash.ownerAccess = (await adminAuth(request, env)).ok;
    if (dash.ownerAccess) {
      try {
        const owner = await deskCall(env, "workerOverview", { now: Date.now(), summaryOnly: true, route: env.FAIRGAME_ROUTE || "" });
        if (owner.summary && owner.snapshot) {
          dash.ownerSummary = owner.summary;
          dash.activitySnapshot = await sha256(dash.activitySnapshot + ":" + owner.snapshot);
        }
      } catch { /* Keep the personal dashboard and link available during an owner read outage. */ }
    }
    return html(renderMemberDashboard({ dash, notice: url.searchParams.get("notice") || "", wallet: walletOptions(env, dash.member) }));
  } catch (error) {
    return deskDown(request, error);
  }
}

function guildPath(pathname) {
  return pathname.replace(/\/+$/, "") || "/";
}

const ADMIN_PAGES = {
  "/guild/admin": "overview",
  "/guild/admin/members": "members",
  "/guild/admin/claims": "claims",
  "/guild/admin/leads": "leads",
  "/guild/admin/ledger": "ledger",
  "/guild/admin/attribution": "attribution",
  "/guild/admin/outcomes": "outcomes",
  "/guild/admin/settings": "settings",
};

async function guildDoctor(request, env, path) {
  if (path === "/guild/doctor/start") return doctorJobSelection(request, env, "start");
  if (path === "/guild/doctor/workspace") return doctorJobSelection(request, env, "workspace");
  if (path === "/guild/doctor/heartbeat") return postHeartbeat(request, env);
  if (path === "/guild/doctor/capacity") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    return postCapacity(request, env, "");
  }
  if (path === "/guild/doctor/connect") {
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method" }, 405);
    let member = null;
    try { member = await memberFromCookie(request, env); } catch (error) { return deskDown(request, error); }
    const next = setupPath(member, env);
    const url = new URL(next || "/guild", request.url);
    const id = setupId(new URL(request.url).searchParams.get("setup"));
    if (next && id) url.searchParams.set("setup", id);
    if (next) url.searchParams.set("doctor", "connect");
    else if (member) url.hash = "agent-tools";
    return redirect(url.toString());
  }
  if (path === "/guild/doctor/download" || path.startsWith("/guild/doctor/download/")) {
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method" }, 405);
    return doctorDownload(request, env, path.slice("/guild/doctor/download/".length));
  }
  if (path !== "/guild/doctor") return json({ error: "Not found." }, 404);
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method" }, 405);
  return doctorStatusResponse(request, env);
}

function doctorDownload(request, env, os) {
  const urls = doctorDownloadUrls(env);
  if (os !== "mac" && os !== "windows" && os !== "linux") return html(renderDoctorChooser(urls));
  const target = urls[os];
  const self = new URL("/guild/doctor/download/" + os, request.url).href;
  if (target && target !== self) return redirect(target);
  return html(renderDoctorHolding(os));
}

async function doctorActor(request, env) {
  const header = request.headers.get("authorization") || "";
  const bearerToken = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const now = Date.now();
  try {
    if (bearerToken) {
      if (!bearerToken.startsWith("gld_")) return { error: json({ error: "Connect with your guild agent token." }, 401) };
      const member = await deskCall(env, "readMemberByTokenHash", { tokenHash: await sha256(bearerToken) });
      if (!member?.id) return { error: json({ error: "Connect with your guild agent token." }, 401) };
      return { member, now };
    }
    if (!originOk(request)) return { error: fail(request, "That request came from the wrong site.", 403) };
    const raw = readCookie(request, "guild_session");
    if (!raw) return { error: fail(request, "Sign in first. Use the link we emailed you.", 401) };
    const member = await deskCall(env, "readSessionMember", { sessionHash: await sha256(raw), now });
    if (!member?.id) return { error: fail(request, "Sign in first. Use the link we emailed you.", 401) };
    return { member, now };
  } catch (error) {
    return { error: deskDown(request, error) };
  }
}

async function postHeartbeat(request, env) {
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const header = request.headers.get("authorization") || "";
  const bearerToken = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!bearerToken.startsWith("gld_")) return json({ error: "Connect with your guild agent token." }, 401);
  let input;
  try { input = await readBody(request); } catch (error) { return json({ error: "That form is too large." }, error.status || 413); }
  if (!cleanVersion(input.version)) return json({ error: "Send the Guild Doctor version." }, 400);
  let member = null;
  try {
    member = await deskCall(env, "readMemberByTokenHash", { tokenHash: await sha256(bearerToken) });
  } catch (error) {
    return deskDown(request, error);
  }
  if (!member?.id) return json({ error: "Connect with your guild agent token." }, 401);
  try {
    const result = await deskCall(env, "recordHeartbeat", {
      memberId: member.id, version: input.version, now: Date.now(),
      ...(Array.isArray(input.tools) ? { tools: input.tools } : {}),
    });
    if (!result?.ok) return json({ error: result?.error || "Connect with your guild agent token." }, result?.status === 429 ? 429 : 401);
    return json({
      ok: true,
      at: result.at,
      state: result.state,
      version: result.version,
      online: result.online === true,
      capacity: result.capacity,
    });
  } catch (error) {
    return deskDown(request, error);
  }
}

async function postCapacity(request, env, redirectTo) {
  const actor = await doctorActor(request, env);
  if (actor.error) return actor.error;
  let input;
  try { input = await readBody(request); } catch (error) { return fail(request, "That form is too large.", error.status || 413); }
  if (input.accountId !== undefined && input.accountId !== await doctorAccountId(actor.member.id))
    return json({ error: "Your Guild account changed. Refresh the page before saving capacity." }, 409);
  const parsed = parseCapacityInput(input);
  if (!parsed.ok) return fail(request, parsed.error, 400);
  try {
    const result = await deskCall(env, "setMemberCapacity", { memberId: actor.member.id, ...parsed.value });
    if (!result?.ok) return fail(request, result?.error || "Could not save capacity.", 400);
    if (wantsJson(request) || !redirectTo) return json({ ok: true, capacity: result.capacity });
    return redirect(new URL(redirectTo, request.url).toString());
  } catch (error) {
    return deskDown(request, error);
  }
}

// Resolve the selection from the signed-in member's current catalog. Only the
// start route may reserve a job. A workspace preview never polls a worker.
async function doctorJobSelection(request, env, action) {
  const workspace = action === "workspace";
  const failure = (status, code, error) => json({ ok: false, code, error }, status);
  if (request.method !== "POST") return failure(405, "method", "Use POST to select a job.");
  if (!bearer(request).startsWith("gld_")) return failure(401, "not_signed_in", "Sign in to Guild Doctor.");
  const actor = await doctorActor(request, env);
  if (actor.error?.status === 401) return failure(401, "not_signed_in", "Sign in to Guild Doctor.");
  if (actor.error) return actor.error;
  if (!/^application\/json\s*(?:;|$)/i.test(request.headers.get("content-type") || "")) {
    return failure(415, "format", "Send your job selection as JSON.");
  }
  let input;
  try { input = await readBody(request, 1024); }
  catch (error) { return failure(error.status || 400, "invalid_request", "Invalid job selection."); }
  const { jobId, mode, accountId, kind, id } = input || {};
  const selection = workspace ? id : jobId;
  const valid = workspace
    ? ["open", "active"].includes(kind) && Object.keys(input).every(key => ["accountId", "kind", "id"].includes(key))
    : ["manual", "worker"].includes(mode);
  if (!valid || !validDoctorJobId(selection)) {
    return failure(400, "invalid_request", "Choose a valid job.");
  }
  const memberId = actor.member.id;
  if (accountId !== await doctorAccountId(memberId)) {
    return failure(409, "account_changed", "Your account changed. Refresh the job list.");
  }
  const unavailable = () => failure(503, "catalog_unavailable", "The Guild could not check availability. Try again later.");
  let jobs;
  try { jobs = await guildJobs(env); }
  catch { return unavailable(); }
  if (workspace) {
    if (!Array.isArray(jobs)) return unavailable();
    try {
      const listing = await deskCall(env, "doctorWorkspace", { memberId, kind, id, jobs, now: Date.now() });
      if (!listing) return failure(409, "job_unavailable", "This job is no longer available.");
      const { jobId, title, task, scope, repo, issueUrl, programUrl, sourceUrl, reviewRef } = listing;
      return json({ ok: true, accountId, kind, id, jobId, title, task, scope, repo, issueUrl, programUrl, sourceUrl, reviewRef });
    } catch { return unavailable(); }
  }
  try {
    const result = await deskCall(env, "doctorStart", { memberId, jobId, mode, jobs, now: Date.now() });
    if (!result?.ok) return failure(409, result?.code || "job_unavailable", result?.error || "This job is no longer available.");
    const { claimId, expiresAt, mode: startedAs, replayed } = result;
    return json({ ok: true, claimId, expiresAt, mode: startedAs, replayed: replayed === true });
  } catch {
    return failure(503, "uncertain", "The Guild could not confirm the start. Check In progress before trying again.");
  }
}

async function doctorStatusResponse(request, env) {
  const header = request.headers.get("authorization") || "";
  const bearerToken = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const now = Date.now();
  let member = null;
  try {
    if (bearerToken) {
      if (!bearerToken.startsWith("gld_")) return json({ error: "Connect with your guild agent token." }, 401);
      member = await deskCall(env, "readMemberByTokenHash", { tokenHash: await sha256(bearerToken) });
    } else {
      const raw = readCookie(request, "guild_session");
      if (!raw) return json({ error: "Connect with your guild agent token." }, 401);
      member = await deskCall(env, "readSessionMember", { sessionHash: await sha256(raw), now });
    }
  } catch (error) {
    return deskDown(request, error);
  }
  if (!member?.id) return json({ error: "Connect with your guild agent token." }, 401);
  const includeJobs = new URL(request.url).searchParams.get("jobs") === "1";
  let jobs;
  try { jobs = await guildJobs(env); } catch { jobs = null; }
  try {
    const status = await deskCall(env, "doctorStatus", { memberId: member.id, jobs, now, includeJobs });
    if (!status) return json({ error: "Connect with your guild agent token." }, 401);
    return json({ ...status, accountId: await doctorAccountId(member.id) });
  } catch (error) {
    return deskDown(request, error);
  }
}

// A dedicated Railway credential has no access to admin routes or settlement.
async function runHourlyReview(request, env) {
  const holds = String(env?.GUILD_HOURLY_HOLDS || "").split(",");
  const token = bearer(request);
  const hash = env?.GUILD_HOURLY_HASH;
  if (request.method !== "POST" || !validHolds(holds) || !/^[a-f0-9]{64}$/.test(hash || "") ||
      !/^ghr_[a-f0-9]{64}$/.test(token) || !(await sameSecret(await sha256(token), hash)))
    return json({ ok: false }, 403);
  try {
    const input = await readBody(request, 4096);
    const fields = { inspect: [], reserve: [], commit: ["id", "lease", "action", "note"], receipt: ["id", "lease"] };
    if (!input || !Object.hasOwn(fields, input.op) || Object.entries(input).some(([key, value]) =>
      typeof value !== "string" || (key !== "op" && !fields[input.op].includes(key))))
      return json({ ok: false }, 400);
    const result = await deskCall(env, "hourlyReview", { input, holds, now: Date.now() });
    return json(result, result.ok ? 200 : 409);
  } catch { return json({ ok: false }, 503); }
}

export function retryGuildAnalytics(env) {
  return flushGuildAnalytics(env, (method, args) => deskCall(env, method, args)).catch(() => {
    console.log(JSON.stringify({ event: "guild.analytics", result: "error" }));
  });
}

// Mainline deploy check. The runner holds a disposable random proof. The
// Worker receives only its digest and expiry. No owner access, member input,
// event creation, forced resend or customer data in the response.
async function checkConversionDelivery(request, env) {
  const [expiry, digest] = String(env.GUILD_DEPLOY_CHECK || "").split(".");
  const proof = request.headers.get("x-guild-deploy-check") || "";
  const remaining = Number(expiry) - Date.now();
  if (request.method !== "POST" || !Number.isFinite(remaining) || remaining <= 0 || remaining > 600000 ||
      !/^[a-f0-9]{64}$/.test(proof) || !/^[a-f0-9]{64}$/.test(digest || "") ||
      !await sameSecret(await sha256(proof), digest)) return json({ error: "Not found." }, 404);
  const call = (name, args) => deskCall(env, name, args);
  try {
    const before = await call("verificationHealth", { now: Date.now() });
    if (before !== "accepted" && before !== "empty") await dispatchConversions(env, call, null, true);
    const after = await call("verificationHealth", { now: Date.now() });
    const analytics = await flushGuildAnalytics(env, call, undefined, true);
    return json({ before, after, analytics: !analytics.attempted ? "empty" :
      analytics.sent === analytics.attempted ? "accepted" : "pending" });
  } catch {
    return json({ error: "Delivery check unavailable" }, 503);
  }
}

export async function handleGuild(request, env, ctx) {
  const path = new URL(request.url).pathname;
  if (path === "/guild/deploy-check") return checkConversionDelivery(request, env);
  if (path === "/guild/hourly-review") return runHourlyReview(request, env);
  // Dashboard refreshes must not queue analytics or trigger background writes.
  if (path === "/guild/work/doctor-idle") return doctorIdleRequest(request, env);
  if (["/guild/app/status", "/guild/app/pace", "/guild/app/control", "/guild/app/retry"].includes(path)) return doctorWeb(request, env, path);
  try {
    return await handleGuildRequest(request, env, ctx);
  } finally {
    if (ctx?.waitUntil && analyticsConfig(env)) ctx.waitUntil(retryGuildAnalytics(env));
    else await retryGuildAnalytics(env);
  }
}

async function handleGuildRequest(request, env, ctx) {
  const path = guildPath(new URL(request.url).pathname);
  if (isOnboardingPath(path)) {
    try { return await onboardingRequest(request, env, ctx, path); }
    catch (error) { return deskDown(request, error); }
  }
  if (path === "/guild/doctor" || path.startsWith("/guild/doctor/")) return guildDoctor(request, env, path);
  if (path === "/guild/mcp") return guildMcp(request, env, ctx);
  if (path.startsWith("/guild/oauth/")) return connectorSignIn(request, env, path.slice("/guild/oauth/".length));
  if (path === "/guild/review-connection") return request.method === "POST" ? reviewConnection(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/connections") {
    if (request.method === "POST") {
      const ready = await memberPost(request, env);
      if (ready instanceof Response) return ready;
      return json(await deskCall(env, "acknowledgeAgentAdded", {
        memberId: ready.member.id,
        eventId: ready.input.agent_added_event_id,
      }));
    }
    if (request.method !== "GET") return json({ error: "method" }, 405);
    const member = await memberFromCookie(request, env);
    return member ? json(member.connections) : json({ error: "Sign in to see your connections." }, 401);
  }
  if (path === "/guild/signups") return exportSignups(request, env);
  if (path === "/guild/switch") return switchAccount(request, env, ctx);
  if (path === "/guild/enter") {
    if (request.method === "HEAD") return new Response(null, { headers: { "cache-control": "no-store" } });
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const token = params.get("token") || "";
      // A scanner can open the link. Only a successful confirmation POST verifies it.
      if (/^[A-Za-z0-9_-]{43}$/.test(token) && !privacySignal(request) && !request.headers.has("sec-purpose")) {
        const seen = deskCall(env, "recordSignupStep", { tokenHash: await sha256(token), step: "link_view", now: Date.now() })
          .catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(seen);
        else await seen;
      }
      return html(renderSigninConfirmation(params.get("desktop") === "1"));
    }
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (!originOk(request)) return fail(request, "That request came from the wrong site.", 403);
    return enterGuild(request, env, ctx);
  }
  if (path === "/guild/hold") return holdLink(request, env);
  if (path === "/guild/dashboard/activity") return memberActivity(request, env);
  if (path === "/guild/dashboard") {
    if (request.method === "GET" || request.method === "HEAD") return memberDashboard(request, env);
    return json({ error: "method" }, 405);
  }
  if (path === "/guild/admin/settings" && request.method === "POST") return adminSettings(request, env);
  if (Object.hasOwn(ADMIN_PAGES, path)) {
    if (request.method === "GET" || request.method === "HEAD") return adminPage(request, env, ADMIN_PAGES[path]);
    return json({ error: "method" }, 405);
  }
  if (path === "/guild/admin/claim") {
    if (request.method === "GET" || request.method === "HEAD") return adminClaim(request, env);
    return json({ error: "method" }, 405);
  }
  if (path === "/guild/admin/login") return request.method === "POST" ? adminLogin(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/review") return request.method === "POST" ? adminReview(request, env, ctx) : json({ error: "method" }, 405);
  if (path === "/guild/admin/paid") return request.method === "POST" ? adminPaid(request, env, ctx) : json({ error: "method" }, 405);
  if (path === "/guild/admin/outcome") return request.method === "POST" ? adminOutcome(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/commission") return request.method === "POST" ? adminCommission(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/rework") return request.method === "POST" ? adminRework(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/reopen") return request.method === "POST" ? adminReopen(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/grade-check") return request.method === "POST" ? adminGradeCheck(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/regrade") return request.method === "POST" ? adminRegrade(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/auto-review/undo") return request.method === "POST" ? adminUndoAutoReview(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proximity/pending") return request.method === "GET" ? adminProximityPending(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proximity/verdict") return request.method === "POST" ? adminProximityVerdict(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proximity-seed") return request.method === "POST" ? adminProximitySeed(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proof-kernel") return request.method === "POST" ? adminProofKernel(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proof-publish") return request.method === "POST" ? adminProofPublish(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/proof-lookup") return request.method === "POST" ? adminProofLookup(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/fairgame/scan") return fairGameScan(request, env);
  if (path === "/guild/admin/costs") return adminCosts(request, env);
  if (path === "/guild/admin/nexus") return adminNexus(request, env);
  if (path === "/guild/admin/workers") return adminWorkers(request, env);
  if (path === "/guild/admin/workers/activity") return adminWorkers(request, env, true);
  if (path === "/guild/admin/fairgame") return adminFairGame(request, env);
  if (path === "/guild/admin/import-leads") return request.method === "POST" ? adminImportLeads(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/lead-url") return request.method === "POST" ? adminLeadUrl(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/clear-failure-hold") return request.method === "POST" ? adminClearFailureHold(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/clear-paid-draft-pause") return request.method === "POST" ? adminClearPaidDraftPause(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/reinstate") return request.method === "POST" ? adminMembership(request, env, true) : json({ error: "method" }, 405);
  if (path === "/guild/admin/remove") return request.method === "POST" ? adminMembership(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/admin/resend-signin") return request.method === "POST" ? adminResendSignin(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/wallet") return request.method === "POST" ? postWallet(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/claim") return request.method === "POST" ? postClaim(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/submit") return request.method === "POST" ? postSubmit(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/prize-project") return request.method === "POST" ? postPrizeProject(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/work-limit") return request.method === "POST" ? postWorkLimit(request, env, ctx) : json({ error: "method" }, 405);
  if (path === "/guild/reminders") return request.method === "POST" ? postNudges(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/capacity") return request.method === "POST" ? postCapacity(request, env, "/guild?notice=capacity#capacity") : json({ error: "method" }, 405);
  if (["/guild/work/doctor-practice", "/guild/work/doctor-status"].includes(path))
    return doctorWorkerRequest(request, env, path.slice("/guild/work/".length));
  if (["/guild/work/next", "/guild/work/finish", "/guild/work/check", "/guild/work/next-review", "/guild/work/save-review", "/guild/work/request-revision", "/guild/work/finish-revision", "/guild/work/failed"].includes(path)) return request.method === "POST" ? capacityRequest(request, env, path.split("/").pop(), ctx) : json({ error: "method" }, 405);
  if (path === "/guild/sample-limit") return request.method === "POST" ? postSampleLimit(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/profile") return request.method === "POST" ? postProfile(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/token") return request.method === "POST" ? postToken(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/logout") return request.method === "POST" ? postLogout(request, env) : json({ error: "method" }, 405);
  if (path === "/guild/join") return request.method === "POST" ? submitJoin(request, env, ctx) : json({ error: "method" }, 405);
  if (path === "/guild") {
    if (request.method === "POST") return submitJoin(request, env, ctx);
    if (request.method === "GET" || request.method === "HEAD") return guildPage(request, env);
    return json({ error: "method" }, 405);
  }
  return null;
}
