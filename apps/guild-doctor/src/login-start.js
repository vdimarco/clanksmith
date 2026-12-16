import { accessSync, constants, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const background = "--background";
const unavailable = message => ({ supported: false, enabled: false, message });
const available = (enabled, message = "") => ({ supported: true, enabled, message });

function linuxSettings({ env, home, execPath }, enabled) {
  // AppImage's process.execPath lives on a temporary mount. The tarball
  // instead ships launch.sh next to the executable.
  const executable = env.APPIMAGE || join(dirname(execPath), "launch.sh");
  if (!isAbsolute(executable) || /[=\x00-\x1f]/.test(executable) || (env.APPDIR && !env.APPIMAGE))
    return unavailable("Use an installed Guild Doctor build with a stable path.");
  const config = isAbsolute(env.XDG_CONFIG_HOME || "") ? env.XDG_CONFIG_HOME : join(home, ".config");
  const file = join(config, "autostart", "clanksmith-guild-doctor.desktop");
  // The desktop entry reader unescapes string values before parsing Exec.
  const quoted = executable.replace(/["`$\\]/g, "\\$&").replaceAll("\\", "\\\\").replaceAll("%", "%%");
  const entry = [
    "[Desktop Entry]", "Type=Application", "Name=Guild Doctor",
    'Exec="' + quoted + '" ' + background, "Terminal=false", "X-Clanksmith-GuildDoctor=true", "",
  ].join("\n");
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    // Never replace a customized entry, a link or another installation.
    if (!existing.isFile() || existing.size !== Buffer.byteLength(entry) || readFileSync(file, "utf8") !== entry)
      return unavailable("Manage the existing Guild Doctor entry in Startup Applications.");
    if (enabled === false) {
      unlinkSync(file);
      return available(false);
    }
    return available(true);
  }
  try { accessSync(executable, constants.X_OK); }
  catch { return unavailable("Check that your Guild Doctor launcher is executable."); }
  if (!enabled) return available(false);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, entry, { flag: "wx", mode: 0o600 });
  return available(true);
}

// Query the OS each time so changes made outside the app are respected.
export function createLoginStart(app, {
  platform = process.platform, packaged = app.isPackaged, env = process.env,
  home = homedir(), execPath = process.execPath, argv = process.argv,
} = {}) {
  function settings(enabled) {
    if (!packaged) return unavailable("Install Guild Doctor to start it at sign-in.");
    try {
      if (platform === "linux") return linuxSettings({ env, home, execPath }, enabled);
      if (!["win32", "darwin"].includes(platform)) return unavailable("Unavailable on this system.");
      const options = platform === "win32" ? { path: execPath, args: [background] } : {};
      if (enabled !== undefined) app.setLoginItemSettings({ ...options, openAtLogin: enabled });
      const status = app.getLoginItemSettings(options);
      if (status.status === "requires-approval")
        return available(false, "Allow Guild Doctor in System Settings under Login Items.");
      const current = !!status.openAtLogin && (platform !== "win32" || status.executableWillLaunchAtLogin !== false);
      if (enabled !== undefined && current !== enabled)
        return available(current, "Check Guild Doctor in your system startup settings.");
      return available(current);
    } catch {
      return unavailable("Could not access startup settings. Check system permissions.");
    }
  }
  return {
    read: () => settings(),
    set(enabled) {
      if (typeof enabled !== "boolean") throw new TypeError("Expected a boolean.");
      return settings(enabled);
    },
    isBackgroundLaunch() {
      if (argv.includes(background)) return true;
      if (!packaged || platform !== "darwin") return false;
      try { return !!app.getLoginItemSettings().wasOpenedAtLogin; }
      catch { return false; }
    },
  };
}
