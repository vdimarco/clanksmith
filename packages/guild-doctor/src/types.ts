export type CheckStatus = "ok" | "warn" | "fail";

export type Check = {
  id: string;
  title: string;
  status: CheckStatus;
  detail: string;
  fix: string;
  fixable: boolean;
};

export type DoctorReport = {
  ok: boolean;
  worst: CheckStatus;
  checks: Check[];
};

export const DEFAULT_ORIGIN = "https://clanksmith.com";
export const RECENT_MS = 6 * 60 * 60 * 1000;
export const GUILD_MCP_NAME = "clanksmith-guild";
