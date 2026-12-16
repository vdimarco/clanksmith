import { assessLocal, applyLocalFixes, type FixResult } from "./local.ts";
import { DEFAULT_ORIGIN, DOCTOR_VERSION, RECENT_MS, type CapacitySnapshot, type Check, type CheckStatus, type DoctorReport } from "./types.ts";

const NONE = "No change needed.";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type DoctorSnapshot = {
  ok: true;
  now: number;
  payoutSet: boolean;
  payoutSource: string;
  agent: {
    lastMcpRequest: number;
    lastWorkPoll: number;
    lastPairedWorkPoll: number;
    workerPaired: boolean;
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
  token?: string;
  origin?: string;
  home: string;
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
  if (minutes < 60) return minutes + " minutes ago";
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + " hours ago";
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

function signedOut(origin: string): Check[] {
  const fix = "Open " + origin + " and use the Guild sign-in link from your email. Then click Connect Guild Doctor. Guild Doctor stores the token on this computer. Nothing is pasted.";
  return [
    check("sign-in", "Sign-in", "fail", "Guild Doctor does not have a Guild token yet.", fix),
    check("mcp", "Guild MCP", "fail", "Guild Doctor has not checked " + origin + "/guild/mcp because there is no token.", "Sign in first. The same Guild token is what the MCP connector uses."),
    check("agent", "Agent connected", "fail", "Guild Doctor cannot see whether your agent has called the Guild.", "Sign in first."),
    check("worker", "Worker picking up work", "fail", "Guild Doctor cannot see the last next_guild_work call.", "Sign in first."),
    check("wallet", "Payout wallet", "fail", "Guild Doctor cannot see whether a payout wallet is saved.", "Sign in first."),
  ];
}

function agentCheck(snapshot: DoctorSnapshot, now: number): Check {
  const seen = Math.max(snapshot.agent.lastMcpRequest || 0, snapshot.agent.lastWorkPoll || 0, snapshot.agent.lastPairedWorkPoll || 0);
  const paired = snapshot.agent.workerPaired ? " A local worker is paired." : "";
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

function workerCheck(snapshot: DoctorSnapshot, now: number): Check {
  const work = snapshot.work;
  const cap = work.research;
  const capLine = "Research starts today: " + cap.used + " of " + cap.cap + "."
    + (cap.capped ? " The daily research cap is reached. New research starts at midnight UTC." : "");
  const last = snapshot.agent.lastWorkPoll || 0;
  const holdLine = work.hold === "paused"
    ? "New work is paused until you choose an allowance."
    : work.hold === "daily_limit"
      ? "The daily start limit is reached. It resets at midnight UTC."
      : "";
  if (!last) {
    const paused = work.hold === "paused" || work.workLimit === 0 || work.workLimit === "0";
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
  const lines = [
    "Last next_guild_work call was " + ago(age) + ".",
    holdLine,
    capLine,
    work.wait?.message || "",
  ];
  if (!holdLine && work.eligible === 0) {
    const reasons = (work.reasonLines || []).map((row) => row.count + " " + (row.count === 1 ? "job" : "jobs") + ": " + row.text);
    lines.push(reasons.length ? reasons.join(" ") : "Nothing is eligible right now.");
  } else if (!holdLine) {
    lines.push(work.eligible + (work.eligible === 1 ? " job is" : " jobs are") + " eligible.");
  }
  const detail = lines.filter(Boolean).join(" ");
  const stale = age > RECENT_MS && work.workLimit !== 0 && work.workLimit !== "0";
  const blocked = Boolean(holdLine || cap.capped || work.eligible === 0);
  if (stale) {
    return check("worker", "Worker picking up work", "warn", detail, "Leave the agent running so it calls next_guild_work on its schedule.");
  }
  if (work.hold === "paused") {
    return check("worker", "Worker picking up work", "warn", detail, "Choose a work allowance on the Guild desk. Guild Doctor does not change that setting.");
  }
  if (work.hold === "daily_limit") {
    return check("worker", "Worker picking up work", "warn", detail, "Wait until midnight UTC. The agent should call next_guild_work again after the limit resets.");
  }
  if (cap.capped && work.eligible === 0) {
    return check("worker", "Worker picking up work", "warn", detail, "Wait until midnight UTC for the next research starts, or turn on paid work if that is what you want.");
  }
  if (blocked) {
    const fix = work.wait?.message || (work.reasonLines?.[0]?.text) || "Call next_guild_work again later. Nothing eligible is a Guild queue state, not a broken connector.";
    return check("worker", "Worker picking up work", "warn", detail, fix);
  }
  return check("worker", "Worker picking up work", "ok", detail, NONE);
}

function seenText(capacity: CapacitySnapshot) {
  if (!capacity.lastSeen) return "never";
  return ago(Math.max(0, Date.now() - capacity.lastSeen));
}

function capacityCheck(snapshot: DoctorSnapshot | null, heartbeat: { status: number; body: { error?: string; capacity?: CapacitySnapshot } | null } | null): Check {
  const capacity = heartbeat?.status === 200 && heartbeat.body?.capacity ? heartbeat.body.capacity : snapshot?.capacity;
  if (!capacity) {
    const detail = heartbeat && heartbeat.status !== 200 && heartbeat.status !== 429
      ? "Guild Doctor could not send a heartbeat (HTTP " + heartbeat.status + ")."
      : "Guild Doctor could not read capacity settings.";
    return check("capacity", "Spare capacity", "warn", detail, "Open the Guild and save max concurrent jobs and weekly hours. Guild Doctor does not change other Guild data.");
  }
  const offer = capacity.set
    ? "Max concurrent jobs " + capacity.maxConcurrent + ". Hours each week " + capacity.hoursPerWeek + ". Open slots " + capacity.openSlots + ". Active claims " + capacity.activeClaims + "."
    : "Capacity is not saved yet, so open slots and weekly hours count as 0.";
  const beat = capacity.online
    ? "Heartbeat is online. Agent " + (capacity.agentState || "unknown") + ". Last seen " + seenText(capacity) + (capacity.version ? ". Version " + capacity.version : "") + "."
    : capacity.lastSeen
      ? "Heartbeat is offline. Last seen " + seenText(capacity) + ". A heartbeat older than 45 minutes is offline."
      : "No heartbeat yet. The next check sends one.";
  const limited = heartbeat?.status === 429 ? " A heartbeat was already sent this minute." : "";
  const failed = heartbeat && heartbeat.status !== 200 && heartbeat.status !== 429
    ? " The heartbeat was not saved (HTTP " + heartbeat.status + ")."
    : "";
  const detail = offer + " " + beat + limited + failed;
  const fix = capacity.set
    ? "Change max concurrent jobs or weekly hours in this window, on the Guild desk, or with --max-concurrent and --hours-per-week."
    : "Save max concurrent jobs and weekly hours. You can change them later.";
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

async function postHeartbeat(origin: string, token: string, fetchImpl: FetchLike) {
  const response = await fetchImpl(origin + "/guild/doctor/heartbeat", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ version: DOCTOR_VERSION, at: Date.now() }),
    signal: AbortSignal.timeout(8000),
  });
  const body = await readJson(response) as { error?: string; capacity?: CapacitySnapshot } | null;
  return { status: response.status, body };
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

export async function runChecks(options: RunOptions): Promise<DoctorReport> {
  const origin = safeOrigin(options.origin || DEFAULT_ORIGIN);
  const now = options.now || Date.now();
  const fetchImpl = options.fetch || fetch;
  const local = assessLocal({ home: options.home, origin, token: options.token || "", platform: options.platform, env: options.env });
  const localCheck = check("local-config", "Local agent config", local.status, local.detail, local.fix, local.fixable);
  if (!options.token) {
    const checks = [...signedOut(origin), localCheck];
    const worst = worstStatus(checks);
    return { ok: worst === "ok", worst, checks };
  }
  let snapshot: DoctorSnapshot | null = null;
  let signIn: Check;
  try {
    const response = await fetchImpl(origin + "/guild/doctor", {
      headers: { authorization: "Bearer " + options.token, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 401) {
      signIn = check("sign-in", "Sign-in", "fail", "The Guild rejected this token.", "Open the Guild sign-in email again. A pending membership has no token until that link is opened. Rotating the token on the desk replaces this one.");
    } else if (!response.ok) {
      signIn = check("sign-in", "Sign-in", "fail", "The Guild status check returned " + response.status + ".", "Try again in a minute. If it keeps failing, open " + origin + "/guild and sign in again.");
    } else {
      snapshot = await readJson(response) as DoctorSnapshot;
      if (!snapshot?.agent || !snapshot.work) {
        signIn = check("sign-in", "Sign-in", "fail", "The Guild status check returned an unexpected response.", "Try again. Guild Doctor expected the member status document.");
        snapshot = null;
      } else {
        signIn = check("sign-in", "Sign-in", "ok", "Signed in to the Guild.", NONE);
      }
    }
  } catch {
    signIn = check("sign-in", "Sign-in", "fail", "Guild Doctor could not reach " + origin + ".", "Check the network, then run Guild Doctor again.");
  }

  let mcp: Check;
  if (signIn.status === "fail" && signIn.detail.startsWith("Guild Doctor could not reach")) {
    mcp = check("mcp", "Guild MCP", "fail", "Guild Doctor could not reach " + origin + "/guild/mcp.", "Check the network, then run Guild Doctor again.");
  } else {
    try {
      const probed = await probeMcp(origin, options.token, fetchImpl);
      if (probed.status === 401) {
        mcp = check("mcp", "Guild MCP", "fail", origin + "/guild/mcp rejected this credential.", "Use the current Guild agent token in the connector. A bad token is rejected with 401.");
      } else if (probed.status !== 200 || !probed.name) {
        mcp = check("mcp", "Guild MCP", "fail", origin + "/guild/mcp did not accept the initialize call (HTTP " + probed.status + ").", "Confirm the connector URL is " + origin + "/guild/mcp and the Authorization header is Bearer plus the Guild token.");
      } else {
        mcp = check("mcp", "Guild MCP", "ok", origin + "/guild/mcp accepted this credential (" + probed.name + ").", NONE);
      }
    } catch {
      mcp = check("mcp", "Guild MCP", "fail", "Guild Doctor could not reach " + origin + "/guild/mcp.", "Check the network, then run Guild Doctor again.");
    }
  }

  let heartbeat: { status: number; body: { error?: string; capacity?: CapacitySnapshot } | null } | null = null;
  if (snapshot) {
    try {
      heartbeat = await postHeartbeat(origin, options.token, fetchImpl);
    } catch {
      heartbeat = { status: 0, body: null };
    }
  }
  const capacity = heartbeat?.status === 200 && heartbeat.body?.capacity ? heartbeat.body.capacity : snapshot?.capacity || null;
  const rest = snapshot
    ? [agentCheck(snapshot, snapshot.now || now), workerCheck(snapshot, snapshot.now || now), walletCheck(snapshot), capacityCheck(snapshot, heartbeat)]
    : [
      check("agent", "Agent connected", "fail", "Guild Doctor could not read the agent check-in time.", signIn.fix),
      check("worker", "Worker picking up work", "fail", "Guild Doctor could not read the last next_guild_work call.", signIn.fix),
      check("wallet", "Payout wallet", "fail", "Guild Doctor could not read the payout wallet.", signIn.fix),
      capacityCheck(null, heartbeat),
    ];
  const checks = [signIn, mcp, ...rest, localCheck];
  const worst = worstStatus(checks);
  return { ok: worst === "ok", worst, checks, capacity };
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
