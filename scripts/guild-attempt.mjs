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

export async function runAttempt(path, generate, now = Date.now()) {
  const saved = await read(path + ".txt");
  if (saved !== null) return { result: saved };
  for (const marker of [path + ".started", path + ".retry"]) {
    const failure = await read(marker + ".failure");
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
      const failure = error.ambiguous ? "interrupted" : "model_failed";
      await writeFile(marker + ".failure", failure, {mode:0o600});
      // The poll loop backs off before the single retry of a definite failure.
      if (failure === "model_failed" && marker.endsWith(".started")) throw error;
      return { failure };
    }
    await writeFile(path + ".tmp", result, { mode: 0o600 });
    await rename(path + ".tmp", path + ".txt");
    return { result };
  }
  return { failure: "model_failed" };
}
