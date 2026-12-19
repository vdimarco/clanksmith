import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hasLinuxDisplay } from "../src/linux-desktop.js";

const require = createRequire(import.meta.url);
let electronPath = "";
try { electronPath = require("electron"); } catch { electronPath = ""; }

test("the actual Guild Doctor window loads its bridge and renders the signed-out checks", { timeout: 20000, skip: !electronPath ? "electron is not installed" : process.platform === "linux" && !hasLinuxDisplay(process.env) ? "no graphical session" : false }, async t => {
  const app = fileURLToPath(new URL("..", import.meta.url));
  const profile = mkdtempSync(join(tmpdir(), "guild-doctor-window-"));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const shot = join(profile, "window.png");
  const child = spawn(electronPath, [app, "--no-sandbox", "--doctor-window-test"], {
    env: {
      ...process.env, GUILD_DOCTOR_SHOT: shot, ELECTRON_DISABLE_SANDBOX: "1",
      HOME: profile, XDG_CONFIG_HOME: profile, XDG_DATA_HOME: profile, APPDATA: profile, USERPROFILE: profile,
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const killer = setTimeout(() => child.kill("SIGKILL"), 15000);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(killer);
  assert.equal(code, 0, output);
  assert.match(output, /guild-doctor-preload object/);
  assert.match(output, /guild-doctor-window ready/);
});
