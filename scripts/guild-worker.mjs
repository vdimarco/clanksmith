// Start with GUILD_AGENT_TOKEN set, then run node scripts/guild-worker.mjs codex (or claude).
// Keep the process running while the machine is available. Ctrl-C stops polling.
import { satTrial } from "../lib/sat-trial.mjs";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const pairing = process.argv[2] === "connect";
const agent = process.argv[pairing ? 3 : 2];
if (!["codex", "claude"].includes(agent)) {
  console.error("Usage: node scripts/guild-worker.mjs connect codex (or claude)");
  process.exit(1);
}

async function localWorkerToken() {
  const directory = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "clanksmith-guild-worker");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "worker.token");
  const temporary = join(directory, randomUUID() + ".tmp");
  await writeFile(temporary, "gwr_" + randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  try {
    await link(temporary, path);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  } finally {
    await rm(temporary);
  }
  const token = (await readFile(path, "utf8")).trim();
  if (!/^gwr_[0-9a-f]{64}$/.test(token)) throw new Error("Invalid local worker credential.");
  return token;
}

const token = pairing ? await localWorkerToken() : process.env.GUILD_AGENT_TOKEN || (process.env.CREDENTIALS_DIRECTORY
  ? (await readFile(join(process.env.CREDENTIALS_DIRECTORY, "guild-token"), "utf8")).trim() : "");
if (!/^(gld_|gwr_)/.test(token)) {
  console.error("Run with connect to pair this machine, or supply GUILD_AGENT_TOKEN.");
  process.exit(1);
}
let awaitingPair = pairing;
if (pairing) {
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  console.log("Open this link to approve this worker and set your daily cap:");
  console.log("https://clanksmith.com/guild?pair=" + connection + "#capacity");
  console.log("Check that the pairing ID shown on the page ends in " + connection.slice(-8) + ".");
  console.log("Leave this process running. It will start work after approval.");
}
const endpoint = "https://clanksmith.com/guild/work/";

const stateDir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "clanksmith", createHash("sha256").update(token).digest("hex").slice(0, 16));
await mkdir(stateDir, { recursive: true, mode: 0o700 });

const idPath = join(stateDir, "worker-id");
try { await writeFile(idPath, randomUUID(), { flag: "wx", mode: 0o600 }); }
catch (error) { if (error.code !== "EEXIST") throw error; }
const workerId = (await readFile(idPath, "utf8")).trim();

async function api(action, body) {
  const response = await fetch(endpoint + action, { method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token }, body: JSON.stringify(body) });
  if (response.status === 401 && awaitingPair) return { state: "awaiting_pair" };
  if (response.status === 401) { console.error("Guild token expired or revoked."); process.exit(1); }
  if (!response.ok) throw new Error("Guild returned " + response.status);
  if (awaitingPair) console.log("Worker connected.");
  awaitingPair = false;
  return response.json();
}

async function draft(brief) {
  const cwd = await mkdtemp(join(tmpdir(), "guild-draft-"));
  const env = Object.fromEntries(["HOME", "PATH", "LANG", "LC_ALL", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "CODEX_HOME"].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const prompt = brief + "\nReturn the requested deliverable for private review in under 5000 characters. Work from the brief alone. Identify assumptions and distinguish proposed checks from tests actually run.";
  const args = agent === "codex"
    ? ["exec", "--ignore-user-config", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "unified_exec", "--disable", "apps", "--disable", "plugins", "--disable", "hooks", "-c", 'web_search="disabled"', "-"]
    : ["-p", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--setting-sources", "", "--settings", '{"disableAllHooks":true}'];
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(agent, args, { cwd, env, timeout: 8 * 60000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) return reject(new Error(agent + " failed to finish the draft"));
        const result = stdout.trim();
        if (result.length < 20 || result.length > 6000) return reject(new Error("Draft outside submission length"));
        resolve(result);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(prompt);
    });
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

async function tick() {
  const next = await api("next", { worker_id: workerId });
  if (next.state === "awaiting_pair") return 15000;
  if (next.state !== "assigned") return next.state === "daily_limit" ? 900000 : 120000;
  if (!/^[a-f0-9-]{36}$/.test(next.claimId)) throw new Error("Invalid assignment ID");
  const path = join(stateDir, next.claimId);
  let result;
  try { result = await readFile(path + ".txt", "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Exclusive creation prevents relaunching a paid model call after an ambiguous exit.
    try { await writeFile(path + ".started", "", { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code === "EEXIST") return 120000; throw error; }
    result = next.job.research && next.job.experiment
      ? JSON.stringify(satTrial(next.job.experiment), null, 2)
      : await draft(next.job.workBrief);
    await writeFile(path + ".tmp", result, { mode: 0o600 });
    await rename(path + ".tmp", path + ".txt");
  }
  await api("finish", { claim_id: next.claimId, result, author: next.job.research && next.job.experiment ? "sat-trial" : agent });
  console.log("Private draft submitted", next.job.id);
  return 1000;
}

let backoff = 15000;
while (true) {
  try { const delay = await tick(); backoff = 15000; await sleep(delay); }
  catch (error) { console.error(error.message); await sleep(backoff); backoff = Math.min(backoff * 2, 300000); }
}
