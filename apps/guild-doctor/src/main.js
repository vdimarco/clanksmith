import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, Tray, shell } from "electron";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyLocalFixes, loadCredential, runChecks, saveCapacity, saveCredential } from "clanksmith-guild-doctor";
import { TRAY_COLORS, circlePng } from "./icon.js";

const INTERVAL_MS = 15 * 60 * 1000;
const PORT = 47321;
const PROTOCOL = "clanksmith-guild-doctor";
const home = homedir();
const here = dirname(fileURLToPath(import.meta.url));
const selfTest = process.argv.includes("--doctor-self-test");

if (process.platform === "linux") {
  // Wayland and X11. Chromium picks the session instead of defaulting to X11.
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
}
if (selfTest) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch("ozone-platform", "headless");
}

let tray;
let windowRef;
let lastReport;
let server;

const rank = { ok: 0, warn: 1, fail: 2 };

function originOf(value) {
  try {
    const url = new URL(value || "https://clanksmith.com");
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) return url.origin;
  } catch { /* use the public Guild */ }
  return "https://clanksmith.com";
}

function tokenOk(value) {
  return /^gld_[A-Za-z0-9_-]{20,120}$/.test(String(value || ""));
}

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

function allowOrigin(origin) {
  if (!origin) return "";
  try {
    const url = new URL(origin);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.origin === "https://clanksmith.com" || url.origin === "https://www.clanksmith.com") return url.origin;
    if (url.protocol === "http:" && local) return url.origin;
  } catch { /* reject */ }
  return "";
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

function startLoopback() {
  server = createServer((req, res) => {
    const origin = allowOrigin(req.headers.origin || "");
    const headers = {
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-allow-private-network": "true",
      vary: "origin",
    };
    if (origin) headers["access-control-allow-origin"] = origin;
    if (req.method === "OPTIONS") {
      res.writeHead(204, headers);
      res.end();
      return;
    }
    if (req.url === "/status" && req.method === "GET") {
      const signedIn = lastReport?.checks?.find((row) => row.id === "sign-in")?.status === "ok";
      res.writeHead(200, { ...headers, "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, signedIn, checkedAt: Date.now() }));
      return;
    }
    if (req.url === "/connect" && req.method === "POST") {
      if (!origin) {
        res.writeHead(403, headers);
        res.end(JSON.stringify({ ok: false }));
        return;
      }
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = {}; }
        if (!tokenOk(body.token)) {
          res.writeHead(400, { ...headers, "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false }));
          return;
        }
        saveCredential(home, { token: body.token, origin: originOf(body.origin) });
        res.writeHead(200, { ...headers, "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        check().catch(() => {});
      });
      return;
    }
    res.writeHead(404, headers);
    res.end();
  });
  server.listen(PORT, "127.0.0.1");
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
      preload: join(here, "preload.js"),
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
  if (process.defaultApp) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]]);
  else app.setAsDefaultProtocolClient(PROTOCOL);

  app.whenReady().then(() => {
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
  if (saved.token) applyLocalFixes({ home, token: saved.token, origin: saved.origin });
  return check();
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
  shell.openExternal(originOf(saved.origin) + "/guild/doctor/connect");
});

app.on("window-all-closed", () => {
  // The tray keeps the process up. With no tray, closing the window quits.
  if (!tray) app.quit();
});
