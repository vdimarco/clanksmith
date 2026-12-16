// Only runs the fixed readiness prompt. Never forward provider output or
// diagnostics to the deployment log, even when a credential is invalid.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WorkerError } from "../../scripts/guild-transport.mjs";

const run = promisify(execFile);
export const model = "gpt-6.2-sol";
export const prefix = ["--model", model];
export const check = "The Guild worker is ready.";

export function diagnosis(error) {
  const text = String(error.stderr || "");
  if (error.code === "ENOENT") return "CLI missing";
  if (error.killed || error.signal) return "CLI interrupted or timed out";
  if (/insufficient.quota|exceeded your current quota|billing.hard.limit|out of credits|usage_limit_reached/i.test(text)) return "project quota or credit limit";
  if (/invalid.api.key|incorrect api key|unauthorized|\b401\b|authentication failed|missing bearer/i.test(text)) return "key rejected";
  if (/must be verified|verify (?:your|the) organization|organization.verification|verification.required/i.test(text)) return "organization verification required";
  if (/not supported (?:when|with|for)|does not support|unsupported (?:parameter|value)|unsupported_(parameter|value)/i.test(text)) {
    const item = ["reasoning.effort", "reasoning.summary", "temperature", "tools", "input", "model"].find(key => text.includes(key));
    return "unsupported provider setting" + (item ? " " + item : "");
  }
  if (/model.not.found|does not have access to model|unsupported.model|model .*not (available|supported)|does not exist or you do not have access/i.test(text)) return "model unavailable for project";
  if (/unsupported.country|unsupported.region/i.test(text)) return "unsupported service region";
  if (/\b403\b|insufficient.permissions|missing scopes|invalid scope|organization must be verified/i.test(text)) return "project permissions or verification";
  if (/rate.limit|\b429\b/i.test(text)) return "provider rate limit";
  if (/invalid.request|bad request|\b400\b/i.test(text)) return "provider rejected request";
  if (/\b50[0234]\b|server.error/i.test(text)) return "provider temporarily unavailable";
  if (/network|dns|certificate|error sending request|connection|timed out/i.test(text)) return "provider connectivity";
  if (/permission denied|read.only file system/i.test(text)) return "CLI filesystem permissions";
  return "CLI failure";
}

export async function probe(key, signal) {
  try {
    const running = run("codex", [
      ...prefix, "exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
      "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins",
      "--disable", "hooks", "-c", 'web_search="disabled"', "-",
    ], {
      cwd: "/tmp", env: { HOME: process.env.HOME, PATH: process.env.PATH, CODEX_API_KEY: key },
      signal, timeout: 90000, maxBuffer: 1024 * 1024,
    });
    running.child.stdin.on("error", () => {});
    running.child.stdin.end("Return exactly this single line, without quotes: " + check);
    const { stdout } = await running;
    return stdout.trim();
  } catch (error) {
    const reason = diagnosis(error);
    throw new WorkerError("Codex check failed (" + reason + ")" + diagnosticTags(error));
  }
}

// Fixed vocabulary only. In particular, never record URLs, request IDs,
// credentials, response bodies, or arbitrary fields from the CLI.
export function diagnosticTags(error) {
  const info = String(error.stderr || "").split(/(?:^|\n)(?:ERROR:|error:|Error:)/).at(-1).toLowerCase();
  const fields = ["billing", "balance", "credit", "quota", "limit", "payment", "plan", "disabled",
    "organization", "project", "tier", "verified", "access", "permission", "model", "reasoning",
    "summary", "effort", "tool", "input", "parameter", "instructions", "temperature", "stream",
    "header", "token", "api key", "auth", "region", "country", "supported", "missing", "required",
    "context", "empty", "localhost", "websocket", "firewall", "proxy", "denied", "cloudflare",
    "responses", "account", "codex", "scope", "safety", "policy", "store", "data retention",
    "invalid", "content", "request", "400", "401", "403", "404", "429"];
  const tags = fields.filter(field => info.includes(field));
  return tags.length ? " [" + tags.join(",") + "]" : "";
}
