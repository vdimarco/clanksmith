import { createHash, createHmac } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { draft } from "../../scripts/guild-draft.mjs";
import { standaloneTick, validatedDraft, WorkerError } from "../../scripts/guild-transport.mjs";
import { probe, check, model, prefix, checkProject } from "./probe.mjs";
import { compactDraftInstructions, draftInstructions, respond } from "./responses.mjs";
const statusUrl = "https://clanksmith.com/guild/work/doctor-status";

// GET never reserves a job. Existing workers that predate Doctor practice get
// 409 after successful paired-worker authentication.
export async function checkPairing(token, request = fetch) {
  if (!/^gwr_[0-9a-f]{64}$/.test(token)) throw new WorkerError("Paired Guild credential required");
  const response = await request(statusUrl, {
    method: "GET", redirect: "error", headers: { Authorization: "Bearer " + token },
    signal: AbortSignal.timeout(20000),
  });
  const result = await response.json().catch(() => null);
  if (response.status === 200 && result?.accountId) return;
  if (response.status === 409 && result?.error === "Complete the practice draft first.") return;
  throw new WorkerError("Guild pairing check failed (HTTP " + response.status + ")");
}

export async function prepare({ token, workerId, key, stateDir, mode, revisions, signal,
  provider = "codex", project, request = fetch, verify = probe, generate = draft, log = console.log }) {
  if (!["codex", "responses"].includes(provider)) throw new WorkerError("Invalid worker provider");
  const direct = provider === "responses";
  if (direct && !project) throw new WorkerError("Responses API requires GUILD_OPENAI_PROJECT");
  const label = direct ? "Responses API" : "Codex";
  if (!["gpt-6.2-sol", "gpt-6-luna"].includes(model)) throw new WorkerError("Invalid worker model");
  if (!["verify", "active"].includes(mode)) throw new WorkerError("Invalid worker mode");
  if (!/^[a-f0-9-]{36}$/.test(workerId)) throw new WorkerError("Missing or invalid worker ID");
  await checkPairing(token, request);
  const idPath = join(stateDir, "worker-id");
  try { await writeFile(idPath, workerId, { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  if ((await readFile(idPath, "utf8")).trim() !== workerId) throw new WorkerError("Volume belongs to another worker");
  log("Guild pairing verified. Persistent worker ID confirmed.");
  if (!key?.trim()) throw new WorkerError("Waiting for CODEX_API_KEY");

  if (project && mode === "verify") {
    const listed = await checkProject(key, project, signal, request);
    log("Project catalog accessible. Configured model " + (listed ? "listed." : "absent from catalog."));
  }
  const generateDraft = (brief, abort, compact) => direct
    ? respond({ key, project, signal: abort, request, brief, compact })
    : generate("codex", (compact ? compactDraftInstructions : draftInstructions) + "\n\n" + brief,
      { prefix, signal: abort, env: { CODEX_API_KEY: key } });
  const marker = join(stateDir, "verified");
  const signature = createHmac("sha256", key).update(token + ":" + workerId + ":" + model + (project ? ":" + project : "") + (direct ? ":responses" : "")).digest("hex");
  const verified = await readFile(marker, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  if (verified !== signature) {
    if (mode !== "verify") throw new WorkerError("Run in verify mode before activation");
    // One isolated non-job generation per credential change. No customer data.
    const response = direct ? await respond({ key, project, signal, request }) : await verify(key, signal);
    if (response.trim() !== check) throw new WorkerError(label + " check returned an unexpected response");
    await writeFile(marker, signature, { mode: 0o600 });
    log(label + " check passed with " + model + ".");
  } else {
    log(label + " check cached for " + model + ".");
  }
  if (mode !== "active") return null;

  let failures = 0;
  let resume = 0;
  // The runner owns retry counts and timing. Keep only a one-use digest in
  // memory so its existing retry can request a shorter answer to the same brief.
  let oversized = "";
  const tick = standaloneTick({
    token, workerId, stateDir, agent: direct ? "openai-responses" : "codex", revisions, signal, request, log,
    draft: async (brief, abort) => {
      const digest = createHash("sha256").update(brief).digest("hex");
      const compact = digest === oversized;
      oversized = "";
      try {
        const text = validatedDraft(await generateDraft(brief, abort, compact));
        failures = 0;
        return text;
      } catch (error) {
        if (error?.detail === "over_length") {
          if (!compact) oversized = digest;
          log("Draft exceeded 6000 characters. No text submitted.");
        }
        if (++failures >= 2) resume = Date.now() + 30 * 60000;
        throw error;
      }
    },
  });
  return async () => {
    if (Date.now() < resume) throw new WorkerError(label + " cooldown. Polling suspended", resume - Date.now());
    return tick();
  };
}
