// Active work time for one guild claim, read from the timestamps it already has.
// Nothing here is stored, and nothing here changes a timer, a status, or a payout.
//
// Start is the first serve (servedAt). A claim that was never served starts at
// claimedAt. End is the hand-in (submittedAt), otherwise the release, otherwise
// the expiry once the window has closed, otherwise now while the claim is open.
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
// earlier mark to split it, so only the four hour cap limits it. A claim with
// neither stamp keeps that capped opening stretch and nothing else.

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

// [from, to] stretches of counted work, earliest first. The lengths sum to at most WORK_CAP_MS.
export function claimWorkIntervals(claim, now) {
  const at = clock(now);
  const start = stamp(claim?.servedAt) || stamp(claim?.claimedAt);
  if (!start) return [];
  let end = workEnd(claim, at);
  if (end > at) end = at;
  if (!(end > start)) return [];
  const points = [start, ...activityMarks(claim, start, end), end];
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
    const intervals = claimWorkIntervals(claim, at);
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
    const worker = workers.get(workerId) || { workerId, ...blank() };
    add(worker, hours24, hours7, worked, submitted, accepted, ev);
    workers.set(workerId, worker);
    const memberId = String(claim.memberId || "");
    const person = people.get(memberId) || { memberId, handle: handles.get(memberId) || claim.handle || "", ...blank() };
    if (!person.handle) person.handle = handles.get(memberId) || claim.handle || "";
    add(person, hours24, hours7, worked, submitted, accepted, ev);
    people.set(memberId, person);
  }
  return {
    workers: [...workers.values()]
      .map((row) => ({ workerId: row.workerId, ...present(row) }))
      .sort((a, b) => a.workerId.localeCompare(b.workerId)),
    members: [...people.values()]
      .map((row) => ({ memberId: row.memberId, handle: row.handle || "", ...present(row) }))
      .sort((a, b) => a.memberId.localeCompare(b.memberId) || a.handle.localeCompare(b.handle)),
    total: present(total),
  };
}
