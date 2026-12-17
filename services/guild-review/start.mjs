import { runReview } from "./run.mjs";

const shutdown = new AbortController();
for (const name of ["SIGTERM", "SIGINT"]) process.once(name, () => shutdown.abort());
const { GUILD_REVIEW_MODE: mode, GUILD_REVIEW_TOKEN: token, CODEX_API_KEY: key,
  GUILD_OPENAI_PROJECT: project, GUILD_CODEX_MODEL: model } = process.env;
delete process.env.GUILD_REVIEW_TOKEN;
delete process.env.CODEX_API_KEY;

try {
  const counts = await runReview({ token, mode, key, project, model,
    signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(22 * 60000)]) });
  console.log("Guild hourly review " + JSON.stringify(counts));
  if (counts.blocked) process.exitCode = 1;
} catch (error) {
  const code = ["configuration", "guild", "counts", "project", "receipt"].includes(error?.message) ? error.message : "interrupted";
  console.error("Guild hourly review stopped at " + code + ". Check Guild owner holds.");
  process.exitCode = 1;
}
