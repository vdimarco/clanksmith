// Only runs the fixed readiness prompt. Never forward provider output or
// diagnostics to the deployment log, even when a credential is invalid.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WorkerError } from "../../scripts/guild-transport.mjs";

const run = promisify(execFile);
export const model = process.env.GUILD_CODEX_MODEL || "gpt-6.2-sol";
export const prefix = ["--model", model];
export const check = "The Guild worker is ready.";

// Codex renders API errors as text, sometimes including a JSON error object.
// Keep an allowlist so no arbitrary stderr, key, prompt or response is logged.
// A general help link can mention both billing and credit on unrelated failures.
export const reasons = new Map([
  ["server_is_overloaded", "model temporarily overloaded"],
  ["service_unavailable_error", "service temporarily unavailable"],
  ["server_error", "provider server error"],
  ["unsupported_parameter", "unsupported provider parameter"],
  ["unsupported_value", "unsupported provider value"],
  ["credit_balance_exhausted", "API credit balance exhausted"],
  ["organization_spend_limit_exceeded", "organization spend limit"],
  ["project_spend_limit_exceeded", "project spend limit"],
  ["api_key_spend_limit_exceeded", "API key spend limit"],
  ["organization_usage_limit_exceeded", "organization usage limit"],
  ["billing_hard_limit_reached", "billing hard limit"],
  ["billing_not_active", "billing not active"],
  ["invalid_api_key", "key rejected"],
  ["model_not_found", "model unavailable for project"],
  ["rate_limit_exceeded", "provider rate limit"],
  ["insufficient_permissions", "project permissions or verification"],
  ["insufficient_quota", "quota exceeded, scope unknown"],
]);

// Only attribute an exclusion to API-key use when the provider explicitly
// connects that restriction to Codex and the credit type in the same sentence.
function excludesCodexCredits(text) {
  return text.split(/[.!?\n]/).some(line => {
    if (!/\bcodex\b/i.test(line) || !/\bapi[ _-]keys?\b/i.test(line)) return false;
    return /\b(?:subscription(?: credits?)?|(?:promotional|free) (?:api )?credits?) (?:cannot be used|can't be used|(?:do|does) not (?:cover|apply to)|(?:are|is) (?:ineligible|not (?:eligible|supported|accepted|valid|applicable)))\b/i.test(line)
      || /\b(?:does not (?:support|accept)|cannot use|not covered by|not eligible for) (?:your )?(?:chatgpt )?(?:subscription(?: credits?)?|(?:promotional|free) (?:api )?credits?)\b/i.test(line);
  });
}

export function diagnosis(error) {
  const stderr = String(error.stderr || "");
  if (error.code === "ENOENT") return "CLI missing";
  if (error.killed || error.signal) return "CLI interrupted or timed out";
  for (const match of stderr.matchAll(/["']code["']\s*:\s*["']([a-z_]+)["']/gi)) {
    const reason = reasons.get(match[1].toLowerCase());
    if (reason) return reason;
  }
  // Codes embedded in URLs and generic support suggestions are not diagnoses.
  const text = stderr.replace(/(?:https?:\/\/|(?:^|[\s(])\/)[^\s"']+/gi, " ")
    .replace(/\b(?:see|visit|refer to) (?:the )?(?:billing|help|support|docs)\b[^"'\n]*/gi, " ");
  if (/invalid.api.key|incorrect api key|unauthorized|\b401\b|authentication failed|missing bearer/i.test(text)) return "key rejected";
  if (/must be verified|verify (?:your|the) organization|organization.verification|verification.required/i.test(text)) return "organization verification required";
  if (/\b(?:organization|project).{0,36}(?:mismatch|does not match|disabled|deactivated|suspended)/i.test(text))
    return "check organization and project";
  for (const [code, reason] of reasons)
    if (new RegExp("\\b" + code + "\\b", "i").test(text)) return reason;

  if (excludesCodexCredits(text)) return "credits ineligible for Codex API key usage";
  if (/service.tier/i.test(text)) return "check project service tier";
  if (/model.not.found|does not have access to model|unsupported.model|model .*not (available|supported)|does not exist or you do not have access/i.test(text)) return "model unavailable for project";
  if (/unsupported.country|unsupported.region/i.test(text)) return "unsupported service region";
  if (/insufficient.permissions|missing scopes|invalid scope/i.test(text)) return "project permissions or verification";
  if (/rate.limit/i.test(text)) return "provider rate limit";
  if (/exceeded your current quota|usage_limit_reached/i.test(text)) return "quota exceeded, scope unknown";
  if (/not supported (?:when|with|for)|does not support|unsupported (?:parameter|value)|unsupported_(parameter|value)/i.test(text)) {
    const item = ["reasoning.effort", "reasoning.summary", "temperature", "tools", "input", "model"].find(key => text.includes(key));
    return "unsupported provider setting" + (item ? " " + item : "");
  }
  if (/\b(?:credit|balance).{0,24}(?:too low|exhausted|insufficient)|insufficient (?:prepaid )?credits?|(?:minimum|at least).{0,24}(?:credit|balance)/i.test(text))
    return "check available credits and minimum balance";
  if (/\b(?:requires? (?:purchased|paid) (?:api )?credits?|(?:purchased|paid) (?:api )?credits? (?:are )?required)\b/i.test(text))
    return "check credit eligibility";
  if (/payment.method.{0,24}(?:required|missing|declined|invalid)|(?:requires?|missing|invalid).{0,24}payment.method/i.test(text)) return "check payment method requirements";
  if (/negative (?:credit )?balance/i.test(text)) return "negative balance reported";
  if (/billing.{0,40}(?:inactive|not (?:enabled|active)|disabled)/i.test(text)) return "billing not active";
  if (/zero.retention|zero.data.retention/i.test(text)) return "check data retention requirements";
  if (/\b403\b/i.test(text)) return "project permissions or verification";
  if (/\b429\b/i.test(text)) return "provider rate limit";
  if (/invalid.request|bad request|\b400\b/i.test(text)) return "provider rejected request, cause unconfirmed";
  if (/\b50[0234]\b|server.error/i.test(text)) return "provider temporarily unavailable";
  if (/network|dns|certificate|error sending request|connection|timed out/i.test(text)) return "provider connectivity";
  if (/permission denied|read.only file system/i.test(text)) return "CLI filesystem permissions";
  return "CLI failure";
}

// Optional, read-only verification of the intended API project. A successful
// catalog request does not prove the project can run a model. Still require
// the exact CLI check before a worker may poll.
export async function checkProject(key, project, signal, request = fetch) {
  if (!/^proj_[A-Za-z0-9_-]{4,128}$/.test(project)) throw new WorkerError("Invalid GUILD_OPENAI_PROJECT");
  const timeout = AbortSignal.timeout(15000);
  let response;
  try {
    response = await request("https://api.openai.com/v1/models", {
      redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { Authorization: "Bearer " + key, "OpenAI-Project": project },
    });
  } catch { throw new WorkerError("Provider project check unavailable"); }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = reasons.get(body?.error?.code) || "check project access";
    throw new WorkerError("Provider project check HTTP " + response.status + " (" + reason + ")");
  }
  if (!Array.isArray(body?.data)) throw new WorkerError("Unexpected provider project response");
  return body.data.some(row => row?.id === model);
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
    const status = String(error.stderr || "").match(/\b(?:status(?: code)?|http|error)[:\s]+([45]\d\d)\b/i)?.[1];
    throw new WorkerError("Codex check failed for " + model + (status ? " HTTP " + status : "") + " (" + reason + ")");
  }
}
