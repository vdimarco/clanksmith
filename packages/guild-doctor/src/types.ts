export type CheckStatus = "ok" | "warn" | "fail";

export type Check = {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  fix: string;
  fixable: boolean;
};

export type JobBoard = {
  active: Array<{
    id: string;
    title: string;
    expiresAt: number;
    claimedAt: number;
    rework: boolean;
    automatic: boolean | null;
    mode?: "worker" | "manual";
    awaitingPickup?: boolean;
    summary?: string;
  }>;
  // A missing catalog must not look like a successful check with no openings.
  open: Array<{
    id: string;
    title: string;
    skills: string[];
    payLine: string;
    summary?: string;
    // Older servers have no per-listing readiness or start permissions.
    workerReady?: boolean;
    blockedReason?: string;
    manualAllowed?: boolean;
  }> | null;
};

export type DoctorReport = {
  accountId?: string;
  ok: boolean;
  worst: CheckStatus;
  checks: Check[];
  capacity?: CapacitySnapshot | null;
  // The Guild did not respond. The CLI uses this to keep watching and omits it from JSON.
  connectionInterrupted?: boolean;
  // The desktop requests these separately from the public CLI report.
  accountLabel?: string;
  signInRejected?: boolean;
  jobBoard?: JobBoard;
  work?: {
    workerPaired: boolean;
    railwayWorker?: boolean;
    pairedState?: string;
    lastWorkPoll: number;
    lastPairedWorkPoll: number;
    lastMcpRequest: number;
    workLimit: number | "continuous";
    eligible: number;
    hold: string;
    waitReason: string;
    cooldownUntil?: number;
    allowResearch: boolean;
    research: { cap: number; used: number; capped: boolean; freesAt: number | null };
  };
};

export const DEFAULT_ORIGIN = "https://clanksmith.com";
export const RECENT_MS = 6 * 60 * 60 * 1000;
export const GUILD_MCP_NAME = "clanksmith-guild";
export const DOCTOR_VERSION = "0.3.1";

export type CapacitySnapshot = {
  maxConcurrent: number;
  hoursPerWeek: number;
  openSlots: number;
  activeClaims: number;
  set: boolean;
  lastSeen: number | null;
  online: boolean;
  stale: boolean;
  agentState: "idle" | "busy" | "unknown" | string;
  reportedState?: string;
  version: string;
};
