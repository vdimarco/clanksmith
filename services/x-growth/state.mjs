// Persistent JSON and JSONL under X_GROWTH_DATA_DIR. Writes go to a sibling
// temp file and rename so a crash cannot leave a half-written state file.
import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const STATE_FILES = {
  pulse: "pulse-state.json",
  scan: "x-scan-state.json",
  engage: "x-engage-state.json",
  posts: "post-log.jsonl",
};

export function dataDir(env = process.env) {
  const dir = String(env.X_GROWTH_DATA_DIR || "/data").trim() || "/data";
  return dir;
}

export function statePath(dir, name) {
  return join(dir, name);
}

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".tmp";
  await writeFile(tmp, JSON.stringify(value, null, 1) + "\n", { mode: 0o600 });
  await rename(tmp, path);
}

export async function readJsonl(path) {
  let raw = "";
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  const rows = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try { rows.push(JSON.parse(text)); } catch { /* skip a corrupt line */ }
  }
  return rows;
}

export async function appendJsonl(path, row) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await appendFile(path, JSON.stringify(row) + "\n", { mode: 0o600 });
}

export function emptyPulse() {
  return { schema: "pulse-v1", seen: {}, last_run: null, sources: {} };
}

export function emptyScan() {
  return {
    schema: "x-scan-v1",
    since_ids: {},
    seen_post_ids: [],
    reported_held_ids: [],
    last_scan_at: null,
  };
}

export function emptyEngage() {
  return {
    schema: "x-engage-v1",
    last_run_at: null,
    arms: {},
    posts: {},
  };
}
