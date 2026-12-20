// The standalone worker and Guild Doctor use the same restricted draft command.
// Only the private brief goes to the CLI, over stdin in an empty directory.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Codex echoes the brief to stderr, so only the final line can report its own error.
function providerLimited(text) {
  const last = String(text || "").trim().split("\n").pop();
  return /^(?:ERROR: )?(?:you(?:'|’)ve hit your (?:usage )?limit|you(?:'|’)re out of (?:usage )?credits|insufficient quota)\b/i.test(last);
}

export async function draft(agent, brief, { executable = agent, prefix = [], env: extraEnv, signal } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "guild-draft-"));
  const env = Object.fromEntries(["HOME", "PATH", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "CODEX_HOME"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const prompt = brief + "\nReturn the requested deliverable for private review in under 5000 characters. Work from the brief alone. Identify assumptions and distinguish proposed checks from tests actually run.";
  const args = agent === "codex"
    ? ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins", "--disable", "hooks", "-c", 'web_search="disabled"', "-"]
    : ["-p", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "", "--settings", '{"disableAllHooks":true}'];
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(executable, [...prefix, ...args], { cwd, env: { ...env, ...extraEnv }, signal, windowsHide: true, timeout: 8 * 60000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
        if (error) {
          const failure = new Error(agent + " failed to finish the draft");
          failure.ambiguous = Boolean(signal?.aborted || error.killed || error.signal || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER");
          failure.limited = !failure.ambiguous && (providerLimited(stderr) || providerLimited(stdout));
          return reject(failure);
        }
        const result = stdout.trim();
        const detail = result.length > 6000 ? "over_length"
          : result.length < 20 && /\b(?:refus\w*|cannot assist|can't assist|cannot help|can't help)\b/i.test(result) ? "refusal"
          : result.length < 20 ? "empty" : "";
        if (detail) {
          const error = new Error(detail === "empty" ? "Draft empty output" : detail === "refusal" ? "Draft refusal" : "Draft over length");
          error.detail = detail;
          return reject(error);
        }
        resolve(result);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
}
