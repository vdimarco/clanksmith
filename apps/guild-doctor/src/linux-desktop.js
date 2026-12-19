import { existsSync } from "node:fs";
import { join } from "node:path";

const SCHEME = "x-scheme-handler/clanksmith-guild-doctor";

export function linuxDesktopFile(appimage, previous = "", version = "") {
  const quoted = '"' + appimage.replace(/(["\\$])/g, "\\$1").replace(/%/g, "%%") + '"';
  const lines = previous.split(/\r?\n/);
  const start = lines.indexOf("[Desktop Entry]");
  const next = lines.findIndex((line, i) => i > start && line.startsWith("["));
  const end = next < 0 ? lines.length : next;
  const entries = new Map();
  const mimeTypes = new Set();
  for (const line of lines.slice(start + 1, end)) {
    const at = line.indexOf("=");
    if (at <= 0) continue;
    const key = line.slice(0, at);
    const value = line.slice(at + 1);
    if (key === "MimeType") {
      for (const type of value.split(";")) if (type.trim()) mimeTypes.add(type.trim());
    } else if (!entries.has(key)) entries.set(key, value);
  }
  const exec = entries.get("Exec") || "";
  // Opening a downloaded copy should not replace the installed launcher.
  if (exec && ![appimage, quoted].some(path => exec === path || exec.startsWith(path + " "))) return previous;
  if (!entries.has("Name")) entries.set("Name", "Guild Doctor");
  const command = exec || quoted;
  entries.set("Exec", /(?:^|\s)%[uU](?:\s|$)/.test(command) ? command : command + " %u");
  entries.set("Type", "Application");
  if (version) entries.set("X-AppImage-Version", version);
  mimeTypes.add(SCHEME);
  entries.set("MimeType", [...mimeTypes].join(";") + ";");
  return [
    ...lines.slice(0, Math.max(start, 0)),
    "[Desktop Entry]",
    ...Array.from(entries, ([key, value]) => key + "=" + value),
    "",
    ...lines.slice(end),
  ].join("\n");
}

export function stripAppImageLibraryPath(value, appdir) {
  if (!value || !appdir) return value || "";
  const drop = String(appdir).replace(/\/$/, "") + "/usr/lib";
  return String(value).split(":").filter((part) => part && part !== drop).join(":");
}

// A Wayland client falls back to the wayland-0 socket when WAYLAND_DISPLAY is
// unset, which can happen for apps started at login.
export function hasLinuxDisplay(env, exists = existsSync) {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY ||
    (env.XDG_RUNTIME_DIR && exists(join(env.XDG_RUNTIME_DIR, "wayland-0"))));
}

export const SERVICE_MARK = "GUILD_DOCTOR_SERVICE";

// An AppImage runs from a mount that its own helper process serves. At logout
// systemd signals every process at once. The helper unmounts the files while
// the app still uses them, and the app crashes (SIGBUS). KillMode=mixed asks
// the app to quit first, and ExitType=cgroup lets the helper unmount afterwards.
// Only a service can use these, so the app starts itself again as one.
// Returns null when that does not apply.
export function appImageService(env, args, pid) {
  if (!env.APPIMAGE || !env.APPDIR || env[SERVICE_MARK]) return null;
  const mount = env.APPDIR.replace(/\/$/, "");
  // The next launch sets these again for its own mount or service.
  const skip = /^(APPDIR|APPIMAGE|ARGV0|OWD|INVOCATION_ID|JOURNAL_STREAM|MANAGERPID|MANAGERPIDFDID|NOTIFY_SOCKET|SYSTEMD_EXEC_PID|MEMORY_PRESSURE_\w+)$/;
  const clean = { [SERVICE_MARK]: "1" };
  for (const [name, value] of Object.entries(env)) {
    if (skip.test(name) || !/^[A-Za-z_]\w*$/.test(name) || value === undefined) continue;
    const kept = value.includes(mount)
      ? value.split(":").filter(part => part !== mount && !part.startsWith(mount + "/")).join(":") : value;
    if (kept || !value) clean[name] = kept;
  }
  return {
    command: "systemd-run",
    // Passing names only keeps values, such as tokens, out of the process list.
    args: ["--user", "--quiet", "--collect", "--service-type=exec", "--same-dir",
      "--unit=app-guild-doctor-" + pid, "--description=Guild Doctor", "--slice=app.slice",
      "--property=KillMode=mixed", "--property=ExitType=cgroup", "--property=TimeoutStopSec=10", "--property=PartOf=graphical-session.target",
      ...Object.keys(clean).map(name => "--setenv=" + name), "--", env.APPIMAGE, ...args],
    env: clean,
  };
}
