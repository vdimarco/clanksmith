import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, Tray, shell } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyLocalFixes, createConnectServer, loadCredential, originOf, runChecks, saveCapacity, saveCredential, tokenOk, CONNECT_PORT } from "clanksmith-guild-doctor";
import { TRAY_COLORS, circlePng } from "./icon.js";
import { linuxDesktopFile, stripAppImageLibraryPath } from "./linux-desktop.js";

const INTERVAL_MS = 15 * 60 * 1000;
const PORT = CONNECT_PORT;
const PROTOCOL = "clanksmith-guild-doctor";
const home = homedir();
const here = dirname(fileURLToPath(import.meta.url));
const selfTest = process.argv.includes("--doctor-self-test");
const windowTest = process.argv.includes("--doctor-window-test");

if (process.platform === "linux") {
  // Wayland and X11. Chromium picks the session instead of defaulting to X11.
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
}
if (selfTest || windowTest) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("ozone-platform", "headless");
}

let tray;
let windowRef;
let lastReport;
let listener;

const rank = { ok: 0, warn: 1, fail: 2 };

function credential() {
  return loadCredential(home) || { token: "", origin: "https://clanksmith.com" };
}

function worse(previous, next) {
  if (!previous) return next.checks.some((row) => row.status !== "ok");
  return next.checks.some((row) => {
    const old = previous.checks.find((item) => item.id === row.id);
    return rank[row.status] > rank[old?.status || "ok"];
  });
}

function notify(report) {
  if (!Notification.isSupported()) return;
  const broken = report.checks.filter((row) => row.status !== "ok").map((row) => row.title);
  if (!broken.length) return;
  try {
    new Notification({ title: "Guild Doctor", body: "Needs attention: " + broken.join(", ") + "." }).show();
  } catch {
    // A missing notification daemon still leaves the tray icon on the new color.
  }
}

function trayImage(status) {
  const image = nativeImage.createFromBuffer(circlePng(16, TRAY_COLORS[status] || TRAY_COLORS.fail));
  image.setTemplateImage(false);
  return image;
}

async function check() {
  const saved = credential();
  const previous = lastReport;
  const report = await runChecks({ token: saved.token, origin: saved.origin, home });
  const broke = worse(previous, report);
  lastReport = report;
  tray?.setImage(trayImage(report.worst));
  tray?.setToolTip("Guild Doctor: " + report.worst);
  windowRef?.webContents.send("guild-doctor:report", report);
  if (broke) notify(report);
  return report;
}

function registerLinuxScheme() {
  if (process.platform !== "linux" || !process.env.APPIMAGE) return;
  try {
    const dir = join(home, ".local", "share", "applications");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "guild-doctor.desktop"), linuxDesktopFile(process.env.APPIMAGE));
    spawn("xdg-mime", ["default", "guild-doctor.desktop", "x-scheme-handler/clanksmith-guild-doctor"], { stdio: "ignore" });
  } catch {
    // The page can still use the connect command when the desktop file cannot be written.
  }
}

async function openGuild(url) {
  if (process.platform === "linux" && process.env.APPDIR) {
    const previous = process.env.LD_LIBRARY_PATH || "";
    process.env.LD_LIBRARY_PATH = stripAppImageLibraryPath(previous, process.env.APPDIR);
    try { return await shell.openExternal(url); }
    finally { process.env.LD_LIBRARY_PATH = previous; }
  }
  return shell.openExternal(url);
}

function startLoopback() {
  createConnectServer({
    home,
    port: PORT,
    signedIn: () => lastReport?.checks?.find((row) => row.id === "sign-in")?.status === "ok",
    onSaved: () => { check().catch(() => {}); },
  }).then((started) => {
    listener = started;
  }).catch(() => {
    console.error("Guild Doctor could not listen on 127.0.0.1:" + PORT + ".");
  });
}

function showWindow() {
  if (windowRef && !windowRef.isDestroyed()) {
    windowRef.show();
    windowRef.focus();
    return;
  }
  windowRef = new BrowserWindow({
    width: 480,
    height: 760,
    show: true,
    autoHideMenuBar: true,
    title: "Guild Doctor",
    backgroundColor: "#f4f1ea",
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  windowRef.loadFile(join(here, "index.html"));
  windowRef.on("close", (event) => {
    if (!app.isQuitting && tray) {
      event.preventDefault();
      windowRef.hide();
    }
  });
}

function acceptLink(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== PROTOCOL + ":") return;
    const token = new URLSearchParams(parsed.hash.replace(/^#/, "")).get("token") || parsed.searchParams.get("token") || "";
    if (!tokenOk(token)) return;
    saveCredential(home, { token, origin: "https://clanksmith.com" });
    check().catch(() => {});
    showWindow();
  } catch { /* ignore a malformed deep link */ }
}

function queuedLink() {
  const fromArgv = process.argv.find((arg) => arg.startsWith(PROTOCOL + ":"));
  if (fromArgv) acceptLink(fromArgv);
}

function startTray() {
  try {
    tray = new Tray(trayImage("warn"));
  } catch (error) {
    console.error("Guild Doctor could not create a tray icon. The window will stay open.");
    return;
  }
  tray.setToolTip("Guild Doctor");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Guild Doctor", click: showWindow },
    { label: "Check again", click: () => check().catch(() => {}) },
    { type: "separator" },
    { label: "Quit", click: () => { app.isQuitting = true; app.quit(); } },
  ]));
  tray.on("click", showWindow);
}

if (selfTest) {
  app.whenReady().then(() => {
    console.log("guild-doctor-ready");
    app.exit(0);
  });
} else if (windowTest) {
  app.whenReady().then(async () => {
    const win = new BrowserWindow({
      show: true,
      width: 480,
      height: 760,
      webPreferences: {
        preload: join(here, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    await win.loadFile(join(here, "index.html"));
    const kind = await win.webContents.executeJavaScript("typeof window.guildDoctor");
    console.log("guild-doctor-preload " + kind);
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (process.env.GUILD_DOCTOR_SHOT) {
      const image = await win.webContents.capturePage();
      writeFileSync(process.env.GUILD_DOCTOR_SHOT, image.toPNG());
    }
    app.exit(kind === "object" ? 0 : 1);
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const link = argv.find((arg) => arg.startsWith(PROTOCOL + ":"));
    if (link) acceptLink(link);
    showWindow();
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    acceptLink(url);
  });
  if (!process.env.APPIMAGE) {
    if (process.defaultApp) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]]);
    else app.setAsDefaultProtocolClient(PROTOCOL);
  }

  app.whenReady().then(() => {
    registerLinuxScheme();
    startTray();
    startLoopback();
    showWindow();
    queuedLink();
    check().catch(() => {});
    setInterval(() => check().catch(() => {}), INTERVAL_MS);
  });
}

ipcMain.handle("guild-doctor:check", () => check());
ipcMain.handle("guild-doctor:fix", async () => {
  const saved = credential();
  if (!saved.token) return { ok: false, error: "Sign in first." };
  const fixes = applyLocalFixes({ home, token: saved.token, origin: saved.origin });
  const report = await check();
  return { ok: true, report, fixes };
});
ipcMain.handle("guild-doctor:capacity", async (_event, value) => {
  const saved = credential();
  if (!saved.token) return { ok: false, error: "Sign in first." };
  try {
    const result = await saveCapacity({
      token: saved.token,
      origin: saved.origin,
      maxConcurrent: Number(value?.maxConcurrent),
      hoursPerWeek: Number(value?.hoursPerWeek),
    });
    const report = await check();
    return { ...result, report };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not save capacity." };
  }
});
ipcMain.handle("guild-doctor:sign-in", () => {
  const saved = credential();
  return openGuild(originOf(saved.origin) + "/guild/doctor/connect");
});

app.on("window-all-closed", () => {
  // The tray keeps the process up. With no tray, closing the window quits.
  if (!tray) app.quit();
});
