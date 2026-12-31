// Rejections remain closed. Prioritize one fresh ordinary draft within
// normal paired polling. No separate start clock or permission.
import { validSource } from "../../lib/guild-source.mjs";
import { isMaintenance } from "../fairgame/maintenance.mjs";
import { isMarketDraft } from "../markets/identity.mjs";

const DAY = 86400000;
const midnight = now => Math.floor(now / DAY) * DAY;
const nextDay = now => midnight(now) + DAY;
const ordinary = row => !row.private && !row.hidden && !row.ownerOnly && !row.reviewStatus?.ownerOnly &&
  !["private", "restricted"].includes(row.nexusReview?.state) &&
  !row.practice && !row.prizeProject && !row.fairGame && !row.research && !row.researchKind &&
  !row.experiment && !row.railwayWorker && !row.commissioned && !isMarketDraft(row) && !isMaintenance(row);

// A later manual claim or assignment elsewhere supersedes an earlier
// rejection for this worker, even under an alias of the issue.
export function retryPlan(member, claims, workerId, since, issueFor) {
  const latest = new Map(), aliases = new Map();
  const newer = (map, id, claim) => {
    if (id && (!map.has(id) || map.get(id).claimedAt <= claim.claimedAt)) map.set(id, claim);
  };
  for (const c of claims) {
    if (c.memberId !== member.id || !Number.isSafeInteger(c.claimedAt)) continue;
    newer(latest, c.sourceJobId || c.jobId, c);
    newer(aliases, issueFor(c), c);
  }
  const pending = new Map(), byIssue = new Map();
  for (const c of latest.values()) {
    if (c.automatic !== true || !c.sourceJobId || c.workerId !== workerId || (!c.retryOf && !ordinary(c))) continue;
    const issue = issueFor(c);
    if (issue && aliases.get(issue) !== c) continue;
    if (!c.retryOf && (c.status !== "rejected" || Math.max(c.claimedAt, c.reviewedAt || 0) < since ||
      !(c.draftSource ? validSource(c.draftSource) : c.draftCompatible === true))) continue;
    pending.set(c.sourceJobId, c);
    if (issue) byIssue.set(issue, c);
  }
  function previous(job) {
    return pending.get(job.id) || byIssue.get(issueFor(job));
  }
  function matches(job, source, prior) {
    if (prior.retryOf || job.id !== prior.sourceJobId || !ordinary(job) || job.kind === "practice") return false;
    const old = prior.draftSource;
    if (!old) return !source && job.draftCompatible === true && !job.repo && !job.programUrl && !job.issueUrl;
    return source?.kind === old.kind && source.repo === old.repo && source.ref === old.ref &&
      source.issueUrl === old.issueUrl && source.programUrl === old.programUrl;
  }
  return { pending, previous, matches };
}

export function retrySession(member, workerId, now) {
  const last = member.doctorRetries;
  return last?.workerId === workerId ? { ...last } : { workerId, since: midnight(now) };
}

// A paired worker may report focused checks it ran separately on an
// already rejected issue. Keep only counts, the checkout and time. These
// never enter the submitted draft, regrading, or any eligibility decision.
export function rememberChecks(session, checks, plan, now) {
  if (!Array.isArray(checks) || !checks.length || checks.length > 8) return;
  const allowed = new Map([...plan.pending.values()].map(row => [row.id, row]));
  const accepted = [];
  for (const c of checks) {
    const prior = allowed.get(c?.claimId);
    if (prior?.draftSource?.kind !== "issue" || prior.status !== "rejected" || prior.retryOf ||
        !Number.isSafeInteger(c.at) || c.at > now || c.at < Math.max(prior.reviewedAt || prior.claimedAt, now - DAY) ||
        typeof c.commit !== "string" || !/^[0-9a-f]{40}$/.test(c.commit) ||
        !Number.isSafeInteger(c.passed) || c.passed < 1 || c.passed > 1000 ||
        accepted.some(row => row.claimId === prior.id)) continue;
    accepted.push({ claimId: prior.id, at: c.at, commit: c.commit, passed: c.passed });
  }
  if (accepted.length) session.checks = accepted;
}

function pendingState(c, member, poll, now, block) {
  const updatedAt = c.reviewedAt || c.claimedAt;
  const nextAt = Math.max(nextDay(c.claimedAt), poll.cooldownUntil || 0,
    poll.state === "daily_limit" ? nextDay(poll.at) : 0);
  const detail = (state, reason) => ({ state, reason, attempt: 1, updatedAt, ...(state !== "unavailable" && nextAt > now ? { nextAt } : {}) });
  if (!poll.retryRejected) return detail("paused", "Automatic retries are off on this worker.");
  if (!member.workLimit) return detail("paused", "Automatic pickup is paused.");
  if (block === "unavailable") return detail("unavailable", "The original listing is closed, missing or has changed.");
  if (poll.cooldownUntil > now) return detail("waiting", "Waiting for the worker cooldown to end.");
  if (now - poll.at >= 15 * 60000) return detail("waiting", "Waiting for the paired worker to check in.");
  if (nextAt > now) return detail("queued", "One new attempt can start after the UTC day resets if the listing is eligible.");
  if (poll.reason === "catalog_unavailable") return detail("waiting", "Waiting for the Guild job list.");
  if (poll.state === "busy" || poll.reason === "capacity_full" || ["assigned", "revision"].includes(poll.state))
    return detail("waiting", "Waiting for a free worker slot.");
  if (block === "held") return detail("waiting", "Guild eligibility checks are holding this listing. The worker will check again.");
  return detail("queued", "The worker will try once when the listing is eligible.");
}

function attemptState(c, now) {
  const state = c.status === "open" && c.expiresAt > now ? "running"
    : ["accepted", "verified"].includes(c.status) ? "accepted"
    : ["submitted", "pending_verification"].includes(c.status) ? "submitted" : "stopped";
  const reason = {
    running: "The worker picked up a fresh attempt.",
    submitted: "The new draft is waiting for review.",
    accepted: "The new draft was accepted.",
    stopped: c.status === "rejected" ? "The retry was rejected. The one-retry limit has been reached."
      : "The retry ended without an accepted draft. No further automatic retry is planned.",
  }[state];
  return { state, reason, attempt: 1, updatedAt: Math.max(c.claimedAt, c.reviewedAt || 0, c.submittedAt || 0) };
}

export function addRetryStatus(snapshot, member, claims, poll, now, issueFor) {
  const session = member.doctorRetries;
  if (!session || session.workerId !== member.lastPairedWorkerId || !member.workerKey ||
      !poll || poll.railway || poll.at > now) return;
  const plan = retryPlan(member, claims, session.workerId, session.since, issueFor);
  const jobs = new Map(snapshot.jobs.map(job => [job.id, job]));
  const blocks = new Map(session.blocks);
  const counts = { enabled: poll.retryRejected === true, queued: 0, running: 0, stopped: 0 };
  for (const c of plan.pending.values()) {
    if (!ordinary(c)) continue;
    const result = c.retryOf ? attemptState(c, now) : pendingState(c, member, poll, now, blocks.get(c.id));
    if (["queued", "waiting", "paused"].includes(result.state)) counts.queued++;
    else if (result.state === "running") counts.running++;
    else if (result.state === "stopped") counts.stopped++;
    const row = jobs.get(c.id);
    if (row) row.retry = result;
    const original = c.retryOf && jobs.get(c.retryOf);
    if (original) original.retry = result;
  }
  for (const check of session.checks || []) {
    const job = jobs.get(check.claimId);
    if (job?.status !== "rejected" || job.tests?.status !== "skipped" || check.at > now) continue;
    job.tests = { status: "passed", preflight: true, total: check.passed, passed: check.passed, failed: 0,
      runner: "node", commit: check.commit, at: check.at, summary: "Focused checks passed. Reproducing the full issue may require further testing." };
  }
  snapshot.retries = counts;
}
