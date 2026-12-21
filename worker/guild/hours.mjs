// Active work time for one guild claim, read from the timestamps it already has.
// The hour numbers are computed on read. Nothing here changes a timer, a status,
// or a payout.
//
// Start is the first serve (servedAt). A claim that was never served starts at
// claimedAt. End is the hand-in (submittedAt), otherwise the release (releasedAt),
// otherwise the failure (failedAt), otherwise the expiry once the window has
// closed, otherwise now while the claim is open. A failed claim is a release,
// including one that never stored failedAt. It is not an expiry.
//
// Rework replaces those stamps, and restoring the previous submission puts the
// old ones back. The span that is about to disappear is kept on claim.workHolds.
// An open rework also counts the submission still saved on reworkPrior. Each span
// is capped on its own. Where spans overlap, the time counts once, with the span
// the current stamps still cover.
//
// An open rework does not measure from claimedAt. The return clears servedAt, so
// that older clock would count up to four hours of time before the return, and
// the saved submission would be covered and dropped. The live span starts at the
// first worker activity at or after the return: a serve, workerSeenAt, progress,
// a takeover, a revised write-up, or an attempt / work-result event. If none
// of those exist, the open wait adds nothing. The saved submission still counts
// once. It is not counted again for the time before the return.
//
// A board hold lasts 48 hours and grows when the claim comes back. Polling
// rewrites workerSeenAt, so the wall clock of an open claim is not time spent
// working. WORK_CAP_MS is four hours: the proof window, and one claim extension.
// That is long enough for a real write-up, and it is the most a multi-day idle
// hold can contribute. The counted stretch is the earliest part of the span,
// so an old hold does not show up as hours worked today.
//
// progressAt and workerSeenAt are single stamps, not a heartbeat log. When one
// of them falls inside the span, a gap after that stamp (until the next stamp,
// or until the claim ends) that is longer than WORK_IDLE_MS is silence. That
// gap is left out. 45 minutes is the same silence that releases a draft or a
// proof. The opening stretch, from serve to the first of those stamps, has no
// earlier mark to split it, so only the four hour cap limits it. A claim that
// is not an open rework, and has neither stamp, keeps that capped opening
// stretch and nothing else.

import { isRoutineSatReceipt } from "./review.mjs";

export const WORK_CAP_MS = 4 * 60 * 60 * 1000;
export const WORK_IDLE_MS = 45 * 60 * 1000;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

function stamp(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function clock(now) {
  const n = Number(now);
  return Number.isFinite(n) ? n : Date.now();
}

function roundHours(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.round((ms / HOUR_MS + Number.EPSILON) * 100) / 100;
}

function roundUsd(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function workEnd(claim, now) {
  const submitted = stamp(claim?.submittedAt);
  if (submitted) return submitted;
  const released = stamp(claim?.releasedAt);
  if (released) return released;
  // A fast quality or model failure stores failedAt and still has expiresAt.
  // Stop at the failure. Falling through would count the whole window.
  const failed = stamp(claim?.failedAt);
  if (failed) return failed;
  const expires = stamp(claim?.expiresAt);
  if (expires && (claim?.status !== "open" || expires <= now)) return expires;
  return now;
}

function activityMarks(claim, start, end) {
  const marks = [];
  const add = (value) => {
    const at = stamp(value);
    if (at > start && at < end) marks.push(at);
  };
  add(claim?.progressAt);
  add(claim?.workerSeenAt);
  marks.sort((a, b) => a - b);
  const unique = [];
  for (const at of marks) {
    if (unique[unique.length - 1] !== at) unique.push(at);
  }
  return unique;
}

const HOLD_ENDS = ["submitted", "rework_restored", "released", "expired", "open"];
const WORK_HOLD_LIMIT = 40;

function knownEnd(outcome) {
  return HOLD_ENDS.includes(outcome) ? outcome : "open";
}

function emptyEnds() {
  return { submitted: 0, rework_restored: 0, released: 0, expired: 0, open: 0 };
}

// Each span gets one label, so the split adds up to the same hours.
// Failure is a release. Every claim stores expiresAt, so this has to be decided
// before the expiry fallback. Otherwise a fast failure is labeled expired.
function holdOutcome(claim, now) {
  const at = clock(now);
  if (stamp(claim?.submittedAt)) return "submitted";
  if (stamp(claim?.releasedAt)) return "released";
  if (stamp(claim?.failedAt) || claim?.status === "released" || claim?.status === "failed" || claim?.declined === true) return "released";
  const expires = stamp(claim?.expiresAt);
  if (expires && (claim?.status !== "open" || expires <= at)) return "expired";
  if (claim?.status === "expired") return "expired";
  if (claim?.status === "submitted" || claim?.status === "accepted" || claim?.status === "rejected") return "submitted";
  return "open";
}

function segmentsOf(span, now) {
  const at = clock(now);
  const start = stamp(span?.start);
  if (!start) return [];
  let end = stamp(span?.end);
  if (end > at) end = at;
  if (!(end > start)) return [];
  const points = [start, ...activityMarks(span, start, end), end];
  const segments = [];
  let used = 0;
  for (let i = 1; i < points.length && used < WORK_CAP_MS; i += 1) {
    const gap = points[i] - points[i - 1];
    if (!(gap > 0)) continue;
    // A gap after a recorded progress or worker-seen stamp is idle when it
    // runs longer than the threshold. The opening stretch has no such stamp
    // behind it, so the cap is what keeps a long hold from counting as days.
    if (i > 1 && gap > WORK_IDLE_MS) continue;
    const take = Math.min(gap, WORK_CAP_MS - used);
    segments.push([points[i - 1], points[i - 1] + take]);
    used += take;
  }
  return segments;
}

function openReworkAt(claim) {
  if (!claim || claim.status !== "open" || stamp(claim.submittedAt)) return 0;
  const direct = stamp(claim.reworkAt);
  if (direct) return direct;
  const review = claim.autoReview;
  if (review?.action === "rework" && review.applied && !review.undone) return stamp(review.at);
  return 0;
}

function considerAt(first, value, returned) {
  const at = stamp(value);
  if (at >= returned && (!first || at < first)) return at;
  return first;
}

// Attempt and work-result notes the book already writes. A return, release, or
// restore is the claim changing hands, not the worker writing.
function workerActivityEvent(label) {
  const text = String(label || "").toLowerCase();
  if (!text) return false;
  if (text.startsWith("returned") || text.startsWith("released") || text.startsWith("rework ended") || text.startsWith("restored")) return false;
  return text.includes("progress")
    || text.includes("took over")
    || text.includes("checked in")
    || text.includes("draft changed")
    || text.includes("proof changed")
    || text.includes("write-up")
    || text.includes("attempt")
    || text.includes("finish");
}

function firstActivitySince(claim, returned) {
  let first = 0;
  first = considerAt(first, claim?.servedAt, returned);
  first = considerAt(first, claim?.workerSeenAt, returned);
  first = considerAt(first, claim?.progressAt, returned);
  first = considerAt(first, claim?.takenOverAt, returned);
  if (Array.isArray(claim?.versions)) {
    for (const version of claim.versions) first = considerAt(first, version?.revisedAt, returned);
  }
  if (Array.isArray(claim?.events)) {
    for (const event of claim.events) {
      if (!workerActivityEvent(event?.label)) continue;
      first = considerAt(first, event?.at, returned);
    }
  }
  return first;
}

function liveSpan(claim, now) {
  const at = clock(now);
  const returned = openReworkAt(claim);
  let start = stamp(claim?.servedAt) || stamp(claim?.claimedAt);
  if (returned) {
    // Waiting on an open rework is not worker time. Start at real activity.
    start = firstActivitySince(claim, returned);
  }
  if (!start) return null;
  let end = workEnd(claim, at);
  if (end > at) end = at;
  if (!(end > start)) return null;
  return {
    start,
    end,
    outcome: holdOutcome(claim, at),
    progressAt: claim?.progressAt,
    workerSeenAt: claim?.workerSeenAt,
  };
}

function priorSpan(claim) {
  const prior = claim?.reworkPrior;
  const end = stamp(prior?.submittedAt);
  if (!end) return null;
  const start = stamp(prior?.servedAt) || stamp(claim?.claimedAt);
  if (!(end > start)) return null;
  return {
    start,
    end,
    outcome: "submitted",
    progressAt: prior?.progressAt,
    workerSeenAt: prior?.workerSeenAt,
  };
}

function subtractCovered(segments, covered) {
  let rest = segments;
  for (const [c0, c1] of covered) {
    if (!(c1 > c0)) continue;
    const next = [];
    for (const [s0, s1] of rest) {
      if (c1 <= s0 || c0 >= s1) {
        next.push([s0, s1]);
        continue;
      }
      if (c0 > s0) next.push([s0, c0]);
      if (c1 < s1) next.push([c1, s1]);
    }
    rest = next;
  }
  return rest;
}

function workPieces(claim, now) {
  const at = clock(now);
  const pieces = [];
  const covered = [];
  const live = liveSpan(claim, at);
  if (live) {
    const segments = segmentsOf(live, at);
    if (segments.length) pieces.push({ outcome: live.outcome, segments });
    covered.push([live.start, live.end]);
  }
  const extras = [];
  const prior = priorSpan(claim);
  if (prior) extras.push(prior);
  for (const hold of claim?.workHolds || []) {
    if (hold && stamp(hold.end) > stamp(hold.start)) extras.push(hold);
  }
  for (const extra of extras) {
    const segments = subtractCovered(segmentsOf(extra, at), covered);
    if (segments.length) pieces.push({ outcome: knownEnd(extra.outcome), segments });
    covered.push([stamp(extra.start), stamp(extra.end)]);
  }
  return pieces;
}

// [from, to] stretches of counted work, earliest first within each span.
// Each span is capped at WORK_CAP_MS. Overlapping spans count once.
export function claimWorkIntervals(claim, now) {
  return workPieces(claim, now).flatMap((piece) => piece.segments);
}

function pushWorkHold(claim, span) {
  const holds = Array.isArray(claim.workHolds) ? claim.workHolds : [];
  if (holds.some((row) => row.start === span.start && row.end === span.end && row.outcome === span.outcome)) return;
  const row = { start: span.start, end: span.end, outcome: span.outcome };
  const progressAt = stamp(span.progressAt);
  const workerSeenAt = stamp(span.workerSeenAt);
  if (progressAt > span.start && progressAt < span.end) row.progressAt = progressAt;
  if (workerSeenAt > span.start && workerSeenAt < span.end) row.workerSeenAt = workerSeenAt;
  claim.workHolds = [...holds, row].slice(-WORK_HOLD_LIMIT);
}

// Keep the span the current stamps describe. Call this before those stamps are replaced.
export function rememberWorkHold(claim, now, outcome) {
  if (!claim || !HOLD_ENDS.includes(outcome)) return;
  const span = liveSpan(claim, now);
  if (!span) return;
  pushWorkHold(claim, { ...span, outcome });
}

// Keep the submission an open rework is still holding, before that copy is deleted.
export function rememberPriorWorkHold(claim) {
  const span = priorSpan(claim);
  if (!span) return;
  pushWorkHold(claim, span);
}

function overlapMs(intervals, from, to) {
  let ms = 0;
  for (const [start, end] of intervals) {
    const left = Math.max(start, from);
    const right = Math.min(end, to);
    if (right > left) ms += right - left;
  }
  return ms;
}

export function claimWorkMs(claim, now, windowMs) {
  const at = clock(now);
  const intervals = claimWorkIntervals(claim, at);
  if (windowMs == null) return intervals.reduce((sum, [start, end]) => sum + (end - start), 0);
  return overlapMs(intervals, at - windowMs, at);
}

export function claimWorkHours(claim, now) {
  return roundHours(claimWorkMs(claim, now));
}

function createdAt(claim) {
  return stamp(claim?.claimedAt) || stamp(claim?.servedAt);
}

function handedIn(claim) {
  return stamp(claim?.submittedAt) > 0 || claim?.status === "submitted" || claim?.status === "accepted" || claim?.status === "rejected";
}

function blank() {
  return { hours24hMs: 0, hours7dMs: 0, claims: 0, submitted: 0, accepted: 0, ev: 0 };
}

function present(row) {
  const hours24h = roundHours(row.hours24hMs);
  const hours7d = roundHours(row.hours7dMs);
  const ev = roundUsd(row.ev);
  return {
    hours24h,
    hours7d,
    claims: row.claims,
    submitted: row.submitted,
    accepted: row.accepted,
    ev,
    evPerHour: hours7d > 0 ? roundUsd(ev / hours7d) : 0,
  };
}

// Rounded buckets can drift from the rounded total by a cent. Put that on the largest bucket.
function roundEnds(msByEnd, hours24h) {
  const out = emptyEnds();
  let cents = 0;
  let top = "open";
  let topMs = -1;
  for (const key of HOLD_ENDS) {
    const ms = msByEnd?.[key] || 0;
    const hours = roundHours(ms);
    out[key] = hours;
    cents += Math.round(hours * 100);
    if (ms > topMs) {
      topMs = ms;
      top = key;
    }
  }
  const drift = Math.round(hours24h * 100) - cents;
  if (drift) out[top] = Math.round(out[top] * 100 + drift) / 100;
  return out;
}

function add(row, hours24, hours7, worked, submitted, accepted, ev) {
  row.hours24hMs += hours24;
  row.hours7dMs += hours7;
  row.claims += worked;
  row.submitted += submitted;
  row.accepted += accepted;
  row.ev += ev;
}

// Hours in the last 24 hours and 7 days are active intervals clipped to those
// clocks. Claims, submissions, acceptances, and ev count claims created in the
// last 7 days. ev is the claim's existing expected value. evPerHour divides
// that 7 day ev by the 7 day hours.
export function summarizeWorkerHours({ claims = [], members = [], now = Date.now() } = {}) {
  const at = clock(now);
  const weekStart = at - WEEK_MS;
  const handles = new Map((members || []).map((member) => [member?.id, member?.handle || ""]));
  const workers = new Map();
  const people = new Map();
  const total = blank();
  for (const claim of claims || []) {
    if (!claim || isRoutineSatReceipt(claim)) continue;
    const pieces = workPieces(claim, at);
    const intervals = pieces.flatMap((piece) => piece.segments);
    const hours24 = overlapMs(intervals, at - DAY_MS, at);
    const hours7 = overlapMs(intervals, weekStart, at);
    const created = createdAt(claim);
    const inWeek = created >= weekStart && created <= at;
    const ev = inWeek ? (Number(claim.ev) || 0) : 0;
    const worked = inWeek ? 1 : 0;
    const submitted = inWeek && handedIn(claim) ? 1 : 0;
    const accepted = inWeek && claim.status === "accepted" ? 1 : 0;
    add(total, hours24, hours7, worked, submitted, accepted, ev);
    if (!(hours24 || hours7 || worked)) continue;
    const workerId = String(claim.workerId || "");
    const worker = workers.get(workerId) || { workerId, ...blank(), ends: emptyEnds() };
    add(worker, hours24, hours7, worked, submitted, accepted, ev);
    for (const piece of pieces) {
      worker.ends[knownEnd(piece.outcome)] += overlapMs(piece.segments, at - DAY_MS, at);
    }
    workers.set(workerId, worker);
    const memberId = String(claim.memberId || "");
    const person = people.get(memberId) || { memberId, handle: handles.get(memberId) || claim.handle || "", ...blank() };
    if (!person.handle) person.handle = handles.get(memberId) || claim.handle || "";
    add(person, hours24, hours7, worked, submitted, accepted, ev);
    people.set(memberId, person);
  }
  return {
    workers: [...workers.values()]
      .map((row) => {
        const view = present(row);
        return { workerId: row.workerId, ...view, hours24hByEnd: roundEnds(row.ends, view.hours24h) };
      })
      .sort((a, b) => a.workerId.localeCompare(b.workerId)),
    members: [...people.values()]
      .map((row) => ({ memberId: row.memberId, handle: row.handle || "", ...present(row) }))
      .sort((a, b) => a.memberId.localeCompare(b.memberId) || a.handle.localeCompare(b.handle)),
    total: present(total),
  };
}
