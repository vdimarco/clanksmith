import { CONNECT_COMMAND, CONNECT_PORT, CONNECT_TIMEOUT_MS, runConnect } from "./connect.ts";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { loadCredential, saveCredential } from "./credential.ts";
import { formatText, refreshLocalCheck, runChecks, safeOrigin, saveCapacity } from "./checks.ts";
import { applyLocalFixes, configTargets, type FixResult } from "./local.ts";
import { DEFAULT_ORIGIN, DOCTOR_VERSION, type DoctorReport } from "./types.ts";

const usage = `Guild Doctor v${DOCTOR_VERSION}
Usage: clanksmith-guild-doctor [connect] [options]

  connect                  Sign in from your browser (automatic on first interactive run)

  --login                  Verify and save a Guild agent token (hidden prompt)
  --token-stdin            Read one token from a pipe instead of the keyboard
  --fix                    Back up and repair installed Guild MCP connectors
  --target ID              Limit inspection and repair to one installed client
                           codex, cursor, claude-code, claude-desktop, vscode, windsurf,
                           grok, antigravity, opencode, muse
  --max-concurrent N       Offer 0–24 concurrent jobs (requires --hours-per-week)
  --hours-per-week N       Offer 0–168 hours (requires --max-concurrent)
  --watch                  Recheck every 15 minutes until you press Ctrl+C
  --json                   Print a machine-readable report
  --origin URL             Guild origin (default https://clanksmith.com)
  --home DIR               Read and update files under this home directory
  -v, --version            Print the version
  -h, --help               Show help

Run ${CONNECT_COMMAND} to reconnect.
Use GUILD_DOCTOR_TOKEN for a single run or --login to save a verified token.
Checks send a private heartbeat. They do not claim work or change the daily allowance.`;

function options(args: string[]) {
  const toggle = { type: "boolean" } as const;
  const string = { type: "string" } as const;
  return parseArgs({ args, options: {
    help: { ...toggle, short: "h" }, version: { ...toggle, short: "v" },
    login: toggle, "token-stdin": toggle, json: toggle, fix: toggle, watch: toggle,
    origin: string, home: string, target: string, token: string,
    "max-concurrent": string, "hours-per-week": string,
  }}).values;
}

async function promptToken(origin: string) {
  process.stderr.write(
    "Open " + origin + "/guild#agent-tools and use your Guild agent token.\n" +
    "In onboarding, choose Skip, then Other MCP agent and Reveal Guild token.\n" +
    "Use the existing token if you already saved it. Rotating it disconnects other clients.\n" +
    "Paste your Guild token (hidden), then press Enter: ",
  );
  const muted = new Writable({ write(_data, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 });
  const stop = new AbortController();
  const cancel = () => stop.abort();
  input.once("SIGINT", cancel);
  input.once("close", cancel);
  try {
    return (await input.question("", { signal: stop.signal })).trim();
  } catch {
    return "";
  } finally {
    input.close();
    process.stderr.write("\n");
  }
}

function output(report: DoctorReport, fixes: FixResult[], json: boolean) {
  if (json) {
    const { accountId, accountLabel, connectionInterrupted, ...diagnostics } = report;
    console.log(JSON.stringify({ ...diagnostics, fixes }, null, 2));
    return;
  }
  for (const row of fixes) {
    if (row.action === "updated" || row.action === "created") {
      console.log("fixed " + row.path + (row.backup ? " (backup " + row.backup + ")" : ""));
    } else if (row.error) console.log("not fixed " + row.path + ": " + row.error);
  }
  console.log(formatText(report));
}

function envNumber(value: string | undefined, fallback: number) {
  if (!value) return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

export async function main(argv: string[]) {
  const askedConnect = argv[0] === "connect";
  let args: ReturnType<typeof options>;
  try { args = options(askedConnect ? argv.slice(1) : argv); }
  catch { console.error("Invalid option or missing value. Run with --help for usage."); return 2; }
  if (args.help) { console.log(usage); return 0; }
  if (args.version) { console.log(DOCTOR_VERSION); return 0; }
  const override = args.home || process.env.GUILD_DOCTOR_HOME;
  const home = override || homedir();
  const env = override ? {} : process.env;
  const target = args.target;
  if (target !== undefined && !configTargets(home, process.platform, env).some((item) => item.id === target && item.installed)) {
    console.error("Choose an installed agent with --target. Run with --help for supported IDs.");
    return 2;
  }
  const max = args["max-concurrent"];
  const hours = args["hours-per-week"];
  const setCapacity = max !== undefined || hours !== undefined;
  if (setCapacity && (!/^\d{1,3}$/.test(max ?? "") || Number(max) > 24 ||
      !/^\d{1,3}$/.test(hours ?? "") || Number(hours) > 168)) {
    console.error("Set both --max-concurrent (0 to 24) and --hours-per-week (0 to 168) as whole numbers.");
    return 2;
  }
  const stored = loadCredential(home);
  let origin: string;
  try { origin = safeOrigin(args.origin ?? process.env.GUILD_DOCTOR_ORIGIN ?? stored?.origin ?? DEFAULT_ORIGIN); }
  catch { console.error("Use an HTTPS Guild origin or a local test server."); return 2; }
  const interactive = process.stdin.isTTY && process.stderr.isTTY && !args.json && !process.env.CI;
  if (askedConnect && (args.login || args["token-stdin"] || args.token !== undefined)) {
    console.error("Choose browser connect or manual sign-in.");
    return 2;
  }
  let supplied = args.token ?? (interactive && args.login ? undefined : process.env.GUILD_DOCTOR_TOKEN || undefined);
  if (args["token-stdin"]) {
    if (process.stdin.isTTY || args.token !== undefined) {
      console.error("Pipe a single token to --token-stdin or use --login for hidden entry.");
      return 2;
    }
    supplied = "";
    for await (const chunk of process.stdin) {
      supplied += chunk.toString();
      if (supplied.length > 256) break;
    }
  }
  const existing = stored?.origin === origin ? stored.token : "";
  const prompt = supplied === undefined && interactive && args.login;
  let token = prompt ? await promptToken(origin) : (supplied ?? (args.login ? "" : existing)).trim();
  if (!askedConnect && (supplied !== undefined || prompt || args.login) && !/^gld_[A-Za-z0-9_-]{20,120}$/.test(token)) {
    console.error("Provide a Guild agent token through --login, --token-stdin or GUILD_DOCTOR_TOKEN.");
    return 2;
  }
  let connectedReport: DoctorReport | undefined;
  if (askedConnect || (!token && interactive)) {
    const result = await runConnect({
      home, origin, target, env,
      timeoutMs: envNumber(process.env.GUILD_DOCTOR_CONNECT_MS, CONNECT_TIMEOUT_MS),
      port: envNumber(process.env.GUILD_DOCTOR_CONNECT_PORT, CONNECT_PORT),
      graceMs: envNumber(process.env.GUILD_DOCTOR_CONNECT_GRACE_MS, 1500),
      open: process.env.GUILD_DOCTOR_CONNECT_OPEN === "0" ? async () => false : undefined,
    });
    if (!result.ok) return 1;
    token = result.token;
    origin = result.origin;
    connectedReport = result.report;
  }
  if (!token && (args.fix || setCapacity || args.watch)) {
    console.error("Sign in with --login first. No changes were made.");
    return 2;
  }
  const opts = { home, token, origin, target, env };
  if (setCapacity) {
    const saved = await saveCapacity({ token, origin, maxConcurrent: Number(max), hoursPerWeek: Number(hours) })
      .catch(() => ({ ok: false, error: "Could not reach the Guild to save capacity." }));
    if (!saved.ok) {
      console.error(saved.error?.replaceAll(token, "[hidden]") || "Could not save capacity.");
      return 1;
    }
    if (!args.json) console.log("Capacity saved. Change automatic starts separately on the Guild desk.");
  }
  let report = connectedReport && !setCapacity ? connectedReport : await runChecks(opts);
  const verified = ["sign-in", "mcp"].every(id => report.checks.some(c => c.id === id && c.status === "ok"));
  let fixes: FixResult[] = [];
  if (verified && (args.login || prompt || args.token !== undefined)) {
    try { saveCredential(home, { token, origin }); }
    catch { console.error("Could not save sign-in. Check the permissions of your Guild Doctor configuration directory."); return 1; }
    if (!args.json) console.log("Guild sign-in saved. Continue agent setup in your browser.");
  }
  if (args.fix && verified && report.checks.some(row => row.id === "local-config" && row.fixable)) {
    fixes = applyLocalFixes(opts);
    report = refreshLocalCheck(report, opts);
  } else if (args.fix && verified && !args.json) {
    console.log("No automatic changes needed or available. Use --target to set up a specific installed client.");
  }
  if (!verified && (args.fix || args.login || prompt)) {
    console.error("Sign-in and MCP must both pass. Saved sign-in and agent files were left unchanged.");
  }
  output(report, fixes, Boolean(args.json));
  if (!args.json && !args.fix && report.checks.some(row => row.fixable)) {
    console.log("To configure just one installed agent, run npx clanksmith-guild-doctor --fix --target codex (replace codex with your agent ID).");
  }
  if (args.watch && (verified || report.connectionInterrupted)) {
    if (!args.json) console.log("Checking every 15 minutes, or every minute while the Guild is not responding. Press Ctrl+C to stop.");
    for (;;) {
      await sleep(report.connectionInterrupted ? 60 * 1000 : 15 * 60 * 1000);
      report = await runChecks(opts);
      output(report, [], Boolean(args.json));
    }
  }
  if ((args.login || connectedReport) && !args.fix && !setCapacity) return verified ? 0 : 1;
  return report.worst === "fail" || fixes.some(row => row.action === "failed" || row.error) ? 1 : 0;
}
