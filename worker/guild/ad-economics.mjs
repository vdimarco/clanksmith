// Owner-only attribution by first paid request. No identity or claim details leave this reducer.
import { deliveryJobId, externallyClosedJobIds } from "./overview.mjs";
import { firstAd, guildAds } from "./attribution.mjs";
import { isReportingTest } from "./signup-audience.mjs";
import { USD_RATE, closedForCollection } from "./ev.mjs";
import { CAD_TO_USD } from "../x/rank.mjs";

const DAY = 86400000;
const toronto = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", day: "2-digit", month: "2-digit", year: "numeric" });
function dayOf(ms) {
  const {year, month, day} = Object.fromEntries(toronto.formatToParts(ms).map(p => [p.type,p.value]));
  return [year, month, day].join("-");
}
const valid = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;

export function cohortDates(params, now) {
  // Subtract a calendar day after reading Toronto's date, even on DST changes.
  const last = new Date(Date.parse(dayOf(now)) - DAY).toISOString().slice(0, 10);
  const start = params.get("from") ?? last;
  const end = params.get("through") ?? last;
  if (!valid(start) || !valid(end) || end < start || end > last) return { last, invalid: true };
  return { start, end, last };
}

function cad(value, currency) {
  if (value == null || String(value).trim() === "" || !Object.hasOwn(USD_RATE, currency)) return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return amount * USD_RATE[currency] / CAD_TO_USD;
}

// A deliverable URL can be a member's private draft. Count only a recorded
// upstream delivery or outcome link on accepted work for the stricter scenario.
function hasExternalRecord(claim) {
  return claim.status === "accepted" && Boolean(
    String(claim.outcomeUrl || "").trim() ||
    (Number(claim.upstreamLinkedAt) > 0 && String(claim.deliverableUrl || "").trim())
  );
}

export function adEconomics(state, claims, dates, now) {
  const closed = externallyClosedJobIds(state.closedJobs);
  const report = cohortEconomics(state, claims, dates, now, closed);
  const counts = state.settings.landingV1;
  if (!counts || dates.invalid) return report;
  // Use the original population to resolve competing claims, even when one
  // arm has no claims. A single job cannot contribute to both forecasts.
  report.landing = ["A", "B"].map(arm => {
    const { rows } = cohortEconomics(state, claims, { start: "1970-01-01", end: dayOf(now) }, now, closed, arm);
    const totals = { arm, visitors: counts[arm] };
    for (const field of ["requested","verified","connected","requesting","receipts","paid","owed","forecast","incomplete","unpriced","closedUnlinked"]) {
      totals[field] = rows.reduce((total, row) => total + row[field], 0);
    }
    if (counts.byAd) totals.enrollments = [...guildAds].map(([ad, name]) => ({
      name, count: counts.byAd[ad]?.[arm] || 0,
    }));
    const steps = {};
    for (const m of state.members) {
      const f = m.funnel;
      if (isReportingTest(m) || f?.landingV1 !== arm || !firstAd(f) || !Number.isFinite(f.requested) || f.requested > now) continue;
      for (const [key, at] of Object.entries({ ...f.signupSteps, ...f.setup })) {
        if (at >= f.requested && at <= now && at < f.requested + 30 * DAY) steps[key] = (steps[key] || 0) + 1;
      }
      if (f.enrolledAd && f.enrolledAd !== firstAd(f)) steps.changed_ad = (steps.changed_ad || 0) + 1;
      if (f.recovered) steps.recovered = (steps.recovered || 0) + 1;
    }
    if (Object.keys(steps).length) totals.steps = steps;
    return totals;
  });
  return report;
}

function cohortEconomics({ members, ledger, settings }, claims, dates, now, closed, arm) {
  if (dates.invalid) return dates;
  const ads = new Map([...guildAds].map(([id, name]) => [id, {
    name, requested: 0, verified: 0, connected: 0, requesting: 0, unknownRequests: 0, developing: 0, submitted: 0, accepted: 0,
    receipts: 0, paid: 0, owed: 0, forecast: 0, linkedForecast: 0, incomplete: 0, unpriced: 0, closedUnlinked: 0,
  }]));
  const cohorts = new Map(), excluded = new Set();
  for (const member of members) {
    const f = member.funnel;
    if (isReportingTest(member)) {
      excluded.add(member.id);
      continue;
    }
    if (arm && f?.landingV1 !== arm) continue;
    const ad = firstAd(f);
    if (!ad || !Number.isFinite(f.requested) || f.requested > now) continue;
    const day = dayOf(f.requested);
    if (day < dates.start || day > dates.end) continue;
    const group = ads.get(ad);
    const until = f.requested + 30 * DAY;
    const within = t => Number.isFinite(t) && t >= f.requested && t <= now && t < until;
    group.requested++;
    if (now < until) group.developing++;
    if (within(f.verified)) {
      group.verified++;
      if (f.firstWorkRequest === undefined) group.unknownRequests++;
      else if (within(f.firstWorkRequest) && f.firstWorkRequest >= f.verified) group.requesting++;
    }
    if (within(f.agent_added)) group.connected++;
    cohorts.set(member.id, { group, within });
  }

  const byClaim = new Map(ledger.map(row => [row.claimId, row]));
  // Actual payouts and liabilities belong to their claims, even when a sponsor rejects the work.
  // Only the best outstanding estimate competes for each single reward across the whole Guild.
  const outstanding = new Map(), paidJobs = new Set();
  for (const claim of claims) {
    // QA rows must not win a shared reward or mark real work as already paid.
    if (excluded.has(claim.memberId)) continue;
    // A private draft and its source compete for the same reward.
    const job = deliveryJobId(claim) || claim.id;
    if (claim.jobId === "guild-onboarding-practice" || job === "guild-onboarding-practice" || claim.currency === "TESTFAKE" ||
        claim.paidCurrency === "TESTFAKE" || byClaim.get(claim.id)?.currency === "TESTFAKE") continue;
    const cohort = cohorts.get(claim.memberId);
    const group = cohort?.within(claim.claimedAt) ? cohort.group : null;
    const row = byClaim.get(claim.id);
    if (claim.outcome === "paid") paidJobs.add(job);
    if (group) {
      if (claim.submittedAt || ["submitted","accepted"].includes(claim.status)) group.submitted++;
      if (claim.status === "accepted") group.accepted++;
      if (claim.outcome === "paid") {
        const amount = cad(claim.paidAmount, claim.paidCurrency);
        if (amount == null || !row) group.incomplete++;
        if (amount != null) group.receipts += amount;
      }
      if (row) {
        const amount = cad(row.memberAmount, row.currency);
        if (amount == null || !["paid","owed","no_payout"].includes(row.status)) group.incomplete++;
        else if (row.status === "paid") group.paid += amount;
        else if (row.status === "owed") group.owed += amount;
      }
    }
    if (closedForCollection(claim) || !["open", "submitted", "accepted", "verified"].includes(claim.status)) continue;
    // Keep receipts and committed costs above. Once the job closes upstream,
    // only work with a recorded external submission or outcome can still collect.
    const linked = hasExternalRecord(claim);
    if (closed.has(job) && !linked) {
      if (group) group.closedUnlinked++;
      continue;
    }
    if (claim.evBasis === "unpriced" || !Number.isFinite(claim.ev)) {
      if (group) group.unpriced++;
      continue;
    }
    // Existing ledger amounts were deducted above. Only uncommitted rewards need an estimated split.
    const gross = claim.ev / CAD_TO_USD;
    if (gross > (outstanding.get(job)?.gross || 0)) {
      outstanding.set(job, {
        group, gross, linked,
        retained: row ? gross : gross * (10000 - settings.memberBps) / 10000,
      });
    }
  }
  for (const [job, { group, retained, linked }] of outstanding) {
    if (!group || paidJobs.has(job)) continue;
    group.forecast += retained;
    if (linked) group.linkedForecast += retained;
  }
  return { ...dates, cadToUsd: CAD_TO_USD, memberPercent: settings.memberBps / 100, rows: [...ads.values()] };
}
