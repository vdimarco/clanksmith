import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
let electronPath = "";
try { electronPath = require("electron"); } catch { electronPath = ""; }

test("the Guild Doctor window exposes guildDoctor", { timeout: 20000, skip: electronPath ? false : "electron is not installed" }, async () => {
  const app = new URL("..", import.meta.url).pathname;
  const shot = join(mkdtempSync(join(tmpdir(), "guild-doctor-shot-")), "window.png");
  const child = spawn(electronPath, [app, "--no-sandbox", "--doctor-window-test"], {
    env: { ...process.env, GUILD_DOCTOR_SHOT: shot, ELECTRON_DISABLE_SANDBOX: "1" },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  const killer = setTimeout(() => child.kill("SIGKILL"), 15000);
  const code = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(killer);
  assert.equal(code, 0, output);
  assert.match(output, /guild-doctor-preload object/);
});
