import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ token: value.token, origin: value.origin }, null, 2) + "\n");
  try { chmodSync(path, 0o600); } catch { /* Windows may ignore the mode. */ }
}
