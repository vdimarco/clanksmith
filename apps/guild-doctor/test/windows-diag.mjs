import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const app = process.argv[2];
const fresh = dirs => { const p = mkdtempSync(join(tmpdir(), "diag-")); if (dirs) for (const d of ["AppData/Roaming", "AppData/Local/Temp"]) mkdirSync(join(p, d), { recursive: true }); return p; };
const cases = {
  default: () => ({}),
  homeOnly: () => ({ HOME: fresh() }),
  profileEmpty: () => ({ USERPROFILE: fresh() }),
  profileDirs: () => ({ USERPROFILE: fresh(true) }),
  appdataOnly: () => { const p = fresh(); return { APPDATA: p, LOCALAPPDATA: p }; },
  allDirs: () => { const p = fresh(true); return { USERPROFILE: p, APPDATA: join(p, "AppData/Roaming"), LOCALAPPDATA: join(p, "AppData/Local") }; },
};
for (const [name, make] of Object.entries(cases)) for (const pipe of [true, false]) {
  const env = { ...process.env, ...make(), ELECTRON_ENABLE_LOGGING: "1", ELECTRON_ENABLE_STACK_DUMPING: "1" };
  const r = spawnSync(app, ["--doctor-window-test"], { env, stdio: pipe ? "pipe" : "ignore", encoding: "utf8", timeout: 40000 });
  console.log("DIAG", name, pipe ? "pipe" : "ignore", "status", r.status, "signal", r.signal, ((r.stdout || "") + (r.stderr || "")).split(/\r?\n/).filter(l => !/^\s+at /.test(l)).slice(0, 4).join(" / ").slice(0, 300));
}
