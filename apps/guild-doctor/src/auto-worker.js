// Electron main process only. Setup runs a single private practice draft and
// never polls the ordinary Guild work queue.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { access, link, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const AGENTS = ["codex", "claude"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const active = new Set();

export function scriptsUrl(name) {
  const packaged = new URL("../scripts/" + name, import.meta.url);
  return existsSync(packaged) ? packaged : new URL("../../../scripts/" + name, import.meta.url);
}

export function searchPaths() {
  const home = homedir();
  const dirs = (process.env.PATH || "").split(delimiter);
  dirs.push(join(home, ".local", "bin"), join(home, ".npm-global", "bin"), join(home, ".volta", "bin"));
  if (process.platform === "win32") {
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, "npm"));
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
    if (process.env.ProgramFiles) dirs.push(join(process.env.ProgramFiles, "nodejs"));
  } else {
    dirs.push(join(home, ".nvm", "current", "bin"), join(home, ".local", "share", "pnpm"),
      join(home, ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin");
    if (process.platform === "darwin") dirs.push("/Applications/Codex.app/Contents/Resources");
  }
  return [...new Set(dirs.filter(isAbsolute))];
}

// Discovery only examines executable paths. Do not launch agents during checks.
export async function resolveAgent(agent, { directories = searchPaths() } = {}) {
  if (!AGENTS.includes(agent)) return null;
  const windows = process.platform === "win32";
  const names = windows ? [agent + ".exe", agent === "codex"
    ? "node_modules/@openai/codex/bin/codex.js" : "node_modules/@anthropic-ai/claude-code/cli.js"] : [agent];
  for (const dir of directories) {
    if (!isAbsolute(dir)) continue;
    for (const name of names) {
      try {
        const file = await realpath(join(dir, name));
        if (!(await stat(file)).isFile()) continue;
        await access(file, windows ? constants.R_OK : constants.X_OK);
        // Run npm entry points directly with the bundled runtime. No shell,
        // system Node install, or Windows batch wrappers are needed.
        const js = /\.[cm]?js$/i.test(file);
        const env = { PATH: [dir, process.env.PATH].filter(Boolean).join(delimiter) };
        if (windows) {
          for (const key of ["USERPROFILE", "LOCALAPPDATA", "APPDATA", "SystemRoot", "TEMP", "TMP"]) {
            if (process.env[key]) env[key] = process.env[key];
          }
        }
        if (js && process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
        return { executable: js ? process.execPath : file, prefix: js ? [file] : [], env };
      } catch { /* Continue to the next installation location. */ }
    }
  }
  return null;
}

export async function detectAgents(options) {
  const found = await Promise.all(AGENTS.map(agent => resolveAgent(agent, options)));
  return AGENTS.filter((_, index) => found[index]);
}

function workerDir(home) {
  return join(home, ".config", "clanksmith", "doctor-worker");
}

export async function readWorkerIdentity(home) {
  const directory = workerDir(home);
  let raw;
  try { raw = await readFile(join(directory, "identity.json"), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
  const { token, workerId } = JSON.parse(raw);
  if (!/^gwr_[0-9a-f]{64}$/.test(token) || !UUID.test(workerId)) throw new Error("Invalid Doctor worker identity.");
  return { token, workerId, directory };
}

export async function getWorkerIdentity(home) {
  const existing = await readWorkerIdentity(home);
  if (existing) return existing;
  const directory = workerDir(home);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const identity = { token: "gwr_" + randomBytes(32).toString("hex"), workerId: randomUUID() };
  const staging = join(directory, randomUUID() + ".tmp");
  await writeFile(staging, JSON.stringify(identity), { flag: "wx", mode: 0o600 });
  try {
    // Concurrent setup attempts must use the same credential. Never overwrite it.
    await link(staging, join(directory, "identity.json"));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally { await rm(staging, { force: true }); }
  return readWorkerIdentity(home);
}

export async function prepareWorker(home) {
  const { token } = await getWorkerIdentity(home);
  return { connection: "gwc_" + createHash("sha256").update(token).digest("hex") };
}

export function approvedOrigin(origin) {
  return origin === "https://clanksmith.com" || origin === "https://www.clanksmith.com" ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

class PracticeError extends Error {}

async function runPractice({ home, agent, origin, setupId, accountId, directories, fetchImpl = fetch }, signal, publish) {
  if (!approvedOrigin(origin) || !UUID.test(setupId) || typeof accountId !== "string" || !accountId) {
    throw new PracticeError("Check your Guild sign-in and restart setup.");
  }
  const resolved = await resolveAgent(agent, { directories });
  if (!resolved) throw new PracticeError("Install and sign in to Codex or Claude Code, then try again.");
  const worker = await readWorkerIdentity(home);
  if (!worker) throw new PracticeError("Connect this computer to Guild Doctor before running practice.");
  const { token, workerId, directory } = worker;
  const [{ draft }, { runAttempt }] = await Promise.all([
    import(scriptsUrl("guild-draft.mjs")), import(scriptsUrl("guild-attempt.mjs")),
  ]);

  async function post(action, payload) {
    const timeout = AbortSignal.timeout(action === "failed" ? 5000 : 20000);
    const response = await fetchImpl(origin + "/guild/work/" + action, {
      method: "POST", redirect: "error",
      signal: action === "failed" ? timeout : AbortSignal.any([signal, timeout]),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(payload),
    });
    if ([401, 403].includes(response.status)) {
      throw new PracticeError("This computer is no longer connected to that setup. Check your Guild account and reconnect.");
    }
    if (response.status === 409) throw new PracticeError("Practice is already in progress or approval expired. Check your Guild setup.");
    if (response.status >= 500) throw new Error("Guild unavailable");
    const body = await response.json();
    if (action === "finish" && body?.code === "quality_gate") return body;
    if (!response.ok || body?.ok !== true) throw new PracticeError("The Guild could not confirm practice. Check setup and retry.");
    return body;
  }

  // Both setup ID and delivery attempt are idempotent. A dropped response
  // must never trigger a second model call or ask the regular job queue.
  async function request(action, payload) {
    try {
      return await post(action, payload);
    } catch (error) {
      if (signal.aborted || error instanceof PracticeError) throw error;
      await sleep(250, undefined, { signal });
      return post(action, payload);
    }
  }

  signal.throwIfAborted();
  const next = await request("doctor-practice", { setupId, accountId, worker_id: workerId });
  if (next.state === "submitted") return;
  const attemptId = next.attemptId ?? next.claimId;
  if (next.state !== "assigned" || next.job?.id !== "guild-onboarding-practice" ||
      typeof next.job.workBrief !== "string" || !next.job.workBrief.trim() ||
      !UUID.test(next.claimId) || !UUID.test(attemptId) || (next.workerId && next.workerId !== workerId)) {
    throw new PracticeError("The Guild did not return your private practice draft. Check setup and try again.");
  }
  const identity = { claim_id: next.claimId, worker_id: workerId, attempt_id: attemptId, version: 0 };
  const release = reason => post("failed", { ...identity, reason }).catch(() => {});
  publish("working", "Writing one private practice draft…");
  const path = join(directory, "practice-" + attemptId);
  let attempt;
  try {
    signal.throwIfAborted();
    attempt = await runAttempt(path, async () => {
      const text = await draft(agent, next.job.workBrief, { ...resolved, signal });
      // CLI sign-in notices can be longer than the minimum practice draft.
      if (/^(?:not (?:logged|signed) in|please run \/login|authentication (?:failed|required)|invalid api key)\b/i.test(text)) {
        throw new Error("Agent sign-in required");
      }
      return text;
    });
  } catch (error) {
    await release(signal.aborted || error.ambiguous ? "interrupted" : "model_failed");
    if (error.limited) throw new PracticeError((agent === "codex" ? "Codex" : "Claude Code") + " has reached its usage limit. Try practice again after it resets.");
    throw new PracticeError("The agent could not finish practice. Update the CLI and check that it is signed in, then retry.");
  }
  if (attempt.waiting) throw new PracticeError("This draft is already running. Wait for it to finish.");
  if (attempt.failure || signal.aborted) {
    await release(attempt.failure || "interrupted");
    throw new PracticeError("The practice draft was interrupted. Check the agent and try again.");
  }

  // A network interruption during submission leaves a private cached result.
  // Retrying the same attempt delivers it without starting a second model call.
  const result = await request("finish", { ...identity, result: attempt.result, author: agent });
  if (result.code === "quality_gate") {
    await release("quality_failed");
    throw new PracticeError("The Guild could not accept the practice draft. Try practice again.");
  }
  const receipt = result.receipt;
  if (receipt?.kind !== "practice" || receipt.claimId !== next.claimId || receipt.status !== "submitted") {
    throw new PracticeError("The Guild did not confirm your practice draft. Check setup before retrying.");
  }
  await rm(path + ".txt", { force: true }).catch(() => {});
}

export function launchWorker(options) {
  const controller = new AbortController();
  const { signal } = controller;
  const publish = (phase, message) => {
    if (!signal.aborted) options.onState({ phase, message });
  };
  const done = Promise.resolve().then(async () => {
    if (signal.aborted) return;
    if (active.has(options.home)) return publish("error", "A practice draft is already running.");
    active.add(options.home);
    try {
      publish("starting", "Connecting to private practice…");
      await runPractice(options, signal, publish);
      publish("submitted", "Your private practice draft was submitted.");
    } catch (error) {
      publish("error", error instanceof PracticeError ? error.message : "Could not complete practice. Check your connection and try again.");
    } finally { active.delete(options.home); }
  });
  return { stop: () => controller.abort(), done };
}
