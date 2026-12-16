import { homedir } from "node:os";
import { loadCredential, saveCredential } from "./credential.ts";
import { formatText, runChecks, safeOrigin, saveCapacity } from "./checks.ts";
import { applyLocalFixes } from "./local.ts";

function flag(argv: string[], name: string) {
  const index = argv.indexOf(name);
  if (index === -1) return "";
  return argv[index + 1] || "";
}

export async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: clanksmith-guild-doctor [--json] [--fix] [--origin https://clanksmith.com] [--max-concurrent N --hours-per-week N]");
    console.log("Reads the Guild token from GUILD_DOCTOR_TOKEN or ~/.config/clanksmith/guild-doctor.json.");
    console.log("A check sends a private heartbeat. It does not claim work or post anything.");
    return 0;
  }
  const home = process.env.GUILD_DOCTOR_HOME || flag(argv, "--home") || homedir();
  const stored = loadCredential(home);
  const token = process.env.GUILD_DOCTOR_TOKEN || flag(argv, "--token") || stored?.token || "";
  const originInput = flag(argv, "--origin") || process.env.GUILD_DOCTOR_ORIGIN || stored?.origin || "https://clanksmith.com";
  let origin = originInput;
  try { origin = safeOrigin(originInput); } catch (error) {
    console.error(error instanceof Error ? error.message : "Bad origin.");
    return 2;
  }
  if (token && token !== stored?.token) saveCredential(home, { token, origin });
  const maxFlag = flag(argv, "--max-concurrent");
  const hoursFlag = flag(argv, "--hours-per-week");
  if (maxFlag || hoursFlag) {
    if (!token) {
      console.error("Sign in before saving capacity.");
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
      if (!argv.includes("--json")) console.log("Capacity saved.");
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not save capacity.");
      return 1;
    }
  }
  let fixes: ReturnType<typeof applyLocalFixes> = [];
  if (argv.includes("--fix")) {
    if (!token) console.error("Sign in before --fix. Guild Doctor will not write a connector without your Guild token.");
    else fixes = applyLocalFixes({ home, token, origin });
  }
  const report = await runChecks({ token, origin, home });
  if (argv.includes("--json")) {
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
