import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { linuxDesktopFile, stripAppImageLibraryPath } from "../src/linux-desktop.js";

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
