// A completed result can be uploaded again without invoking the model again.
import { readFile, rename, stat, writeFile } from "node:fs/promises";

async function read(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}

async function ownerRunning(marker, path, now) {
  const age = now - (await stat(path)).mtimeMs;
  // Old installations wrote an empty marker. The CLI timeout is eight minutes.
  if (!marker || !/^\d+$/.test(marker)) return age < 9 * 60000;
  if (age >= 9 * 60000) return false;
  try { process.kill(Number(marker), 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

const MODEL_DETAILS = new Set(["timeout", "empty", "refusal", "over_length"]);

function modelDetail(error) {
  const named = String(error?.detail || "").trim();
  if (MODEL_DETAILS.has(named)) return named;
  const message = String(error?.message || "");
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return "timeout";
  if (/\brefus/i.test(message)) return "refusal";
  if (/empty output/i.test(message)) return "empty";
  if (/over length/i.test(message)) return "over_length";
  return "";
}

function modelFailure(error) {
  const failure = error?.ambiguous ? "interrupted" : "model_failed";
  if (failure !== "model_failed") return { failure };
  const detail = modelDetail(error);
  return detail ? { failure, detail } : { failure };
}

export function savedResult(path) {
  return read(path + ".txt");
}

export async function runAttempt(path, generate, now = Date.now()) {
  const saved = await savedResult(path);
  if (saved !== null) return { result: saved };
  for (const marker of [path + ".started", path + ".retry"]) {
    const failure = await read(marker + ".failure");
    if (marker.endsWith(".retry") && failure?.startsWith("model_failed:")) {
      const detail = failure.slice("model_failed:".length);
      return modelFailure({ detail });
    }
    if (failure === "model_failed") continue;
    if (failure === "interrupted") return { failure };
    try {
      await writeFile(marker, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = await read(marker);
      if (await ownerRunning(owner, marker, now)) return { waiting: true };
      const completed = await read(path + ".txt");
      return completed === null ? { failure: "interrupted" } : { result: completed };
    }
    let result;
    try { result = await generate(); }
    catch (error) {
      const outcome = modelFailure(error);
      const { failure, detail } = outcome;
      // A lost failure acknowledgement must replay the same safe category.
      const record = marker.endsWith(".retry") && detail ? failure + ":" + detail : failure;
      await writeFile(marker + ".failure", record, { mode: 0o600 });
      // The poll loop backs off before the single retry of a definite failure.
      if (failure === "model_failed" && marker.endsWith(".started")) throw error;
      return outcome;
    }
    await writeFile(path + ".tmp", result, { mode: 0o600 });
    await rename(path + ".tmp", path + ".txt");
    return { result };
  }
  return { failure: "model_failed" };
}
