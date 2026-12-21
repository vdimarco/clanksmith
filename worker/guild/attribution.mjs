import { isReportingTest } from "./signup-audience.mjs";

// The first request owns the source. Subsequent sign-in links cannot reassign a member.
const cappedShiftAd = "ad_47d34e7e2a2081a1b259887fe8f9ec3f";
export const guildAds = new Map([
  ["ad_12c9e2ee0c04819c81e7605b9bff68e1", "Autopilot"],
  ["ad_b87c864392b081959833669018b1040c", "Spare Capacity"],
  ["ad_dc34b5a79f8881a1b5564fe15ce05305", "From task to review"],
  [cappedShiftAd, "Put spare agent time to work"],
]);

export function isPaidCampaign(utm) {
  return utm?.source === "chatgpt" && utm.medium === "paid" && utm.campaign === "guild_d";
}

// The capped ad's destination has its own utm_content before the campaign
// template appends the ad ID. Keep one cohort for either form. Older first
// requests retained their original tags even if the ad was unknown then.
export function firstAd(touch) {
  if (!touch?.paid) return "";
  if (touch.ad) return guildAds.has(touch.ad) ? touch.ad : "";
  const { utm } = touch;
  if (!isPaidCampaign(utm)) return "";
  if (utm.content === "capped_shift") return cappedShiftAd;
  return guildAds.has(utm.content) ? utm.content : "";
}

const DAY = 86400000;
const open = row => row.state === "queued" || row.state === "sending";

export function privacySignal(request) {
  return request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1";
}

export function firstTouch(utm, onboarding, measurement, now) {
  if (onboarding.onboardingPreview && !onboarding.onboardingPaid && !onboarding.onboardingOrganic) return null;
  const paid = !onboarding.onboardingOrganic && isPaidCampaign(utm);
  const ad = firstAd({ paid, utm });
  const test = Boolean(measurement?.testAddress);
  const allowed = Boolean(paid && !test && measurement?.allowed);
  const ref = measurement?.oppref;
  return {
    requested: now, utm: { ...utm }, ad, paid, allowed, test, paidForm: Boolean(onboarding.onboardingPaid),
    // Missing on older cohorts. Null means tracking began before the first request.
    ...(ad ? { firstWorkRequest: null } : {}),
    ...(ad && onboarding.onboardingPaid && !test && !measurement?.blocked && ["A", "B"].includes(measurement?.landingV1)
      ? { landingV1: measurement.landingV1,
          ...(guildAds.has(measurement.enrolledAd) ? { enrolledAd: measurement.enrolledAd } : {}),
          ...(measurement.recovered ? { recovered: true } : {}) } : {}),
    ...(measurement?.desktopInvite ? { desktopInvite: true } : {}),
    ...(allowed && measurement.matching ? { matching: true } : {}),
    ...(allowed && typeof ref === "string" && /^[!-~]{1,1536}$/.test(ref) ? { oppref: ref } : {}),
    events: {},
  };
}

export function suppressReporting(member) {
  const touch = member.funnel;
  if (!touch) return;
  touch.allowed = false;
  if (member.analytics) delete member.analytics.visitId;
  delete touch.matching;
  delete touch.oppref;
  for (const row of Object.values(touch.events)) if (open(row)) row.state = "suppressed";
}

export function milestone(member, stage, now, id = crypto.randomUUID()) {
  const touch = member.funnel;
  if (!touch || touch[stage] != null) return;
  touch[stage] = now;
  if (!touch.paid) return;
  touch.events[stage] = {
    id, at: now, state: touch.allowed ? "queued" : "suppressed", attempts: 0, next: now,
  };
}

function eligibleMember(member, stage) {
  return member.status === "active" ||
    (stage === "lead" && member.status === "pending" && member.funnel.matching);
}

// All leases and receipts are updated inside the same serialized GuildBook as the milestones.
export function leaseEvents(members, now, enabled, verifyBacklog = false) {
  const batch = [];
  for (const member of members) {
    const touch = member.funnel;
    if (!touch?.paid) continue;
    if (member.status === "removed") suppressReporting(member);
    if (now - touch.requested >= 30 * DAY) delete touch.oppref;
    for (const [stage, row] of Object.entries(touch.events)) {
      if (!open(row)) continue;
      // The deployment sweep is limited to old verified signups. It uses
      // the same lease, privacy checks, event ID and deadline as the cron.
      if (verifyBacklog && (stage !== "verified" || now - row.at < DAY || isReportingTest(member))) continue;
      if (now - row.at >= 7 * DAY) { row.state = "expired"; continue; }
      if (!enabled || !touch.allowed || !eligibleMember(member, stage) || batch.length >= 10) continue;
      if (row.next > now) {
        // One retry after repairing Worker request construction. Only a completed
        // attempt without an HTTP response qualifies. Respect HTTP backoff.
        if (!verifyBacklog || row.state !== "queued") continue;
        if (row.httpStatus === 0 && row.attempts && !row.transportRetried) row.transportRetried = true;
        else if (row.next >= row.at + 7 * DAY && !row.rescued) row.rescued = true;
        else continue;
      }
      row.attempts++;
      row.state = "sending";
      row.next = now + 120000;
      batch.push({ memberId: member.id, stage, id: row.id, at: row.at, attempt: row.attempts,
        ...(stage !== "lead" ? { email: member.email } : {}),
        matching: touch.matching === true, oppref: touch.oppref });
    }
    if (touch.agent_added && Object.values(touch.events).every(item => !open(item))) delete touch.oppref;
  }
  return batch;
}

// Aggregate operational check only. A successful result requires a real
// persisted HTTP receipt for every eligible verification in the age band.
export function verificationHealth(members, now) {
  let accepted = false;
  for (const member of members) {
    const f = member.funnel;
    if (!f?.paid || !f.allowed || member.status !== "active" || isReportingTest(member)) continue;
    if (!Number.isFinite(f.verified) || now - f.verified < DAY || now - f.verified >= 7 * DAY) continue;
    const row = f.events?.verified;
    if (!row) return "missing";
    if (row.state === "suppressed") continue;
    if (row.state === "accepted" && row.httpStatus >= 200 && row.httpStatus < 300) {
      accepted = true;
      continue;
    }
    if (row.state === "invalid") return "rejected";
    if (row.httpStatus === 401 || row.httpStatus === 403) return "unauthorized";
    if (row.httpStatus === 429) return "throttled";
    if (row.state === "sending") return "sending";
    if (row.httpStatus === 0) return "network";
    return "pending";
  }
  return accepted ? "accepted" : "empty";
}

export function finishEvent(member, { stage, id, attempt, status, now }) {
  const touch = member?.funnel;
  const row = touch?.events[stage];
  if (!row || !open(row) || row.id !== id || row.attempts !== attempt || row.state !== "sending") return false;
  row.httpStatus = status;
  if (status >= 200 && status < 300) {
    row.state = "accepted";
    row.acceptedAt = now;
  } else if ([400, 413, 422].includes(status)) {
    row.state = "invalid";
  } else {
    row.state = "queued";
    row.next = now + Math.min(6 * 3600000, 60000 * 2 ** Math.min(attempt, 9));
  }
  if (touch.agent_added && Object.values(touch.events).every(item => !open(item))) delete touch.oppref;
  return true;
}

// Each step records the first occurrence for a member. Never retain client text, URLs or device strings.
export const setupActions = new Set([
  "mobile_view", "desktop_view", "link_copied", "instructions_copied",
  "selected_codex", "selected_claude", "selected_grok", "selected_mcp",
  "doctor_attempt", "doctor_connected", "doctor_offline", "doctor_failed",
  "check_started", "check_failed", "invalid_pair", "pair_attempt", "pair_failed",
  "token_requested", "token_unavailable", "copy_failed", "doctor_download", "manual_setup",
  "approval_shown", "approval_confirmed", "pair_approved", "connection_seen", "check_again", "setup_failed",
]);

export function recordSetup(member, step, now) {
  const t = member?.funnel;
  if (!t?.verified || member.previewOnly) return;
  t.setup ??= {};
  t.setup[step] ??= now;
  if (step === "desktop_view" && t.setup.mobile_view) t.setup.mobile_to_desktop ??= now;
}

// Only the owner Ads view requests this breakdown. Use bounded labels rather
// than returning any event data, member keys, identifiers or exact timestamps.
function deliveryLabel(member, stage, row, now) {
  const name = stage === "lead" ? "Signup request" : stage === "verified" ? "Verified signup" :
    stage === "agent_added" ? "Agent added" : "Other";
  const code = row.httpStatus;
  const receipt = Number.isInteger(code) && code >= 100 && code <= 599 ? "HTTP " + code :
    code === 0 ? "no HTTP response" : row.attempts ? "no receipt recorded" : "no attempt yet";
  const age = now - row.at;
  let next;
  if (row.state === "invalid") next = "rejected, retries stopped";
  else if (row.state === "expired" || age >= 7 * DAY) next = "retry window closed";
  else if (!member.funnel.allowed || member.status === "removed") next = "reporting disabled";
  else if (!eligibleMember(member, stage)) next = "waiting for account activation";
  else if (row.state === "sending" && row.next > now) next = "delivery in progress";
  else if (row.next >= row.at + 7 * DAY) next = "next retry falls outside the 7-day window";
  else if (row.next > now) next = row.next - now > 3600000 ? "retry in 1–6 hours" : "retry within an hour";
  else next = now - row.next > 3600000 ? "over an hour past due" : "due for dispatch";
  return [name, receipt, next].join(" · ");
}

// Owner-only rollup. External receipts and member ledger payouts are different cash flows.
export function attributionReport({ members, claims, ledger }, sum, deliveryNow) {
  const groups = new Map(), byMember = new Map();
  for (const member of members) {
    const t = member.funnel;
    if (!t || isReportingTest(member)) continue;
    const ad = firstAd(t);
    const key = ad || (t.paid ? "unknown" : "other");
    if (!groups.has(key)) groups.set(key, {
      source: guildAds.get(key) || (key === "unknown" ? "Paid · unknown ad" : key === "other" ? "Other / organic" : key),
      ad, paid: t.paid, requested: 0, verified: 0, agents: 0, claims: 0, accepted: 0, externalPayments: 0,
      receipts: [], guildSplit: [], membersPaid: [], reporting: {}, setup: {},
    });
    const group = groups.get(key);
    if (Number.isFinite(deliveryNow) && member.analytics) {
      const a = member.analytics;
      const stats = group.analytics ??= { accepted: 0, pending: 0, rejected: 0, overflow: 0, errors: {} };
      stats.accepted += a.accepted || 0;
      stats.overflow += a.overflow || 0;
      for (const row of a.queue || []) {
        stats[row.failed ? "rejected" : "pending"]++;
        if (row.httpStatus != null) {
          const label = Number.isInteger(row.httpStatus) && row.httpStatus > 0 ? "HTTP " + row.httpStatus : "network error";
          stats.errors[label] = (stats.errors[label] || 0) + 1;
        }
      }
    }
    byMember.set(member.id, group);
    group.requested++;
    if (t.verified != null) group.verified++;
    if (t.agent_added != null) group.agents++;
    const count = key => { group.setup[key] = (group.setup[key] || 0) + 1; };
    const steps = t.setup || {};
    for (const key of Object.keys(steps)) count(key);
    for (const key of Object.keys(t.signupSteps || {})) count(key);
    if (t.recovered) count("recovered");
    if (t.enrolledAd && t.enrolledAd !== ad) count("changed_ad");
    if (t.desktopInvite) {
      count("desktop_invite");
      if (steps.desktop_view && (!steps.mobile_view || steps.desktop_view < steps.mobile_view)) {
        count("desktop_first");
        if (t.agent_added >= steps.desktop_view) count("connected_desktop_first");
      }
    }
    if (steps.desktop_resumed && t.agent_added >= steps.desktop_resumed) count("connected_after_resume");
    if (steps.mobile_view && t.agent_added >= steps.mobile_view) count("connected_after_mobile");
    for (const [stage, item] of Object.entries(t.events)) {
      const k = item.state;
      group.reporting[k] = (group.reporting[k] || 0) + 1;
      if (Number.isFinite(deliveryNow) && t.paid && (open(item) || k === "invalid" || k === "expired")) {
        const label = deliveryLabel(member, stage, item, deliveryNow);
        group.delivery ??= {};
        group.delivery[label] = (group.delivery[label] || 0) + 1;
      }
    }
  }
  for (const claim of claims) {
    const g = byMember.get(claim.memberId);
    if (!g) continue;
    g.claims++;
    if (claim.status === "accepted") g.accepted++;
    if (claim.outcome === "paid" && claim.paidCurrency !== "TESTFAKE") {
      g.externalPayments++;
      if (claim.paidCurrency && Number.isFinite(claim.paidAmount)) {
        g.receipts.push({ amount: claim.paidAmount.toFixed(8), currency: claim.paidCurrency });
      }
    }
  }
  for (const row of ledger) {
    const g = byMember.get(row.memberId);
    if (!g || row.currency === "TESTFAKE") continue;
    g.guildSplit.push({ amount: row.guildAmount, currency: row.currency });
    if (row.status === "paid") g.membersPaid.push({ amount: row.memberAmount, currency: row.currency });
  }
  return Array.from(groups.values(), g => ({ ...g, receipts: sum(g.receipts), guildSplit: sum(g.guildSplit), membersPaid: sum(g.membersPaid) }));
}
