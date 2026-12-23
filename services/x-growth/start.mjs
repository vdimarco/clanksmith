import { engageDue } from "./engage.mjs";
import { alertFatal, runGrowth } from "./run.mjs";
import { STATE_FILES, dataDir, emptyEngage, readJson, statePath } from "./state.mjs";

const shutdown = new AbortController();
for (const name of ["SIGTERM", "SIGINT"]) process.once(name, () => shutdown.abort());

const {
  X_GROWTH_MODE: mode = "verify",
  X_REVIEW_TOKEN: reviewToken,
  X_BEARER_TOKEN: bearer,
  GH_TOKEN: ghToken,
  CODEX_API_KEY: key,
  GUILD_OPENAI_PROJECT: project,
  X_GROWTH_MODEL: model,
  X_GROWTH_DATA_DIR,
  CHAT_WAKE_URL,
  CHAT_WAKE_AUTH,
} = process.env;
delete process.env.X_REVIEW_TOKEN;
delete process.env.X_BEARER_TOKEN;
delete process.env.CODEX_API_KEY;
delete process.env.GH_TOKEN;
delete process.env.CHAT_WAKE_AUTH;

const env = { X_GROWTH_DATA_DIR, CHAT_WAKE_URL, CHAT_WAKE_AUTH, X_GROWTH_MODEL: model };
const dir = dataDir(env);
const now = Date.now();

try {
  const engageState = await readJson(statePath(dir, STATE_FILES.engage), emptyEngage()).catch(() => emptyEngage());
  const gate = engageDue(engageState, now);
  const summary = await runGrowth({
    mode, reviewToken, bearer, ghToken, key, project, model, dir, env,
    signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(22 * 60000)]),
    now,
    engage: gate.due,
  });
  summary.engage_reason = gate.due ? summary.engage_reason : gate.reason;
  console.log(JSON.stringify(summary));
} catch (error) {
  const code = ["configuration", "import", "review", "project"].includes(error?.code || error?.message)
    ? (error.code || error.message) : "interrupted";
  console.error(JSON.stringify({ event: "x.growth", ok: false, error: code }));
  await alertFatal({ CHAT_WAKE_URL, CHAT_WAKE_AUTH }, error);
  process.exitCode = 1;
}
