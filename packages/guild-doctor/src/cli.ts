import { homedir } from "node:os";
import { loadCredential, saveCredential } from "./credential.ts";
import { formatText, runChecks, safeOrigin } from "./checks.ts";
import { applyLocalFixes } from "./local.ts";

function flag(argv: string[], name: string) {
  const index = argv.indexOf(name);
  if (index === -1) return "";
  return argv[index + 1] || "";
}

export async function main(argv: string[]) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: clanksmith-guild-doctor [--json] [--fix] [--origin https://clanksmith.com]");
    console.log("Reads the Guild token from GUILD_DOCTOR_TOKEN or ~/.config/clanksmith/guild-doctor.json.");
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
