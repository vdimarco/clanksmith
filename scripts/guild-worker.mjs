// Start with GUILD_AGENT_TOKEN set, then run node scripts/guild-worker.mjs codex (or claude).
// Keep the process running while the machine is available. Ctrl-C stops polling.
import { draft as generateDraft } from "./guild-draft.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { runWorker, standaloneTick } from "./guild-transport.mjs";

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
if (pairing) {
  const connection = "gwc_" + createHash("sha256").update(token).digest("hex");
  console.log("Open this link to approve this worker and choose your work volume:");
  console.log("https://clanksmith.com/guild?pair=" + connection + "#capacity");
  console.log("The approval page will display this ID for comparison: " + connection.slice(-8) + ".");
  console.log("Leave this process running. It will start work after approval.");
}

const stateDir = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "clanksmith", createHash("sha256").update(token).digest("hex").slice(0, 16));
await mkdir(stateDir, { recursive: true, mode: 0o700 });

const idPath = join(stateDir, "worker-id");
try { await writeFile(idPath, randomUUID(), { flag: "wx", mode: 0o600 }); }
catch (error) { if (error.code !== "EEXIST") throw error; }
const workerId = (await readFile(idPath, "utf8")).trim();

const shutdown = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => shutdown.abort());
const options = {
  token, pairing, workerId, stateDir, agent, signal: shutdown.signal,
  draft: (brief, signal) => generateDraft(agent, brief, { signal }),
  revisions: agent === "codex" && process.env.GUILD_AUTO_REVISE === "1",
};

if (process.env.GUILD_DOCTOR_IDLE_RESTART === "1") {
  const { runDoctorWorker } = await import("./guild-doctor-idle.mjs");
  await runDoctorWorker(options, shutdown);
} else {
  await runWorker(standaloneTick(options), { signal: shutdown.signal });
}
