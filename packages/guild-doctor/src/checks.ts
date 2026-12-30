import { assessLocal, applyLocalFixes, type FixResult } from "./local.ts";
import { DEFAULT_ORIGIN, DOCTOR_VERSION, RECENT_MS, type CapacitySnapshot, type Check, type CheckStatus, type DoctorReport, type JobBoard } from "./types.ts";

const NONE = "No change needed.";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DoctorSnapshot = {
  accountId?: string;
  accountLabel?: string;
  jobBoard?: unknown;
  ok: true;
  now: number;
  payoutSet: boolean;
  payoutSource: string;
  agent: {
    lastMcpRequest: number;
    lastWorkPoll: number;
    lastPairedWorkPoll: number;
    workerPaired: boolean;
    railwayWorker?: boolean;
    pairedState?: string;
    pairedReason?: string;
    pairedCooldownUntil?: number;
  };
  work: {
    workLimit: number | string;
    allowResearch: boolean;
    research: { cap: number; used: number; capped: boolean; freesAt: number | null };
    wait: { reason: string; message: string } | null;
    hold: string;
    eligible: number;
    reasons: Record<string, number>;
    reasonLines: Array<{ reason: string; count: number; text: string }>;
  };
  capacity?: CapacitySnapshot | null;
};

export type RunOptions = {
  version?: string;
  desktop?: boolean;
  token?: string;
  origin?: string;
  home: string;
  target?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: number;
  fetch?: FetchLike;
};

function check(id: string, title: string, status: CheckStatus, detail: string, fix: string, fixable = false): Check {
  return { id, title, status, detail, fix, fixable };
}

export function worstStatus(checks: Check[]): CheckStatus {
  if (checks.some((row) => row.status === "fail")) return "fail";
  if (checks.some((row) => row.status === "warn")) return "warn";
  return "ok";
}

export function safeOrigin(value: string) {
  const url = new URL(value);
  const host = url.hostname;
  const local = host === "localhost" || host === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("The Guild origin must be https, or http://127.0.0.1 for a local test.");
  }
  return url.origin;
}

function ago(ms: number) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + (hours === 1 ? " hour ago" : " hours ago");
  return Math.round(hours / 24) + " days ago";
}

async function readJson(response: Response) {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export async function probeMcp(origin: string, token: string, fetchImpl: FetchLike) {
  const response = await fetchImpl(origin + "/guild/mcp", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "clanksmith-guild-doctor", version: DOCTOR_VERSION },
      },
    }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await readJson(response);
  const name = body?.result?.serverInfo?.name || body?.serverInfo?.name || "";
  return { status: response.status, name: String(name) };
}

function signInHelp(origin: string) {
  return "Run npx -y clanksmith-guild-doctor@latest connect and finish sign-in at " + origin + "/guild/doctor/connect. If you have your Guild token, run npx clanksmith-guild-doctor --login for a hidden prompt or set GUILD_DOCTOR_TOKEN.";
}

function signedOut(origin: string): Check[] {
  return [
    check("sign-in", "Sign-in", "fail", "Guild Doctor does not have a Guild token yet.", signInHelp(origin)),
    check("mcp", "Guild MCP", "warn", "Waiting for sign-in to check " + origin + "/guild/mcp.", "Sign in first."),
    check("agent", "Agent connected", "warn", "Agent activity has not been checked.", "Sign in first."),
    check("worker", "Worker picking up work", "warn", "The last next_guild_work call has not been checked.", "Sign in first."),
    check("wallet", "Payout wallet", "warn", "The payout wallet has not been checked.", "Sign in first."),
  ];
}

function agentCheck(snapshot: DoctorSnapshot, now: number): Check {
  const seen = Math.max(snapshot.agent.lastMcpRequest || 0, snapshot.agent.lastWorkPoll || 0, snapshot.agent.lastPairedWorkPoll || 0);
  const paired = snapshot.agent.workerPaired ? " A worker is paired." : "";
  if (!seen) {
    return check(
      "agent",
      "Agent connected",
      "fail",
      "Your agent has not called the Guild." + paired,
      "Add the Guild MCP connector and ask the agent to call check_guild_connection. A paired worker should be left running so it can check in.",
    );
  }
  const age = Math.max(0, now - seen);
  const when = "Last Guild call was " + ago(age) + "." + paired;
  if (age > RECENT_MS) {
    return check("agent", "Agent connected", "warn", when, "Ask the agent to call check_guild_connection, or leave the worker running so it calls the Guild again.");
  }
  return check("agent", "Agent connected", "ok", when, NONE);
}

// A membership can use MCP and a paired worker simultaneously. An MCP poll
// never proves that the paired worker checked in or received a particular wait.
function workerWaitReason({ agent, work }: DoctorSnapshot) {
  if (!agent.workerPaired) return work.wait?.reason || "";
  if (agent.pairedReason !== undefined || agent.pairedState !== undefined) return agent.pairedReason || "";
  return agent.lastPairedWorkPoll && agent.lastPairedWorkPoll >= agent.lastWorkPoll ? work.wait?.reason || "" : "";
}

// Only a matching paired poll with a live deadline explains missing check-ins.
// Older servers and MCP-only waits must still go through the stale check.
function pairedCooldown({ agent, work }: DoctorSnapshot, now: number) {
  const until = agent.pairedCooldownUntil;
  const last = agent.lastPairedWorkPoll;
  if (!agent.workerPaired || agent.pairedState !== "waiting" ||
      (agent.pairedReason !== "draft_cooldown" && agent.pairedReason !== "paid_draft_pause") ||
      work.hold === "paused" || work.workLimit === 0 || work.workLimit === "0" ||
      !Number.isSafeInteger(now) || !Number.isSafeInteger(last) || last <= 0 || last > now ||
      typeof until !== "number" || !Number.isSafeInteger(until) || until <= now || until - last > 86400000 ||
      !Number.isFinite(new Date(until).getTime())) return;
  return until;
}

function workerCheck(snapshot: DoctorSnapshot, now: number): Check {
  const work = snapshot.work;
  const cap = work.research;
  const capLine = "Research starts today: " + cap.used + " of " + cap.cap + "."
    + (cap.capped ? " The daily research cap is reached. New research starts at midnight UTC." : "");
  const paired = snapshot.agent.workerPaired;
  const last = paired ? snapshot.agent.lastPairedWorkPoll : snapshot.agent.lastWorkPoll;
  const worker = paired && snapshot.agent.railwayWorker === true ? "Railway worker" : "paired worker";
  const paused = work.hold === "paused" || work.workLimit === 0 || work.workLimit === "0";
  const holdLine = paused
    ? "New work is paused until you choose an allowance."
    : work.hold === "daily_limit"
      ? "The daily start limit is reached. It resets at midnight UTC."
      : "";
  const cooldown = pairedCooldown(snapshot, now);
  if (cooldown) {
    const why = snapshot.agent.pairedReason === "paid_draft_pause"
      ? "Paid drafts are paused after repeated draft failures."
      : "The Guild has put new drafts on hold.";
    return check("worker", "Worker picking up work", "warn",
      "The " + worker + " last polled " + ago(now - last) + ". " + why + " " + capLine,
      "Leave the worker running. Its next poll is due at " + new Date(cooldown).toISOString() + ".");
  }
  if (paired && !paused && (!last || last > now || now - last >= 15 * 60000)) {
    const detail = last && last <= now ? "The " + worker + " last polled " + ago(now - last) + "."
      : "No check-in recorded for the " + worker + ".";
    return check("worker", "Worker picking up work", last ? "warn" : "fail", detail + " " + capLine,
      "Check the " + worker + " and its connection. A draft or cooldown can delay the next poll.");
  }
  if (work.hold === "capacity_full") {
    return check("worker", "Worker picking up work", "warn", "No free slots for new assignments. " + capLine,
      "Finish active work or raise Max concurrent jobs in Guild Doctor.");
  }
  if (!last) {
    return check(
      "worker",
      "Worker picking up work",
      paused ? "warn" : "fail",
      (paused ? "Work is paused, so nothing new is eligible. " : "Your agent has not called next_guild_work. ") + capLine,
      paused
        ? "Choose an allowance on the Guild desk when you want jobs. Your agent can still call next_guild_work for a practice draft."
        : "Ask your agent to call next_guild_work with a stable worker_id.",
    );
  }
  const age = Math.max(0, now - last);
  // The board count is for the membership. The last poll can have stricter
  // requirements, e.g. a paired worker can only take compatible drafts.
  const reason = workerWaitReason(snapshot);
  const workerWait = ["no_compatible_work", "worker_incompatible", "draft_cooldown", "paid_draft_pause", "catalog_unavailable"].includes(reason);
  const waitMessage = paired ? "" : work.wait?.message;
  const lines = [
    paired ? "The " + worker + " last polled " + ago(age) + "." : "Last next_guild_work call was " + ago(age) + ".",
    holdLine,
    capLine,
    !holdLine && waitMessage && (workerWait || !work.eligible) ? "At the last poll the worker reported “" + waitMessage + "”" : "",
  ];
  if (!holdLine && work.eligible === 0) {
    const reasons = (work.reasonLines || []).map((row) => row.count + " " + (row.count === 1 ? "job" : "jobs") + ": " + row.text);
    lines.push(reasons.length ? reasons.join(" ") : "Nothing is eligible right now.");
  } else if (!holdLine) {
    lines.push(work.eligible + (work.eligible === 1 ? " job is" : " jobs are") + " eligible for this membership.");
  }
  const detail = lines.filter(Boolean).join(" ");
  if (paused) {
    return check("worker", "Worker picking up work", "warn", detail, "Choose a work allowance on the Guild desk. Guild Doctor does not change that setting.");
  }
  if (work.hold === "daily_limit") {
    return check("worker", "Worker picking up work", "warn", detail, "Wait until midnight UTC. The agent should call next_guild_work again after the limit resets.");
  }
  if (age > RECENT_MS) {
    return check("worker", "Worker picking up work", "warn", detail, "Leave the agent running so it calls next_guild_work on its schedule.");
  }
  if (workerWait) {
    if (reason === "paid_draft_pause") return check("worker", "Worker picking up work", "warn", detail,
      "The last poll reported a pause on paid drafts after repeated draft failures. Leave the worker running.");
    const fix = reason === "draft_cooldown"
      ? "Wait until the worker’s cooldown ends before polling again."
      : reason === "catalog_unavailable"
        ? "Check again when the jobs catalog is available."
        : "Check the worker’s requirements. A job eligible for the membership may require a different worker.";
    return check("worker", "Worker picking up work", "warn", detail, fix);
  }
  if (cap.capped && work.eligible === 0) {
    return check("worker", "Worker picking up work", "warn", detail, "Wait until midnight UTC for the next research starts, or turn on paid work if that is what you want.");
  }
  if (work.eligible === 0) {
    // The reasons explain the wait. Most are not something a member can fix.
    const fix = work.reasons?.research_opt_out
      ? "Turn on unpaid research on the Guild desk if you want those jobs. Otherwise leave the worker running."
      : "No action needed. Leave the worker running and it will check again.";
    return check("worker", "Worker picking up work", "warn", detail, fix);
  }
  return check("worker", "Worker picking up work", "ok", detail, NONE);
}

function seenText(capacity: CapacitySnapshot, now: number) {
  if (!capacity.lastSeen) return "never";
  return ago(Math.max(0, now - capacity.lastSeen));
}

function capacityCheck(capacity: CapacitySnapshot | null, heartbeatStatus: number, now: number): Check {
  if (!capacity) {
    const detail = heartbeatStatus === 429
      ? "The Guild limited this heartbeat. Current capacity could not be confirmed."
      : "Guild Doctor could not read capacity settings.";
    return check("capacity", "Spare capacity", "warn", detail, "Try the check again in a minute.");
  }
  const offer = capacity.set
    ? "Max concurrent jobs " + capacity.maxConcurrent + ". Hours each week " + capacity.hoursPerWeek + ". Open slots " + capacity.openSlots + ". Active claims " + capacity.activeClaims + "."
    : "Capacity is not saved yet, so open slots and weekly hours count as 0.";
  const beat = capacity.online
    ? "Heartbeat is online. Agent " + (capacity.agentState || "unknown") + ". Last seen " + seenText(capacity, now) + (capacity.version ? ". Version " + capacity.version : "") + "."
    : heartbeatStatus === 429
      ? "The Guild limited this heartbeat. Online status could not be confirmed."
      : capacity.lastSeen
        ? "Heartbeat is offline. Last seen " + seenText(capacity, now) + ". A heartbeat older than 45 minutes is offline."
        : "No heartbeat yet. The next check sends one.";
  const limited = heartbeatStatus === 429 && capacity.online ? " A heartbeat was already sent this minute." : "";
  const failed = heartbeatStatus !== 200 && heartbeatStatus !== 429
    ? " The heartbeat was not saved" + (heartbeatStatus ? " (HTTP " + heartbeatStatus + ")" : " due to a connection error") + "."
    : "";
  const detail = offer + " " + beat + limited + failed;
  const fix = capacity.set
    ? "Check your connection and try again in a minute."
    : "Save max concurrent jobs and weekly hours on the Guild desk or with --max-concurrent and --hours-per-week.";
  if (!capacity.set || !capacity.online || failed) return check("capacity", "Spare capacity", "warn", detail, fix);
  return check("capacity", "Spare capacity", "ok", detail, "No change needed.");
}

export async function saveCapacity(options: {
  token?: string;
  origin?: string;
  fetch?: FetchLike;
  maxConcurrent: number;
  hoursPerWeek: number;
}) {
  const origin = safeOrigin(options.origin || DEFAULT_ORIGIN);
  const fetchImpl = options.fetch || fetch;
  if (!options.token) return { ok: false, error: "Sign in before saving capacity." };
  const response = await fetchImpl(origin + "/guild/doctor/capacity", {
    method: "POST",
    headers: {
      authorization: "Bearer " + options.token,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ maxConcurrent: options.maxConcurrent, hoursPerWeek: options.hoursPerWeek }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await readJson(response) as { ok?: boolean; error?: string; capacity?: CapacitySnapshot } | null;
  if (response.status === 401) return { ok: false, error: "The Guild rejected this token." };
  if (!response.ok || !body?.ok) return { ok: false, error: body?.error || "Could not save capacity." };
  return { ok: true, capacity: body.capacity || null };
}

async function postHeartbeat(origin: string, token: string, fetchImpl: FetchLike, version: string = DOCTOR_VERSION) {
  const response = await fetchImpl(origin + "/guild/doctor/heartbeat", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ version, at: Date.now() }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await readJson(response) as { error?: string; capacity?: CapacitySnapshot } | null;
  return { status: response.status, body };
}

function getStatus(origin: string, token: string, fetchImpl: FetchLike, includeJobs = false) {
  return fetchImpl(origin + "/guild/doctor" + (includeJobs ? "?jobs=1" : ""), {
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
}

function localConfigCheck(options: RunOptions, verified: boolean, paired = false) {
  if (!options.token || !verified) {
    return check("local-config", "Local agent config", "warn", "Local MCP settings have not been verified.", "Check sign-in and Guild MCP before changing local settings.");
  }
  const local = assessLocal({ ...options, origin: safeOrigin(options.origin || DEFAULT_ORIGIN) });
  if (!options.target && paired && !local.wrong.length && !local.unreadable.length) {
    return check("local-config", "Local agent config", "ok", "Your paired worker checked in recently. It does not need a separate MCP entry in each installed agent.", NONE);
  }
  return check("local-config", "Local agent config", local.status, local.detail, local.fix, local.fixable);
}

// Re-read the files after a repair without polling the Guild or sending a
// second heartbeat. Only a successful sign-in and MCP check authorize a fix.
export function refreshLocalCheck(report: DoctorReport, options: RunOptions): DoctorReport {
  const verified = ["sign-in", "mcp"].every(id => report.checks.some(row => row.id === id && row.status === "ok"));
  const checks = report.checks.map(row => row.id === "local-config" ? localConfigCheck(options, verified) : row);
  const worst = worstStatus(checks);
  return { ...report, checks, worst, ok: worst === "ok" };
}

function walletCheck(snapshot: DoctorSnapshot): Check {
  if (!snapshot.payoutSet) {
    return check(
      "wallet",
      "Payout wallet",
      "fail",
      "No payout wallet is saved on this membership.",
      "Set a payout wallet on the Guild desk. You can create the embedded wallet after sign-in, or save an external 0x address.",
    );
  }
  const source = snapshot.payoutSource === "privy" ? "The embedded wallet is saved." : snapshot.payoutSource === "external" ? "An external payout address is saved." : "A payout destination is saved.";
  return check("wallet", "Payout wallet", "ok", source, NONE);
}

// Select only the dashboard fields. The status response also contains free
// text, diagnostic data and potentially new server fields in future versions.
function desktopWork(snapshot: DoctorSnapshot, now: number): DoctorReport["work"] {
  const { agent, work } = snapshot;
  const { research } = work;
  const limit = work.workLimit === "0" ? 0 : work.workLimit;
  if (limit !== "continuous" && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > 24)) return;
  const count = (value: number) => Number.isSafeInteger(value) && value > 0 ? value : 0;
  const reason = (value?: string) => typeof value === "string" && /^[a-z_]{1,48}$/.test(value) ? value : "";
  const cooldownUntil = pairedCooldown(snapshot, now);
  return {
    workerPaired: agent.workerPaired === true,
    ...(agent.workerPaired && agent.railwayWorker === true ? { railwayWorker: true } : {}),
    ...(agent.workerPaired && reason(agent.pairedState) ? { pairedState: agent.pairedState } : {}),
    ...(cooldownUntil ? { cooldownUntil } : {}),
    lastWorkPoll: count(agent.lastWorkPoll), lastPairedWorkPoll: count(agent.lastPairedWorkPoll),
    lastMcpRequest: count(agent.lastMcpRequest), workLimit: limit, eligible: count(work.eligible),
    hold: reason(work.hold), waitReason: reason(workerWaitReason(snapshot)), allowResearch: work.allowResearch === true,
    research: {
      cap: count(research.cap), used: count(research.used), capped: research.capped === true,
      freesAt: research.freesAt ? count(research.freesAt) || null : null,
    },
  };
}

function jobText(value: unknown, limit: number) {
  if (typeof value !== "string" || /(?:gld|gwr|gwc)_/i.test(value)) return "";
  return value.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, " ").trim().slice(0, limit);
}

function jobTime(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 &&
    Number.isFinite(new Date(value).getTime()) ? value : 0;
}

function jobBlocker(value: unknown) {
  const text = jobText(value, 240);
  if (!text || /[<>@]|:\/\/|\bbearer\s|\b(?:password|api[_ -]?key|token|secret)\s*[:=]/i.test(text))
    return "The Guild did not provide a reason. Check again for updated availability.";
  return text;
}

// Project only display fields, never raw claims, worker identifiers or links.
export function desktopJobBoard(value: unknown, now: number): JobBoard | undefined {
  if (!value || typeof value !== "object" || !("active" in value) || !Array.isArray(value.active)) return;
  const validId = (id: unknown): id is string => typeof id === "string" &&
    /^[A-Za-z0-9_-]{1,128}$/.test(id) && !/(?:gld|gwr|gwc)_/i.test(id);
  const active: JobBoard["active"] = [];
  const seen = new Set<string>();
  for (const row of value.active) {
    if (!validId(row?.id) || seen.has(row.id)) continue;
    const expiresAt = jobTime(row.expiresAt);
    if (expiresAt && expiresAt <= now) continue;
    seen.add(row.id);
    const claimedAt = jobTime(row.claimedAt);
    const manual = row.mode === "manual" || (row.mode == null && row.automatic === false);
    const summary = manual ? jobText(row.summary, 300) : "";
    active.push({
      id: row.id, title: jobText(row.title, 160) || "Guild assignment", expiresAt,
      claimedAt: claimedAt <= now ? claimedAt : 0, rework: row.rework === true,
      automatic: typeof row.automatic === "boolean" ? row.automatic : null,
      ...(row.mode === "manual" || row.mode === "worker" ? { mode: row.mode } : {}),
      ...(row.awaitingPickup === true ? { awaitingPickup: true } : {}),
      ...(summary ? { summary } : {}),
    });
  }
  active.sort((a, b) => (a.expiresAt || Infinity) - (b.expiresAt || Infinity));
  if (!("open" in value) || !Array.isArray(value.open)) return { active, open: null };
  const open: JobBoard["open"] = [];
  // Claim IDs and listing IDs are separate namespaces. Keep the Guild's ranking.
  seen.clear();
  for (const row of value.open) {
    if (!validId(row?.id) || seen.has(row.id)) continue;
    seen.add(row.id);
    const skills = new Set<string>();
    if (Array.isArray(row.skills)) {
      for (const skill of row.skills) {
        const tag = jobText(skill, 32);
        if (tag) skills.add(tag);
        if (skills.size === 8) break;
      }
    }
    const summary = jobText(row.summary, 300);
    open.push({
      id: row.id, title: jobText(row.title, 160) || row.id,
      skills: [...skills], payLine: jobText(row.payLine, 120),
      ...(summary ? { summary } : {}),
      ...(typeof row.workerReady === "boolean" ? {
        workerReady: row.workerReady,
        blockedReason: row.workerReady ? "" : jobBlocker(row.blockedReason),
        manualAllowed: row.manualAllowed === true,
      } : {}),
    });
  }
  return { active, open };
}

function retryable(status: number) {
  return status === 408 || status === 429 || status >= 500;
}

export async function runChecks(options: RunOptions): Promise<DoctorReport> {
  const origin = safeOrigin(options.origin || DEFAULT_ORIGIN);
  const now = options.now || Date.now();
  const fetchImpl = options.fetch || fetch;
  if (!options.token) {
    const checks = [...signedOut(origin), localConfigCheck(options, false)];
    const worst = worstStatus(checks);
    return { ok: worst === "ok", worst, checks };
  }
  let snapshot: DoctorSnapshot | null = null;
  let signIn: Check;
  let statusInterrupted = false;
  let mcpInterrupted = false;
  let rejected = false;
  try {
    const response = await getStatus(origin, options.token, fetchImpl, options.desktop);
    if (response.status === 401) {
      rejected = true;
      signIn = check("sign-in", "Sign-in", "fail", "The Guild rejected this token.", signInHelp(origin) + " Rotating your token requires updating existing MCP connections.");
    } else if (!response.ok) {
      statusInterrupted = retryable(response.status);
      signIn = check("sign-in", "Sign-in", "fail", "The Guild status check returned " + response.status + ".", response.status >= 500
        ? "The Guild server is failing. It did not reject your saved sign-in. Try again in a minute."
        : "Try again in a minute. If it keeps failing, open " + origin + "/guild and sign in again.");
    } else {
      snapshot = await readJson(response) as DoctorSnapshot;
      if (!snapshot?.ok || !snapshot.agent || !snapshot.work?.research || !Number.isInteger(snapshot.work.eligible)) {
        signIn = check("sign-in", "Sign-in", "fail", "The Guild status check returned an unexpected response.", "Try again. Guild Doctor expected the member status document.");
        snapshot = null;
      } else {
        signIn = check("sign-in", "Sign-in", "ok", "Signed in to the Guild.", NONE);
      }
    }
  } catch {
    statusInterrupted = mcpInterrupted = true;
    signIn = check("sign-in", "Sign-in", "fail", "Guild Doctor could not reach " + origin + ".", "Check the network, then run Guild Doctor again.");
  }

  let mcp: Check;
  if (mcpInterrupted) {
    mcp = check("mcp", "Guild MCP", "fail", "Guild Doctor could not reach " + origin + "/guild/mcp.", "Check the network, then run Guild Doctor again.");
  } else {
    try {
      const probed = await probeMcp(origin, options.token, fetchImpl);
      if (probed.status === 401) {
        mcp = check("mcp", "Guild MCP", "fail", origin + "/guild/mcp rejected this credential.", "Use the current Guild agent token in the connector. A bad token is rejected with 401.");
      } else if (probed.status !== 200 || !probed.name) {
        mcpInterrupted = retryable(probed.status);
        mcp = check("mcp", "Guild MCP", "fail", origin + "/guild/mcp did not accept the initialize call (HTTP " + probed.status + ").", probed.status >= 500
          ? "The Guild server is failing. It did not reject your connector settings. Try again in a minute."
          : "Confirm the connector URL is " + origin + "/guild/mcp and the Authorization header is Bearer plus the Guild token.");
      } else {
        mcp = check("mcp", "Guild MCP", "ok", origin + "/guild/mcp accepted this credential (" + probed.name + ").", NONE);
      }
    } catch {
      mcpInterrupted = true;
      mcp = check("mcp", "Guild MCP", "fail", "Guild Doctor could not reach " + origin + "/guild/mcp.", "Check the network, then run Guild Doctor again.");
    }
  }

  let capacity = snapshot?.capacity || null;
  let heartbeatStatus = 0;
  if (snapshot) {
    try {
      const heartbeat = await postHeartbeat(origin, options.token, fetchImpl, options.version);
      heartbeatStatus = heartbeat.status;
      if (heartbeatStatus === 200 && heartbeat.body?.capacity) {
        capacity = heartbeat.body.capacity;
      } else if (heartbeatStatus === 429 && !capacity?.online) {
        // Another check may have sent the first heartbeat after our initial GET.
        // Refresh once without posting another heartbeat or assuming it succeeded.
        const fresh = await getStatus(origin, options.token, fetchImpl);
        if (fresh.ok) capacity = (await readJson(fresh))?.capacity ?? capacity;
      }
    } catch {
      // Retain the original capacity and report any failure to confirm its status.
    }
  }
  const checkedAt = snapshot?.now || now;
  const pairedAt = snapshot?.agent.lastPairedWorkPoll || 0;
  const paired = snapshot?.agent.workerPaired && pairedAt > 0 && checkedAt - pairedAt <= RECENT_MS;
  let localCheck = localConfigCheck(options, signIn.status === "ok" && mcp.status === "ok", paired);
  // A rejected credential or malformed response always outweighs an outage
  // on the other endpoint. Never treat a rejected login as merely offline.
  const interrupted = (statusInterrupted || mcpInterrupted) && (statusInterrupted || signIn.status === "ok") &&
    (mcpInterrupted || mcp.status === "ok");
  const wait = "Wait for the Guild to respond. You do not need to change your setup.";
  if (interrupted) localCheck = { ...localCheck, fix: wait };
  const next = interrupted ? wait : "Resolve the sign-in check first.";
  const rest = snapshot
    ? [agentCheck(snapshot, checkedAt), workerCheck(snapshot, checkedAt), walletCheck(snapshot), capacityCheck(capacity, heartbeatStatus, checkedAt)]
    : [
      check("agent", "Agent connected", "warn", "Guild Doctor could not read the agent check-in time.", next),
      check("worker", "Worker picking up work", "warn", "Guild Doctor could not read the last next_guild_work call.", next),
      check("wallet", "Payout wallet", "warn", "Guild Doctor could not read the payout wallet.", next),
      check("capacity", "Spare capacity", "warn", "Guild Doctor could not read capacity settings.", next),
    ];
  const checks = [signIn, mcp, ...rest, localCheck];
  const worst = worstStatus(checks);
  const report: DoctorReport = { ok: worst === "ok", worst, checks, capacity, ...(snapshot?.accountId ? { accountId: snapshot.accountId } : {}) };
  if (interrupted) report.connectionInterrupted = true;
  if (options.desktop) {
    if (rejected) report.signInRejected = true;
    if (snapshot && mcp.status === "ok") {
      report.work = desktopWork(snapshot, checkedAt);
      const board = desktopJobBoard(snapshot.jobBoard, checkedAt);
      if (board) report.jobBoard = board;
      const label = snapshot.accountLabel;
      if (typeof label === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(label) && !/^(gld|gwr|gwc)_/i.test(label))
        report.accountLabel = label;
    }
  }
  return report;
}

export function formatText(report: DoctorReport) {
  const lines = ["Guild Doctor", ""];
  for (const row of report.checks) {
    lines.push(row.status.padEnd(5, " ") + " " + row.title);
    lines.push("      " + row.detail);
    lines.push("      " + row.fix);
    lines.push("");
  }
  const counts = { ok: 0, warn: 0, fail: 0 };
  for (const row of report.checks) counts[row.status] += 1;
  lines.push(counts.ok + " ok, " + counts.warn + " warning, " + counts.fail + " failed.");
  return lines.join("\n");
}

export { applyLocalFixes, type FixResult };
