import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createLoginStart } from "../src/login-start.js";

const posix = { skip: process.platform === "win32" };

function linux(t, name = "Guild Doctor.AppImage") {
  const home = mkdtempSync(join(tmpdir(), "guild-doctor-login-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { APPIMAGE: join(home, name), XDG_CONFIG_HOME: join(home, "config") };
  const file = join(env.XDG_CONFIG_HOME, "autostart", "clanksmith-guild-doctor.desktop");
  writeFileSync(env.APPIMAGE, "", { mode: 0o700 });
  const options = { platform: "linux", env, home, execPath: "/tmp/.mount_ABC/guild-doctor", argv: [] };
  const login = createLoginStart({ isPackaged: true }, options);
  return { login, env, home, file, options };
}

test("AppImage startup is opt-in, uses the permanent path, and can be turned off repeatedly", posix, t => {
  const { login, env, file, options } = linux(t);
  assert.deepEqual(login.read(), { supported: true, enabled: false, message: "" });
  assert.equal(login.isBackgroundLaunch(), false);
  assert.throws(() => login.set("true"), TypeError);
  assert.equal(existsSync(dirname(file)), false);
  assert.equal(login.set(true).enabled, true);
  const entry = readFileSync(file, "utf8");
  assert.ok(entry.includes('Exec="' + env.APPIMAGE + '" --background\n'));
  assert.doesNotMatch(entry, /\.mount_ABC/);
  assert.equal(login.set(true).enabled, true);
  const restarted = createLoginStart({ isPackaged: true }, { ...options, argv: ["doctor", "--background"] });
  assert.equal(restarted.isBackgroundLaunch(), true);
  assert.equal(restarted.read().enabled, true);
  assert.equal(restarted.set(false).enabled, false);
  assert.equal(existsSync(file), false);
  assert.equal(login.set(false).enabled, false);
});

test("tarball uses the launcher and ignores relative XDG_CONFIG_HOME", posix, t => {
  const { home, options } = linux(t, "launch.sh");
  const login = createLoginStart({ isPackaged: true }, {
    ...options, env: { XDG_CONFIG_HOME: "relative" }, execPath: join(home, "guild-doctor"),
  });
  assert.equal(login.set(true).enabled, true);
  const file = join(home, ".config/autostart/clanksmith-guild-doctor.desktop");
  assert.ok(readFileSync(file, "utf8").includes('Exec="' + join(home, "launch.sh") + '" --background'));
});

test("desktop Exec escapes reserved characters and refuses malformed paths", posix, t => {
  const { login, file, options } = linux(t, 'a "%u$`\\.AppImage');
  assert.equal(login.set(true).enabled, true);
  assert.ok(readFileSync(file, "utf8").includes('a \\\\"%%u\\\\$\\\\`\\\\\\\\.AppImage" --background'));
  login.set(false);
  for (const path of ["relative", "/tmp/bad\nHidden=true", "/tmp/missing=path"]) {
    const env = { ...options.env, APPIMAGE: path };
    const invalid = createLoginStart({ isPackaged: true }, { ...options, env });
    assert.equal(invalid.set(true).supported, false);
    assert.equal(existsSync(file), false);
  }
});

test("preserves other installations, customizations and symlinks", posix, t => {
  const { login, file, options, home } = linux(t);
  login.set(true);
  const entry = readFileSync(file, "utf8");
  const other = createLoginStart({ isPackaged: true }, {
    ...options, env: { ...options.env, APPIMAGE: join(home, "another.AppImage") },
  });
  assert.equal(other.set(false).supported, false);
  assert.equal(other.set(true).supported, false);
  assert.equal(readFileSync(file, "utf8"), entry);
  writeFileSync(file, entry + "Hidden=true\n");
  assert.equal(login.set(true).supported, false);
  assert.equal(login.set(false).supported, false);
  assert.equal(readFileSync(file, "utf8"), entry + "Hidden=true\n");
  const custom = join(home, "custom.desktop");
  writeFileSync(custom, entry);
  rmSync(file);
  symlinkSync(custom, file);
  assert.equal(login.set(false).supported, false);
  assert.equal(existsSync(file), true);
});

test("startup failures never echo system paths or report a successful registration", t => {
  const { options, login, file } = linux(t);
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(file);
  assert.equal(login.set(true).supported, false);
  rmSync(file, { recursive: true });
  rmSync(options.env.APPIMAGE);
  const result = login.set(true);
  assert.equal(result.enabled, false);
  assert.equal(result.supported, false);
  assert.equal(result.message.includes(options.home), false);
  assert.equal(existsSync(file), false);
  const app = { isPackaged: true, getLoginItemSettings() { throw new Error("private path"); } };
  const mac = createLoginStart(app, { platform: "darwin", argv: [] });
  assert.equal(mac.read().supported, false);
  assert.doesNotMatch(mac.read().message, /private path/);
  assert.equal(mac.isBackgroundLaunch(), false);
});

test("Windows verifies the same path and arguments, including Task Manager overrides", () => {
  const execPath = "C:\\Guild Doctor\\Guild Doctor.exe";
  const options = { path: execPath, args: ["--background"] };
  let registration;
  let allowed = true;
  const login = createLoginStart({
    isPackaged: true,
    setLoginItemSettings(value) { registration = value; },
    getLoginItemSettings(value) {
      assert.deepEqual(value, options);
      return { openAtLogin: !!registration?.openAtLogin, executableWillLaunchAtLogin: allowed };
    },
  }, { platform: "win32", execPath, argv: ["doctor", "--background"] });
  assert.equal(login.read().enabled, false);
  assert.equal(registration, undefined);
  assert.equal(login.set(true).enabled, true);
  assert.deepEqual(registration, { ...options, openAtLogin: true });
  assert.equal(login.isBackgroundLaunch(), true);
  allowed = false;
  assert.equal(login.read().enabled, false);
  assert.match(login.set(true).message, /startup settings/);
  assert.equal(login.set(false).enabled, false);
  assert.deepEqual(registration, { ...options, openAtLogin: false });
});

test("macOS distinguishes login startup, required approval and manual launch", () => {
  let registration;
  const state = { wasOpenedAtLogin: false, status: "requires-approval" };
  const app = {
    isPackaged: true,
    getLoginItemSettings() { return { ...registration, ...state }; },
    setLoginItemSettings(value) { registration = value; },
  };
  const login = createLoginStart(app, { platform: "darwin", argv: [] });
  assert.equal(login.isBackgroundLaunch(), false);
  const pending = login.set(true);
  assert.deepEqual(registration, { openAtLogin: true });
  assert.equal(pending.enabled, false);
  assert.match(pending.message, /System Settings/);
  state.status = "enabled";
  state.wasOpenedAtLogin = true;
  assert.equal(login.read().enabled, true);
  assert.equal(login.isBackgroundLaunch(), true);
  assert.equal(login.set(false).enabled, false);
  assert.deepEqual(registration, { openAtLogin: false });
});

test("unpackaged and unsupported builds never touch login settings", t => {
  const { options, file } = linux(t);
  const app = { isPackaged: false };
  for (const platform of ["linux", "win32", "darwin", "freebsd"]) {
    const login = createLoginStart(app, { ...options, platform, packaged: platform === "freebsd" });
    assert.equal(login.read().supported, false);
    assert.equal(login.set(true).supported, false);
  }
  assert.equal(existsSync(file), false);
});
