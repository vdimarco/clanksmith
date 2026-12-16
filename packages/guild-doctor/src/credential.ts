import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_ORIGIN } from "./types.ts";

export function credentialPath(home: string) {
  return join(home, ".config", "clanksmith", "guild-doctor.json");
}

export function loadCredential(home: string): { token: string; origin: string } | null {
  try {
    const parsed = JSON.parse(readFileSync(credentialPath(home), "utf8"));
    const token = String(parsed?.token || "");
    const origin = String(parsed?.origin || DEFAULT_ORIGIN);
    if (!token.startsWith("gld_")) return null;
    return { token, origin };
  } catch {
    return null;
  }
}

export function saveCredential(home: string, value: { token: string; origin: string }) {
  const path = credentialPath(home);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify({ token: value.token, origin: value.origin }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
