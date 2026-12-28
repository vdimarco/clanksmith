import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { parse, type TomlTable } from "smol-toml";
import { dirname, join } from "node:path";
import { DEFAULT_ORIGIN, GUILD_MCP_NAME } from "./types.ts";

export type ConfigFormat = "mcpServers" | "vscode-servers" | "codex-toml" | "grok-toml" | "antigravity" | "opencode" | "muse";

export type ConfigTarget = {
  id: string;
  label: string;
  path: string;
  format: ConfigFormat;
  installed: boolean;
  exists: boolean;
  // Doctor only adds the Guild to these agents when the member selects them.
  optIn?: boolean;
};

export type AgentConnection = Pick<ConfigTarget, "id" | "label" | "path" | "installed"> & {
  state: "correct" | "missing" | "wrong" | "unreadable";
  // A Guild entry is present, even if it is disabled or out of date.
  connected: boolean;
  reason: string;
};

export type LocalAssessment = {
  targets: ConfigTarget[];
  correct: string[];
  wrong: string[];
  missing: string[];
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

// An alternate home must never inherit the signed-in user's config roots.
// Callers that intentionally relocate config can still pass an explicit env.
export function configTargets(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = home === homedir() ? process.env : {}): ConfigTarget[] {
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
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const specs: Array<Omit<ConfigTarget, "installed" | "exists">> = [
    { id: "cursor", label: "Cursor", path: join(home, ".cursor", "mcp.json"), format: "mcpServers" },
    { id: "claude-desktop", label: "Claude Desktop", path: claudeDesktop, format: "mcpServers" },
    { id: "claude-code", label: "Claude Code", path: join(home, ".claude.json"), format: "mcpServers" },
    { id: "codex", label: "Codex", path: join(home, ".codex", "config.toml"), format: "codex-toml" },
    { id: "vscode", label: "VS Code", path: vscode, format: "vscode-servers" },
    { id: "windsurf", label: "Windsurf", path: join(home, ".codeium", "windsurf", "mcp_config.json"), format: "mcpServers" },
    { id: "grok", label: "Grok", path: join(home, ".grok", "config.toml"), format: "grok-toml", optIn: true },
    { id: "antigravity", label: "Antigravity", path: join(home, ".gemini", "config", "mcp_config.json"), format: "antigravity", optIn: true },
    { id: "opencode", label: "OpenCode", path: join(config, "opencode", "opencode.json"), format: "opencode", optIn: true },
    { id: "muse", label: "Muse Code", path: join(config, "muse", "settings.json"), format: "muse", optIn: true },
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

type Plan =
  | { state: "correct" }
  | { state: "unreadable"; reason: string }
  | { state: "missing" | "wrong"; next: string };

function manual(reason: string): Plan {
  return { state: "unreadable", reason };
}

function isTable(value: unknown): value is TomlTable {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}

function authorizationKeys(headers: object) {
  return Object.keys(headers).filter((key) => key.toLowerCase() === "authorization");
}

function matchesAuth(value: unknown, token: string) {
  return typeof value === "string" && (token ? value === bearer(token) : /^Bearer gld_\S+$/.test(value));
}

// These keys are fixed identifiers or a case variant of Authorization.
function tomlName(key: string) {
  return `(?:${key}|"${key}"|'${key}')`;
}

// Only propose edits for unambiguous single-line string assignments in a
// named table. The parsed result must match the exact intended change below.
function setTomlString(source: string, path: string[], key: string, value: string, replacing: boolean) {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split("\n");
  const header = new RegExp("^\\s*\\[\\s*" + path.map(tomlName).join("\\s*\\.\\s*") + "\\s*\\]\\s*(?:#.*)?\\r?$");
  const start = lines.findIndex((line) => header.test(line));
  const quoted = JSON.stringify(value);
  if (start < 0) {
    if (replacing) return null;
    const prefix = source ? source + (source.endsWith("\n") ? eol : eol + eol) : "";
    return prefix + "[" + path.join(".") + "]" + eol + key + " = " + quoted + eol;
  }
  if (!replacing) {
    lines.splice(start + 1, 0, key + " = " + quoted + (eol === "\r\n" ? "\r" : ""));
    return lines.join("\n");
  }
  const assignment = new RegExp("^(\\s*" + tomlName(key) + "\\s*=\\s*)(?:\"(?:[^\"\\\\]|\\\\.)*\"|'[^']*')(\\s*(?:#.*)?\\r?)$");
  for (let i = start + 1; i < lines.length && !/^\s*\[/.test(lines[i]); i++) {
    const match = assignment.exec(lines[i]);
    if (match) {
      lines[i] = match[1] + quoted + match[2];
      return lines.join("\n");
    }
  }
  return null;
}

function tomlPlan(source: string, target: ConfigTarget, origin: string, token: string): Plan {
  const { label } = target;
  const headerTable = target.format === "grok-toml" ? "headers" : "http_headers";
  const parseOptions = { integersAsBigInt: true } as const;
  const config = parse(source, parseOptions);
  const servers = config.mcp_servers ?? Object.create(null) as TomlTable;
  const unsafe = () => manual(label + " has a custom Guild configuration. Update that entry manually to preserve its settings.");
  if (!isTable(servers)) return unsafe();
  const server = servers[GUILD_MCP_NAME] ?? Object.create(null) as TomlTable;
  if (!isTable(server)) return unsafe();
  if (server.enabled === false) return manual("The Guild connector is disabled in " + label + ". Enable it in " + label + " if you want to use it.");
  const headers = server[headerTable] ?? Object.create(null) as TomlTable;
  const envHeaders = server.env_http_headers ?? Object.create(null) as TomlTable;
  if (!isTable(headers) || !isTable(envHeaders) || authorizationKeys(envHeaders).length ||
      "command" in server || "args" in server || "bearer_token_env_var" in server ||
      ("enabled" in server && server.enabled !== true)) return unsafe();
  const keys = authorizationKeys(headers);
  if (keys.length > 1) return unsafe();
  const authKey = keys[0] ?? "Authorization";
  const url = mcpUrl(origin);
  const path = ["mcp_servers", GUILD_MCP_NAME];
  const state = GUILD_MCP_NAME in servers ? "wrong" : "missing";
  const urlOk = server.url === url;
  const authOk = matchesAuth(headers[authKey], token);
  if (urlOk && authOk) return { state: "correct" };

  let next: string | null = source;
  if (!urlOk) next = setTomlString(next, path, "url", url, "url" in server);
  if (next !== null && !authOk) next = setTomlString(next, [...path, headerTable], authKey, bearer(token), keys.length > 0);
  if (next === null) return unsafe();

  // Never serialize the whole document. Preserve comments, user-selected
  // options and unrelated sections, including multiline strings with fake headers.
  config.mcp_servers = servers;
  servers[GUILD_MCP_NAME] = server;
  server.url = url;
  server[headerTable] = headers;
  if (!authOk) headers[authKey] = bearer(token);
  try {
    if (!isDeepStrictEqual(parse(next, parseOptions), config)) return unsafe();
  } catch {
    return unsafe();
  }
  return { state, next };
}

function jsonPlan(source: string, target: ConfigTarget, origin: string, token: string): Plan {
  const { format } = target;
  // Antigravity creates an empty file before the first server is added.
  const root = target.exists && source.trim() ? JSON.parse(source) : format === "muse" ? { schema_version: 1 } : {};
  if (!isTable(root)) return manual(target.label + " has an unsupported config format.");
  let parent: TomlTable = root;
  if (format === "opencode") {
    const mcp = root.mcp ?? {};
    // OpenCode 1 rejects the nested list that OpenCode 2 uses. Only version 2 writes these files.
    const current = isTable(mcp) && ("servers" in mcp || (!Object.keys(mcp).length &&
      ["service.json", "cli.json"].some((name) => existsSync(join(dirname(target.path), name)))));
    if (!isTable(mcp) || !current) return manual("Update OpenCode to version 2 and open it once, or add the Guild connector in OpenCode.");
    root.mcp = mcp;
    parent = mcp;
  }
  const key = format === "vscode-servers" || format === "opencode" ? "servers" : "mcpServers";
  const urlKey = format === "antigravity" ? "serverUrl" : "url";
  const type = format === "antigravity" ? "" : format === "opencode" ? "remote" : format === "muse" ? "streamable-http" : "http";
  if (key in parent && !isTable(parent[key])) return manual(target.label + " has an unsupported config format.");
  const servers = parent[key] ?? {};
  if (!isTable(servers)) return manual(target.label + " has an unsupported server list.");
  const entry = servers[GUILD_MCP_NAME] ?? {};
  if (!isTable(entry) || "command" in entry || entry.disabled === true || entry.enabled === false) {
    return manual(target.label + " has a custom or disabled Guild entry. Review it in the agent.");
  }
  const headers = entry.headers ?? {};
  if (!isTable(headers) || authorizationKeys(headers).length > 1) {
    return manual(target.label + " has custom Guild headers. Review them in the agent.");
  }
  const authKey = authorizationKeys(headers)[0] ?? "Authorization";
  if (entry[urlKey] === mcpUrl(origin) && matchesAuth(headers[authKey], token)) return { state: "correct" };
  const state = GUILD_MCP_NAME in servers ? "wrong" : "missing";
  servers[GUILD_MCP_NAME] = { ...entry, ...(type ? { type } : {}), [urlKey]: mcpUrl(origin), headers: { ...headers, [authKey]: bearer(token) } };
  parent[key] = servers;
  return { state, next: JSON.stringify(root, null, 2) + "\n" };
}

function inspect(target: ConfigTarget, origin: string, token: string): { source: string; plan: Plan } {
  try {
    const source = target.exists ? readFileSync(target.path, "utf8") : "";
    const plan = target.format.endsWith("-toml") ? tomlPlan(source, target, origin, token) : jsonPlan(source, target, origin, token);
    return { source, plan };
  } catch {
    // Parse errors can contain excerpts from a config. Keep those local.
    return { source: "", plan: manual(target.label + " has a config Guild Doctor could not read. Check its syntax and permissions.") };
  }
}

function serverList(root: TomlTable, format: ConfigFormat) {
  const parent = format === "opencode" ? root.mcp : root;
  if (!isTable(parent)) return null;
  const key = format.endsWith("-toml") ? "mcp_servers" : format === "vscode-servers" || format === "opencode" ? "servers" : "mcpServers";
  const servers = parent[key];
  return isTable(servers) && GUILD_MCP_NAME in servers ? servers : null;
}

// Cut the Guild table and its subtables. Comments above the next table stay.
function cutTomlTable(source: string, path: string[]) {
  const header = new RegExp("^\\s*\\[\\s*" + path.map(tomlName).join("\\s*\\.\\s*") + "\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?\\r?$");
  const kept: string[] = [];
  let held: string[] = [];
  let cutting = false;
  for (const line of source.split("\n")) {
    if (/^\s*\[/.test(line)) {
      const next = header.test(line);
      if (cutting && !next) kept.push(...held);
      held = [];
      cutting = next;
    }
    if (!cutting) kept.push(line);
    else if (/^\s*(?:#.*)?\r?$/.test(line)) held.push(line);
    else held = [];
  }
  return [...kept, ...held].join("\n").replace(/(\r?\n)(?:[ \t]*\r?\n)+$/, "$1");
}

// Returns null when there is no Guild entry, and no text when Doctor cannot
// remove the entry without changing something else.
function removal(target: ConfigTarget): { source: string; next?: string } | null {
  if (!target.exists) return null;
  const source = readFileSync(target.path, "utf8");
  const parseOptions = { integersAsBigInt: true } as const;
  const toml = target.format.endsWith("-toml");
  const root = toml ? parse(source, parseOptions) : source.trim() ? JSON.parse(source) : {};
  const servers = isTable(root) ? serverList(root, target.format) : null;
  if (!servers) return null;
  delete servers[GUILD_MCP_NAME];
  if (!toml) return { source, next: JSON.stringify(root, null, 2) + "\n" };
  const next = cutTomlTable(source, ["mcp_servers", GUILD_MCP_NAME]);
  try {
    const result = parse(next, parseOptions);
    // The parent table disappears with its last server unless it has its own header.
    if (!Object.keys(servers).length && !("mcp_servers" in result)) delete root.mcp_servers;
    if (isDeepStrictEqual(result, root)) return { source, next };
  } catch { /* Leave this file for the member. */ }
  return { source };
}

type LocalOptions = {
  home: string;
  origin?: string;
  token?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  target?: string;
  // Agents the member selected. Nothing else is read or changed.
  selected?: string[];
};

function installedTargets(options: LocalOptions) {
  const { selected, target } = options;
  return configTargets(options.home, options.platform, options.env).filter((item) => {
    if (selected) return selected.includes(item.id);
    if (!item.installed || (target !== undefined && item.id !== target)) return false;
    if (!item.optIn || target !== undefined) return true;
    // Check an opt-in agent only after it has been connected.
    const { plan } = inspect(item, (options.origin || DEFAULT_ORIGIN).replace(/\/$/, ""), options.token || "");
    return plan.state === "correct" || plan.state === "wrong";
  });
}

export function agentConnections(options: LocalOptions): AgentConnection[] {
  const origin = (options.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  return configTargets(options.home, options.platform, options.env).map((target) => {
    const { plan } = inspect(target, origin, options.token || "");
    const { id, label, path, installed } = target;
    let connected = false;
    try { connected = removal(target) !== null; } catch { /* Reported as unreadable. */ }
    return { id, label, path, installed, connected, state: plan.state, reason: plan.state === "unreadable" ? plan.reason : "" };
  });
}

export function assessLocal(options: LocalOptions): LocalAssessment {
  const origin = (options.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  const token = options.token || "";
  const targets = installedTargets(options);
  const correct: string[] = [];
  const wrong: string[] = [];
  const missing: string[] = [];
  const unreadable: string[] = [];
  const reasons: string[] = [];
  const result = { targets, correct, wrong, missing, unreadable };
  for (const target of targets) {
    const { plan } = inspect(target, origin, token);
    result[plan.state].push(target.label);
    if (plan.state === "unreadable") reasons.push(plan.reason);
  }
  if (!targets.length) {
    return {
      ...result,
      status: "warn",
      detail: options.target ? "The selected agent was not found on this computer."
        : "No Claude Desktop, Claude Code, Cursor, Codex, VS Code, or Windsurf config was found on this computer.",
      fix: "Install one of those agents, or skip this check if your agent is remote, such as Grok Bot.",
      fixable: false,
    };
  }
  if (correct.length && !wrong.length && !unreadable.length) {
    return {
      ...result, status: "ok", detail: "The Guild MCP entry is present and correct in " + correct.join(", ") + ".",
      fix: NONE, fixable: false,
    };
  }
  const names = [...wrong, ...missing];
  const detail = names.length ? "The Guild MCP entry is missing or incorrect in " + names.join(", ") + "." : "";
  const fixable = Boolean(names.length && token);
  return {
    ...result, status: "fail", fixable,
    detail: [detail, ...reasons].filter(Boolean).join(" "),
    fix: !names.length ? "Guild Doctor left the configuration unchanged. Review it and check again."
      : !token ? "Sign in with your Guild link before updating the connector."
      : "Write the Guild MCP entry for " + mcpUrl(origin) + " in " + names.join(", ") + ". Guild Doctor backs up existing files first.",
  };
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

// Only commit a validated, complete replacement. Preserve an exact backup and
// leave files edited concurrently by the agent untouched.
function writeConfig(target: ConfigTarget, source: string, next: string, now: Date) {
  mkdirSync(dirname(target.path), { recursive: true });
  if (!target.exists) {
    writeFileSync(target.path, next, { flag: "wx", mode: 0o600 });
    return "";
  }
  if (!lstatSync(target.path).isFile()) throw new Error("Update this linked configuration manually.");
  const temp = target.path + ".tmp-" + randomUUID();
  const backup = backupPath(target.path, now);
  try {
    writeFileSync(temp, next, { flag: "wx", mode: 0o600 });
    if (!readFileSync(target.path).equals(Buffer.from(source))) throw new Error("The configuration changed. Check the agent list and try again.");
    writeFileSync(backup, source, { flag: "wx", mode: 0o600 });
    renameSync(temp, target.path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
  return backup;
}

export function applyLocalFixes(options: LocalOptions & { token: string; now?: Date }): FixResult[] {
  const origin = (options.origin || DEFAULT_ORIGIN).replace(/\/$/, "");
  const now = options.now || new Date();
  return installedTargets(options).map((target): FixResult => {
    const { path } = target;
    if (!options.token) return { path, action: "skipped" };
    const { source, plan } = inspect(target, origin, options.token);
    if (plan.state === "correct") return { path, action: "skipped" };
    if (plan.state === "unreadable") return { path, action: "skipped", error: plan.reason };
    try {
      const backup = writeConfig(target, source, plan.next, now);
      return { path, action: target.exists ? "updated" : "created", ...(backup ? { backup } : {}) };
    } catch (error) {
      return { path, action: "failed", error: error instanceof Error ? error.message : "Could not write the config." };
    }
  });
}

// Remove only the Guild entry from one agent. This needs no sign-in or
// connection, so a member can always take access away.
export function removeLocalEntry(options: Pick<LocalOptions, "home" | "platform" | "env"> & { id: string; now?: Date }): FixResult {
  const target = configTargets(options.home, options.platform, options.env).find((item) => item.id === options.id);
  if (!target) return { path: "", action: "failed", error: "Check the agent list and try again." };
  const { path, label } = target;
  let plan: ReturnType<typeof removal>;
  try {
    plan = removal(target);
  } catch {
    return { path, action: "failed", error: label + " has a config Guild Doctor could not read. Check its syntax and permissions." };
  }
  if (!plan) return { path, action: "skipped" };
  if (plan.next === undefined) {
    return { path, action: "failed", error: "Doctor could not remove this entry safely. Delete the " + GUILD_MCP_NAME + " entry in " + path + "." };
  }
  try {
    return { path, action: "updated", backup: writeConfig(target, plan.source, plan.next, options.now || new Date()) };
  } catch (error) {
    return { path, action: "failed", error: error instanceof Error ? error.message : "Could not write the config." };
  }
}
