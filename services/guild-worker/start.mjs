import { setTimeout as sleep } from "node:timers/promises";
import { runWorker, WorkerError } from "../../scripts/guild-transport.mjs";
import { prepare } from "./hosted.mjs";

const shutdown = new AbortController();
const { signal } = shutdown;
for (const event of ["SIGTERM", "SIGINT"]) process.once(event, () => shutdown.abort());
const { GUILD_AGENT_TOKEN: token, CODEX_API_KEY: key, GUILD_WORKER_ID: workerId,
  GUILD_PROVIDER: provider, GUILD_OPENAI_PROJECT: project, GUILD_MODE: mode = "verify", GUILD_AUTO_REVISE } = process.env;
delete process.env.CODEX_API_KEY;
delete process.env.GUILD_AGENT_TOKEN;

try {
  if (process.env.RAILWAY_VOLUME_MOUNT_PATH !== "/data") throw new WorkerError("Mount the worker volume at /data");
  const tick = await prepare({ token, workerId, key, provider, project, stateDir: "/data/guild", mode, revisions: GUILD_AUTO_REVISE === "1", signal });
  if (tick) {
    console.log("Hosted worker active.");
    await runWorker(tick, { signal });
  } else {
    console.log("Verification complete. Job polling is paused.");
    while (!signal.aborted) await sleep(3600000, undefined, { signal }).catch(() => {});
  }
} catch (error) {
  if (!signal.aborted) {
    console.error(error instanceof WorkerError ? error.message : "Worker storage or connectivity check failed.");
    console.error("Job polling is paused.");
    if (mode === "active" || !(error instanceof WorkerError)) process.exitCode = 1;
    else while (!signal.aborted) await sleep(3600000, undefined, { signal }).catch(() => {});
  }
}
