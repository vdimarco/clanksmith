import { homedir } from "node:os";
import { CONNECT_COMMAND, CONNECT_PORT, CONNECT_TIMEOUT_MS, runConnect } from "./connect.ts";
import { loadCredential, saveCredential } from "./credential.ts";
import { formatText, runChecks, safeOrigin, saveCapacity } from "./checks.ts";
import { applyLocalFixes } from "./local.ts";

function flag(argv: string[], name: string) {
  const index = argv.indexOf(name);
  if (index === -1) return "";
  return argv[index + 1] || "";
}

function envNumber(value: string | undefined, fallback: number) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

export async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: clanksmith-guild-doctor [connect] [--json] [--fix] [--origin https://clanksmith.com] [--max-concurrent N --hours-per-week N]");
    console.log("connect listens on 127.0.0.1:47321 so the Guild page can hand off a token. Nothing is pasted.");
    console.log("With no saved token in a terminal, connect starts on its own.");
    console.log("Reads the Guild token from GUILD_DOCTOR_TOKEN or ~/.config/clanksmith/guild-doctor.json.");
    console.log("A check sends a private heartbeat. It does not claim work or post anything.");
    return 0;
  }
  const askedConnect = argv[0] === "connect";
  const rest = askedConnect ? argv.slice(1) : argv;
  const home = process.env.GUILD_DOCTOR_HOME || flag(rest, "--home") || homedir();
  const stored = loadCredential(home);
  let token = process.env.GUILD_DOCTOR_TOKEN || flag(rest, "--token") || stored?.token || "";
  const originInput = flag(rest, "--origin") || process.env.GUILD_DOCTOR_ORIGIN || stored?.origin || "https://clanksmith.com";
  let origin = originInput;
  try { origin = safeOrigin(originInput); } catch (error) {
    console.error(error instanceof Error ? error.message : "Bad origin.");
    return 2;
  }
  if (token && token !== stored?.token) saveCredential(home, { token, origin });
  const interactive = process.stdin.isTTY === true && !rest.includes("--json");
  if (askedConnect || (!token && interactive)) {
    const result = await runConnect({
      home,
      origin,
      timeoutMs: envNumber(process.env.GUILD_DOCTOR_CONNECT_MS, CONNECT_TIMEOUT_MS),
      port: envNumber(process.env.GUILD_DOCTOR_CONNECT_PORT, CONNECT_PORT),
      graceMs: envNumber(process.env.GUILD_DOCTOR_CONNECT_GRACE_MS, 1500),
      open: process.env.GUILD_DOCTOR_CONNECT_OPEN === "0" ? async () => false : undefined,
    });
    if (!result.ok) return 1;
    token = result.token;
    origin = result.origin;
  } else if (!token) {
    console.error("No Guild token on this computer. Run " + CONNECT_COMMAND + " and click Connect Guild Doctor. Nothing is pasted.");
  }
  const maxFlag = flag(rest, "--max-concurrent");
  const hoursFlag = flag(rest, "--hours-per-week");
  if (maxFlag || hoursFlag) {
    if (!token) {
      console.error("Sign in before saving capacity. Run " + CONNECT_COMMAND + ".");
      return 2;
    }
    if (!maxFlag || !hoursFlag) {
      console.error("Set both --max-concurrent and --hours-per-week.");
      return 2;
    }
    try {
      const saved = await saveCapacity({
        token,
        origin,
        maxConcurrent: Number(maxFlag),
        hoursPerWeek: Number(hoursFlag),
      });
      if (!saved.ok) {
        console.error(saved.error || "Could not save capacity.");
        return 1;
      }
      if (!rest.includes("--json")) console.log("Capacity saved.");
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not save capacity.");
      return 1;
    }
  }
  let fixes: ReturnType<typeof applyLocalFixes> = [];
  if (rest.includes("--fix")) {
    if (!token) console.error("Sign in before --fix. Run " + CONNECT_COMMAND + ". Guild Doctor will not write a connector without your Guild token.");
    else fixes = applyLocalFixes({ home, token, origin });
  }
  const report = await runChecks({ token, origin, home });
  if (rest.includes("--json")) {
    console.log(JSON.stringify({ ...report, fixes }, null, 2));
  } else {
    if (fixes.length) {
      for (const row of fixes) {
        if (row.action === "updated" || row.action === "created") {
          console.log("fixed " + row.path + (row.backup ? " (backup " + row.backup + ")" : ""));
        } else if (row.action === "failed") console.log("not fixed " + row.path + ": " + row.error);
      }
      console.log("");
    }
    console.log(formatText(report));
  }
  return report.worst === "fail" ? 1 : 0;
}
