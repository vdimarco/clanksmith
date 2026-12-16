import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, Tray, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as doctor from "clanksmith-guild-doctor";
import { TRAY_COLORS, circlePng } from "./icon.js";
import { linuxDesktopFile, stripAppImageLibraryPath } from "./linux-desktop.js";
import { createSetup } from "./setup.js";
import * as worker from "./auto-worker.js";
import { launchRegularWorker, regularWorkerStatus } from "./regular-worker.js";
import { createSession } from "./session.js";

const INTERVAL_MS = 15 * 60 * 1000;
const PROTOCOL = "clanksmith-guild-doctor";
const here = dirname(fileURLToPath(import.meta.url));
const selfTest = process.argv.includes("--doctor-self-test");
const windowTest = process.argv.includes("--doctor-window-test");
const home = windowTest ? join(app.getPath("temp"), "guild-doctor-window-" + process.pid) : homedir();

if (process.platform === "linux") app.commandLine.appendSwitch("ozone-platform-hint", "auto");
if (selfTest || windowTest) {
  app.disableHardwareAcceleration();
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    app.commandLine.appendSwitch("ozone-platform", "headless");
  }
}

let tray;
let windowRef;
let listener;
let quitting = false;
let loopbackIssue = "";
let feedback = "";
let queuedUrl = process.argv.find(arg => arg.startsWith(PROTOCOL + ":"));
const rank = { ok: 0, warn: 1, fail: 2 };

function send(channel, ...args) {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send("guild-doctor:" + channel, ...args);
}

function message(text) {
  feedback = text;
  send("message", text);
}

function notify(previous, report) {
  if (!previous || !Notification.isSupported()) return;
  const worse = report.checks.filter(row => {
    const old = previous.checks.find(item => item.id === row.id);
    return old && rank[row.status] > rank[old.status];
  });
  if (!worse.length) return;
  try {
    new Notification({ title: "Guild Doctor", body: "Needs attention: " + worse.map(row => row.title).join(", ") + "." }).show();
  } catch { /* The tray still shows the latest status. */ }
}

function trayImage(status) {
  const image = nativeImage.createFromBuffer(circlePng(16, TRAY_COLORS[status] || TRAY_COLORS.fail));
  image.setTemplateImage(false);
  return image;
}

const session = createSession({
  home, message,
  doctor: { ...doctor, runChecks: options => doctor.runChecks({ ...options, version: app.getVersion() }) },
  publish(report, previous, changed) {
    setup.checkAccount(changed);
    tray?.setImage(trayImage(report.worst));
    tray?.setToolTip("Guild Doctor: " + report.worst);
    send("report", report, changed);
    if (!windowTest) notify(previous, report);
  },
});

const setup = createSetup({
  home, regularWorkerStatus, launchRegularWorker, connectPage: doctor.connectPage, refresh: backgroundCheck,
  worker: windowTest ? {
    detectAgents: async () => ["codex", "claude"],
    prepareWorker: async () => ({ connection: "gwc_" + "0".repeat(56) + "abcd1234" }),
  } : worker,
  openGuild: windowTest ? async () => {} : openGuild,
  account() {
    return { accountId: session.status().accountId, origin: doctor.originOf(session.credential().origin) };
  },
  publish(state) {
    if (state.phase === "starting" && feedback) message("");
    send("setup-state", state);
  },
});

function backgroundCheck() {
  if (quitting) return;
  session.check().catch(() => message("The checks did not finish. Click Check again."));
}

function registerLinuxScheme() {
  if (process.platform !== "linux" || !process.env.APPIMAGE) return;
  try {
    const dir = join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), "applications");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "guild-doctor.desktop");
    const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
    const updated = linuxDesktopFile(process.env.APPIMAGE, previous, app.getVersion());
    if (previous !== updated) writeFileSync(file, updated);
    const child = spawn("xdg-mime", ["default", "guild-doctor.desktop", "x-scheme-handler/" + PROTOCOL], { stdio: "ignore" });
    child.on("error", () => console.warn("Could not register the Guild Doctor link handler."));
  } catch { /* Browser handoff still works with the app already open. */ }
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

async function startLoopback() {
  try {
    listener = await doctor.createConnectServer({
      home, port: doctor.CONNECT_PORT,
      signedIn: session.signedIn, status: session.status,
      verify: session.verify, onSaved: session.onSaved,
      pendingSetup: setup.pendingSetup, startSetup: setup.startSetup,
    });
    await setup.detect();
  } catch {
    loopbackIssue = "Browser sign-in is unavailable on port " + doctor.CONNECT_PORT + ". Close any other Guild Doctor session and reopen this app, or enter your existing token below.";
    send("listener", loopbackIssue);
  }
}

// On Linux Electron can construct a Tray even when the desktop has no tray
// host. Check the watcher on close so the app never hides into an absent tray.
function closeWindow(event) {
  if (quitting || !tray) return;
  event.preventDefault();
  if (process.platform !== "linux") {
    windowRef.hide();
    return;
  }
  execFile("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus",
    "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner",
    "org.kde.StatusNotifierWatcher"], { timeout: 1200 }, (error, out) => {
    if (quitting || !windowRef || windowRef.isDestroyed()) return;
    if (!error && /\btrue\b/.test(out)) windowRef.hide();
    else app.quit();
  });
}

function showWindow() {
  if (windowRef && !windowRef.isDestroyed()) {
    windowRef.show();
    windowRef.focus();
    return windowRef;
  }
  const win = windowRef = new BrowserWindow({
    width: 480,
    height: 760,
    show: !windowTest,
    autoHideMenuBar: true,
    title: "Guild Doctor",
    backgroundColor: "#f4f1ea",
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.on("close", closeWindow);
  win.on("closed", () => { windowRef = undefined; });
  win.webContents.on("did-finish-load", () => {
    send("setup-state", setup.snapshot());
    if (loopbackIssue) send("listener", loopbackIssue);
    if (feedback) send("message", feedback);
  });
  win.loadFile(join(here, "index.html")).catch(() => {
    console.error("Guild Doctor could not load its window.");
    app.exit(1);
  });
  return win;
}

function acceptLink(url) {
  if (!app.isReady()) { queuedUrl = url; return; }
  showWindow();
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== PROTOCOL + ":") return;
    const token = new URLSearchParams(parsed.hash.slice(1)).get("token") || parsed.searchParams.get("token");
    if (token) session.connect(token).catch(() => message("Could not complete sign-in. Please try again."));
  } catch { message("Open the Guild sign-in page and try again."); }
}

function startTray() {
  try {
    tray = new Tray(trayImage("warn"));
    tray.setToolTip("Guild Doctor");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Guild Doctor", click: showWindow },
      { label: "Check again", click: backgroundCheck },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]));
    tray.on("click", showWindow);
  } catch {
    tray?.destroy();
    tray = undefined;
  }
}

ipcMain.handle("guild-doctor:begin-setup", (_event, agent) => setup.begin(agent));
ipcMain.handle("guild-doctor:cancel-setup", () => setup.cancel());
ipcMain.handle("guild-doctor:start-worker", () => setup.startWorker());
ipcMain.handle("guild-doctor:work-settings", async () => {
  const origin = doctor.originOf(session.credential().origin);
  if (!session.signedIn() || !worker.approvedOrigin(origin)) throw new Error("Check your Guild sign-in.");
  await openGuild(origin + "/guild#capacity");
});
ipcMain.handle("guild-doctor:check", () => session.check());
ipcMain.handle("guild-doctor:fix", () => session.fix());
ipcMain.handle("guild-doctor:capacity", (_event, value) => session.saveCapacity(value));
ipcMain.handle("guild-doctor:token", (_event, token) => session.connect(token, doctor.originOf(session.credential().origin)));
ipcMain.handle("guild-doctor:sign-in", async () => {
  const url = doctor.connectPage(session.credential().origin);
  try {
    await openGuild(url);
    message("In your browser, sign in and select Connect Guild Doctor. Leave this window open.");
  } catch {
    message("Could not open the browser. Open " + url + " and select Connect Guild Doctor.");
  }
});
ipcMain.on("guild-doctor:quit", () => app.quit());
app.on("before-quit", event => {
  if (quitting) return;
  quitting = true;
  const stopping = setup.cancel();
  if (!stopping) return;
  // Allow the canceled practice run to release its assignment before exit.
  event.preventDefault();
  const timeout = setTimeout(() => app.quit(), 7000);
  stopping.catch(() => {}).finally(() => {
    clearTimeout(timeout);
    app.quit();
  });
});
app.on("will-quit", () => { listener?.close().catch(() => {}); });
app.on("window-all-closed", () => { if (!tray) app.quit(); });

if (selfTest) {
  app.whenReady().then(() => {
    console.log("guild-doctor-ready");
    app.exit(0);
  });
} else if (windowTest) {
  app.whenReady().then(async () => {
    await setup.detect();
    const win = showWindow();
    const kind = await win.webContents.executeJavaScript("typeof window.guildDoctor");
    console.log("guild-doctor-preload " + kind);
    if (kind !== "object") throw new Error("Missing Electron preload.");
    const ready = await win.webContents.executeJavaScript(`
      (async () => {
        const report = await window.guildDoctor.check();
        const checks = document.querySelectorAll("#checks li");
        const pass = report.checks.length > 0 && !document.getElementById("welcome").hidden;
        const visible = id => !document.getElementById(id).hidden;
        if (!visible("setup") || !visible("codex") || !visible("claude")) return false;
        await window.guildDoctor.beginSetup("codex");
        if (!visible("cancel-setup") || !document.getElementById("pairing-id").textContent.endsWith("abcd1234")) return false;
        await window.guildDoctor.cancelSetup();
        document.getElementById("again").click();
        return pass && checks.length === report.checks.length && visible("codex") && visible("welcome");
      })()
    `);
    if (!ready) throw new Error("Renderer did not display the checks.");
    console.log("guild-doctor-window ready");
    if (process.env.GUILD_DOCTOR_SHOT) {
      const image = await win.webContents.capturePage();
      writeFileSync(process.env.GUILD_DOCTOR_SHOT, image.toPNG());
    }
    app.exit(0);
  }).catch(error => {
    console.error(error);
    app.exit(1);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    const url = argv.find(arg => arg.startsWith(PROTOCOL + ":"));
    if (url) acceptLink(url);
    else showWindow();
  });
  app.on("activate", () => { if (app.isReady()) showWindow(); });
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
    if (queuedUrl) acceptLink(queuedUrl);
    // The renderer requests the initial check once its IPC listener is ready.
    setInterval(backgroundCheck, INTERVAL_MS);
  });
}
