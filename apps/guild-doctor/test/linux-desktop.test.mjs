import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { appImageService, hasLinuxDisplay, linuxDesktopFile, stripAppImageLibraryPath } from "../src/linux-desktop.js";

test("the AppImage desktop entry claims the Guild Doctor scheme", () => {
  const text = linuxDesktopFile("/home/ada/Guild-Doctor.AppImage");
  assert.match(text, /Exec="\/home\/ada\/Guild-Doctor\.AppImage" %u/);
  assert.match(text, /MimeType=x-scheme-handler\/clanksmith-guild-doctor;/);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.desktopName, "guild-doctor.desktop");
  assert.equal(pkg.build.linux.syncDesktopName, true);
  assert.equal(pkg.build.linux.desktopName, undefined);
  assert.deepEqual(pkg.build.protocols, [{ name: "Guild Doctor", schemes: ["clanksmith-guild-doctor"] }]);
  assert.match(pkg.build.files.join("\n"), /preload\.cjs|src\/\*\*\/\*/);
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  assert.match(main, /preload\.cjs/);
  assert.doesNotMatch(main, /preload\.js/);
  const preload = readFileSync(new URL("../src/preload.cjs", import.meta.url), "utf8");
  assert.match(preload, /require\("electron"\)/);
  assert.doesNotMatch(preload, /^import /m);
});

test("AppImage library paths are removed before opening a browser", () => {
  const appdir = "/tmp/mount";
  assert.equal(
    stripAppImageLibraryPath("/tmp/mount/usr/lib:/usr/lib", appdir),
    "/usr/lib",
  );
  assert.equal(stripAppImageLibraryPath("/usr/lib", appdir), "/usr/lib");
  assert.equal(stripAppImageLibraryPath("", appdir), "");
});

test("updating an installed AppImage keeps the launcher metadata and one protocol handler", () => {
  const file = "/home/ada/.local/opt/clanksmith-guild-doctor/Guild-Doctor.AppImage";
  const preserved = [
    "Name=Guild Doctor",
    "Exec=" + file + " --ozone-platform-hint=auto %U",
    "Type=Application",
    "Terminal=false",
    "Icon=/home/ada/.local/opt/clanksmith-guild-doctor/guild-doctor.png",
    "StartupWMClass=Guild Doctor",
    "Comment=Menu-bar app that runs Clanksmith Guild Doctor.",
    "Categories=Development;",
  ];
  const previous = [
    "[Desktop Entry]",
    ...preserved,
    "X-AppImage-Version=0.2.0",
    "MimeType=text/plain;x-scheme-handler/clanksmith-guild-doctor;",
    "MimeType=x-scheme-handler/clanksmith-guild-doctor;",
    "X-AppImage-Version=0.2.0",
    "",
    "[Desktop Action Inspect]",
    "Exec=/usr/bin/inspect",
    "",
  ].join("\n");
  const updated = linuxDesktopFile(file, previous, "0.3.0");
  for (const line of preserved) assert.ok(updated.split("\n").includes(line), line);
  assert.deepEqual(updated.match(/^X-AppImage-Version=.*$/gm), ["X-AppImage-Version=0.3.0"]);
  assert.deepEqual(updated.match(/^MimeType=.*$/gm), ["MimeType=text/plain;x-scheme-handler/clanksmith-guild-doctor;"]);
  assert.match(updated, /\[Desktop Action Inspect\]\nExec=\/usr\/bin\/inspect/);
  assert.equal(linuxDesktopFile(file, updated, "0.3.0"), updated);
  assert.equal(linuxDesktopFile("/tmp/another.AppImage", previous, "0.3.0"), previous);
});

test("a quoted executable with spaces keeps its options and gains URL support once", () => {
  const file = "/home/ada/Guild Doctor.AppImage";
  const previous = '[Desktop Entry]\nExec="' + file + '" --ozone-platform-hint=auto\n';
  const updated = linuxDesktopFile(file, previous, "0.3.0");
  assert.ok(updated.includes('Exec="' + file + '" --ozone-platform-hint=auto %u\n'));
  assert.equal(linuxDesktopFile(file, updated, "0.3.0"), updated);
});

test("a Linux session without a screen is recognized before Chromium starts", () => {
  const none = () => false;
  assert.equal(hasLinuxDisplay({}, none), false);
  assert.equal(hasLinuxDisplay({ XDG_SESSION_TYPE: "wayland", XDG_RUNTIME_DIR: "/run/user/1" }, none), false);
  assert.equal(hasLinuxDisplay({ DISPLAY: ":0" }, none), true);
  assert.equal(hasLinuxDisplay({ WAYLAND_DISPLAY: "wayland-1" }, none), true);
  assert.equal(hasLinuxDisplay({ XDG_RUNTIME_DIR: "/run/user/1" }, path => path === "/run/user/1/wayland-0"), true);
});

test("an AppImage starts again as a service that stops the app before its mount", () => {
  const env = {
    APPIMAGE: "/home/ada/Guild Doctor.AppImage", APPDIR: "/tmp/.mount_x", HOME: "/home/ada", INVOCATION_ID: "a",
    PATH: "/tmp/.mount_x:/tmp/.mount_x/usr/sbin:/usr/bin", LD_LIBRARY_PATH: "/tmp/.mount_x/usr/lib",
    GUILD_DOCTOR_TOKEN: "gld_secret", "BASH_FUNC_x%%": "() { :; }", WAYLAND_DISPLAY: "wayland-1",
  };
  const service = appImageService(env, ["--background"], 7);
  assert.deepEqual(service.env, { GUILD_DOCTOR_SERVICE: "1", HOME: "/home/ada", PATH: "/usr/bin",
    GUILD_DOCTOR_TOKEN: "gld_secret", WAYLAND_DISPLAY: "wayland-1" });
  assert.ok(service.args.includes("--property=KillMode=mixed"));
  assert.ok(service.args.includes("--property=ExitType=cgroup"));
  assert.ok(service.args.includes("--setenv=GUILD_DOCTOR_TOKEN"));
  assert.doesNotMatch(service.args.join(" "), /gld_secret/);
  assert.deepEqual(service.args.slice(-3), ["--", "/home/ada/Guild Doctor.AppImage", "--background"]);
  assert.equal(appImageService({ ...env, ...service.env }, [], 7), null);
  assert.equal(appImageService({ HOME: "/home/ada" }, [], 7), null);
});
