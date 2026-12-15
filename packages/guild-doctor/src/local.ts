import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_ORIGIN, GUILD_MCP_NAME } from "./types.ts";

export type ConfigFormat = "mcpServers" | "vscode-servers" | "codex-toml";

export type ConfigTarget = {
  id: string;
  label: string;
  path: string;
  format: ConfigFormat;
  installed: boolean;
  exists: boolean;
};

export type LocalAssessment = {
  targets: ConfigTarget[];
  correct: string[];
  wrong: string[];
  unreadable: string[];
  status: "ok" | "warn" | "fail";
  detail: string;
  fix: string;
  fixable: boolean;
};

export type FixResult = {
  path: string;
  action: "updated" | "created" | "skipped" | "failed";
  backup?: string;
  error?: string;
};

const NONE = "No change needed.";

function appData(home: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return "";
}

export function configTargets(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): ConfigTarget[] {
  const roaming = appData(home, env, platform);
  const claudeDesktop = platform === "darwin"
    ? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
    : platform === "win32"
      ? join(roaming, "Claude", "claude_desktop_config.json")
      : join(home, ".config", "Claude", "claude_desktop_config.json");
  const vscode = platform === "darwin"
    ? join(home, "Library", "Application Support", "Code", "User", "mcp.json")
    : platform === "win32"
      ? join(roaming, "Code", "User", "mcp.json")
      : join(home, ".config", "Code", "User", "mcp.json");
  const specs: Array<Omit<ConfigTarget, "installed" | "exists">> = [
    { id: "cursor", label: "Cursor", path: join(home, ".cursor", "mcp.json"), format: "mcpServers" },
    { id: "claude-desktop", label: "Claude Desktop", path: claudeDesktop, format: "mcpServers" },
    { id: "claude-code", label: "Claude Code", path: join(home, ".claude.json"), format: "mcpServers" },
    { id: "codex", label: "Codex", path: join(home, ".codex", "config.toml"), format: "codex-toml" },
    { id: "vscode", label: "VS Code", path: vscode, format: "vscode-servers" },
    { id: "windsurf", label: "Windsurf", path: join(home, ".codeium", "windsurf", "mcp_config.json"), format: "mcpServers" },
  ];
  return specs.map((spec) => {
    const exists = existsSync(spec.path);
    const installed = spec.id === "claude-code"
      ? exists || existsSync(join(home, ".claude"))
      : existsSync(dirname(spec.path));
    return { ...spec, exists, installed };
  });
}

export function mcpUrl(origin: string) {
  return origin.replace(/\/$/, "") + "/guild/mcp";
}

function bearer(token: string) {
  return "Bearer " + token;
}

function entryOk(entry: unknown, origin: string, token: string) {
  if (!entry || typeof entry !== "object") return false;
  const row = entry as { url?: unknown; headers?: Record<string, unknown> };
  const url = String(row.url || "");
  const headers = row.headers || {};
  const auth = String(headers.Authorization || headers.authorization || "");
  if (url !== mcpUrl(origin)) return false;
  if (!token) return auth.startsWith("Bearer gld_");
  return auth === bearer(token);
}

function jsonEntry(parsed: unknown, format: ConfigFormat) {
  if (!parsed || typeof parsed !== "object") return undefined;
  const root = parsed as Record<string, unknown>;
  const bag = format === "vscode-servers" ? root.servers : root.mcpServers;
  if (!bag || typeof bag !== "object") return undefined;
  return (bag as Record<string, unknown>)[GUILD_MCP_NAME];
}

function tomlOk(text: string, origin: string, token: string) {
  const url = mcpUrl(origin).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const urlOk = new RegExp("^url\\s*=\\s*\"" + url + "\"\\s*$", "m").test(text);
  if (!urlOk) return false;
  if (!token) return /^Authorization\s*=\s*"Bearer gld_[^"]+"\s*$/m.test(text);
  const auth = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("^Authorization\\s*=\\s*\"Bearer " + auth + "\"\\s*$", "m").test(text);
}

function readTarget(target: ConfigTarget, origin: string, token: string): "correct" | "wrong" | "missing" | "unreadable" {
  if (!target.exists) return "missing";
  if (target.format === "codex-toml") {
    try {
      return tomlOk(readFileSync(target.path, "utf8"), origin, token) ? "correct" : "wrong";
    } catch {
      return "unreadable";
    }
  }
  try {
    const parsed = JSON.parse(readFileSync(target.path, "utf8"));
    const entry = jsonEntry(parsed, target.format);
    if (!entry) return "missing";
    return entryOk(entry, origin, token) ? "correct" : "wrong";
  } catch {
    return "unreadable";
  }
}

export function assessLocal(options: {
  home: string;
  origin?: string;
  token?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}): LocalAssessment {
  const origin = (options.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  const token = options.token || "";
  const targets = configTargets(options.home, options.platform, options.env).filter((target) => target.installed);
  const correct: string[] = [];
  const wrong: string[] = [];
  const unreadable: string[] = [];
  let missing = 0;
  for (const target of targets) {
    const state = readTarget(target, origin, token);
    if (state === "correct") correct.push(target.label);
    else if (state === "unreadable") unreadable.push(target.label);
    else if (state === "missing") missing += 1;
    else wrong.push(target.label);
    if (state === "missing") wrong.push(target.label);
  }
  if (!targets.length) {
    return {
      targets, correct, wrong, unreadable,
      status: "warn",
      detail: "No Claude Desktop, Claude Code, Cursor, Codex, VS Code, or Windsurf config was found on this computer.",
      fix: "Install one of those agents, or skip this check if your agent is remote, such as Grok Bot.",
      fixable: false,
    };
  }
  if (unreadable.length && !correct.length) {
    return {
      targets, correct, wrong, unreadable,
      status: "fail",
      detail: unreadable.join(", ") + " has a config Guild Doctor could not read. The file was left unchanged.",
      fix: "Repair that config so it is valid, then run Guild Doctor again.",
      fixable: false,
    };
  }
  const needsWrite = wrong.length > 0 || missing > 0;
  if (!needsWrite && !unreadable.length) {
    return {
      targets, correct, wrong, unreadable,
      status: "ok",
      detail: "The Guild MCP entry is present and correct in " + correct.join(", ") + ".",
      fix: NONE,
      fixable: false,
    };
  }
  if (!token) {
    return {
      targets, correct, wrong, unreadable,
      status: "fail",
      detail: "The Guild MCP entry is missing or does not match " + mcpUrl(origin) + " in " + [...new Set(wrong)].join(", ") + ".",
      fix: "Sign in with your Guild link first. Guild Doctor can then write the entry and keep a backup of the current file.",
      fixable: false,
    };
  }
  const names = [...new Set([...wrong, ...unreadable])];
  return {
    targets, correct, wrong: names, unreadable,
    status: "fail",
    detail: "The Guild MCP entry is missing or incorrect in " + names.join(", ") + "."
      + (unreadable.length ? " Unreadable files are left unchanged." : ""),
    fix: "Write the Guild MCP entry for " + mcpUrl(origin) + ". Guild Doctor copies the current file to a .bak backup first.",
    fixable: wrong.length > 0,
  };
}

function guildJsonEntry(origin: string, token: string) {
  return { type: "http", url: mcpUrl(origin), headers: { Authorization: bearer(token) } };
}

function backupPath(path: string, now: Date) {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  let candidate = path + ".bak-" + stamp;
  let n = 2;
  while (existsSync(candidate)) {
    candidate = path + ".bak-" + stamp + "-" + n;
    n += 1;
  }
  return candidate;
}

function protect(path: string) {
  try { chmodSync(path, 0o600); } catch { /* Windows may ignore the mode. */ }
}

function writeJson(target: ConfigTarget, origin: string, token: string) {
  const key = target.format === "vscode-servers" ? "servers" : "mcpServers";
  let parsed: Record<string, unknown> = {};
  if (target.exists) {
    parsed = JSON.parse(readFileSync(target.path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The config is not a JSON object.");
  }
  const bag = parsed[key];
  const servers = bag && typeof bag === "object" && !Array.isArray(bag) ? { ...(bag as Record<string, unknown>) } : {};
  servers[GUILD_MCP_NAME] = guildJsonEntry(origin, token);
  parsed[key] = servers;
  writeFileSync(target.path, JSON.stringify(parsed, null, 2) + "\n");
  protect(target.path);
}

function stripTomlSections(text: string) {
  const names = new Set(["mcp_servers.clanksmith-guild", "mcp_servers.clanksmith-guild.http_headers"]);
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const header = /^\[(.+)\]\s*$/.exec(line);
    if (header) skipping = names.has(header[1]);
    if (!skipping) kept.push(line);
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

function writeToml(target: ConfigTarget, origin: string, token: string) {
  const current = target.exists ? readFileSync(target.path, "utf8") : "";
  const base = stripTomlSections(current);
  const block = [
    "[mcp_servers.clanksmith-guild]",
    "url = \"" + mcpUrl(origin) + "\"",
    "",
    "[mcp_servers.clanksmith-guild.http_headers]",
    "Authorization = \"Bearer " + token + "\"",
    "",
  ].join("\n");
  const next = (base ? base.replace(/\s*$/, "\n\n") : "") + block;
  writeFileSync(target.path, next);
  protect(target.path);
}

export function applyLocalFixes(options: {
  home: string;
  token: string;
  origin?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: Date;
}): FixResult[] {
  const assessment = assessLocal(options);
  if (!assessment.fixable) {
    return assessment.targets.map((target) => ({ path: target.path, action: "skipped" as const }));
  }
  const origin = (options.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  const now = options.now || new Date();
  const results: FixResult[] = [];
  for (const target of assessment.targets) {
    const state = readTarget(target, origin, options.token);
    if (state === "correct" || state === "unreadable") {
      results.push({ path: target.path, action: "skipped" });
      continue;
    }
    try {
      mkdirSync(dirname(target.path), { recursive: true });
      let backup = "";
      if (target.exists) {
        backup = backupPath(target.path, now);
        copyFileSync(target.path, backup);
        protect(backup);
      }
      if (target.format === "codex-toml") writeToml(target, origin, options.token);
      else writeJson(target, origin, options.token);
      results.push({ path: target.path, action: target.exists ? "updated" : "created", ...(backup ? { backup } : {}) });
    } catch (error) {
      results.push({ path: target.path, action: "failed", error: error instanceof Error ? error.message : "Could not write the config." });
    }
  }
  return results;
}
