import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, Tray, shell, powerMonitor } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { execFile, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as doctor from "clanksmith-guild-doctor";
import { TRAY_COLORS, circlePng } from "./icon.js";
import { appImageService, hasLinuxDisplay, linuxDesktopFile, stripAppImageLibraryPath } from "./linux-desktop.js";
import { createSetup } from "./setup.js";
import * as worker from "./auto-worker.js";
import { launchRegularWorker, regularWorkerStatus } from "./regular-worker.js";
import { createLoginStart } from "./login-start.js";
import { createPreferences } from "./preferences.js";
import { planUrl, readPrizeAtlas } from "./prize-atlas.js";
import { createJobStarter, jobDestination, readJobs } from "./jobs.js";
import { createSession } from "./session.js";
import { grokBotLink, scanAgents } from "./agents.js";

// Node drops a connection attempt after 250 ms when a site has both IPv4 and
// IPv6 addresses. One slow packet then looks like an outage.
setDefaultAutoSelectFamilyAttemptTimeout(5000);

const INTERVAL_MS = 15 * 60 * 1000;
const PROTOCOL = "clanksmith-guild-doctor";
const here = dirname(fileURLToPath(import.meta.url));
const selfTest = process.argv.includes("--doctor-self-test");
const windowTest = process.argv.includes("--doctor-window-test");
const home = windowTest ? join(app.getPath("temp"), "guild-doctor-window-" + process.pid) : homedir();

// Without a screen, Chromium hangs and then crashes. Exit before it starts.
if (process.platform === "linux" && !hasLinuxDisplay(process.env)) {
  console.error("Guild Doctor needs a graphical desktop session. In a terminal, run npx clanksmith-guild-doctor instead.");
  process.exit(1);
}
if (process.platform === "linux" && !selfTest && !windowTest) {
  const service = appImageService(process.env, process.argv.slice(1), process.pid);
  // Without systemd this fails, and the app carries on in this process.
  if (service && spawnSync(service.command, service.args, { env: service.env, stdio: "ignore", timeout: 5000 }).status === 0) process.exit(0);
}
if (process.platform === "linux") app.commandLine.appendSwitch("ozone-platform-hint", "auto");
// Some Linux drivers crash the GPU process at launch. This small window does not need it.
if (process.platform === "linux" || selfTest || windowTest) app.disableHardwareAcceleration();

const login = createLoginStart(app, { packaged: app.isPackaged && !windowTest });
const preferences = createPreferences(windowTest ? home : app.getPath("userData"));
let rendererLoaded = false;
let lastReport;
let alertBaseline;
let lastPhase;
let traySummary;
let scheduled;
let tray;
let windowRef;
let listener;
let quitting = false;
let loopbackIssue = "";
let feedback = "";
let queuedUrl = process.argv.find(arg => arg.startsWith(PROTOCOL + ":"));
const rank = { ok: 0, warn: 1, fail: 2 };

function send(channel, ...args) {
  if (rendererLoaded && windowRef && !windowRef.isDestroyed()) windowRef.webContents.send("guild-doctor:" + channel, ...args);
}

function message(text) {
  feedback = text;
  send("message", text);
}

function notify(previous, report) {
  if (!previous || !preferences.alerts() || !Notification.isSupported()) return;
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
  publish(report, _previous, changed) {
    if (changed) clearResume();
    lastReport = report;
    setup.checkAccount(changed);
    updateTray();
    scheduleCheck(report.connectionInterrupted ? 60000 : INTERVAL_MS);
    send("report", report, changed);
    // An outage makes every check look worse. The tray shows it, and the next
    // completed check is compared with the last one before the outage.
    if (changed) alertBaseline = undefined;
    if (!windowTest && !report.connectionInterrupted) {
      notify(alertBaseline, report);
      alertBaseline = report;
    }
  },
});

const setup = createSetup({
  home, regularWorkerStatus, launchRegularWorker, shouldResume: preferences.shouldResume, connectPage: doctor.connectPage, refresh: backgroundCheck,
  worker: windowTest ? {
    detectAgents: async () => ["codex", "claude"],
    prepareWorker: async () => ({ connection: "gwc_" + "0".repeat(56) + "abcd1234" }),
  } : worker,
  openGuild: windowTest ? async () => {} : openGuild,
  account() {
    return { accountId: session.workerAccountId(), interrupted: !session.signedIn(), origin: doctor.originOf(session.credential().origin) };
  },
  publish(state) {
    if (state.phase === "starting" && feedback) message("");
    send("setup-state", state);
    updateTray();
    if (state.pairingStatus === "unavailable") scheduleCheck(60000);
    const previousPhase = lastPhase;
    lastPhase = state.phase;
    if (state.phase === "error" && previousPhase !== "error" && !quitting && !windowTest && preferences.alerts() && Notification.isSupported()) {
      try { new Notification({ title: "Guild Doctor", body: "Your worker needs attention. Open Guild Doctor to review it." }).show(); }
      catch { /* The tray also indicates the error. */ }
    }
  },
});

function identity() {
  const state = setup.snapshot();
  return {
    accountId: session.status().accountId, origin: doctor.originOf(session.credential().origin),
    agent: state.agent || state.paired, running: state.regular && state.phase === "running",
  };
}

function settings() {
  const who = identity();
  return {
    version: app.getVersion(), login: login.read(), alerts: preferences.alerts(),
    resume: preferences.shouldResume(who), canResume: Boolean(who.accountId && who.running),
  };
}

function clearResume() {
  try { preferences.setResume(false); }
  catch { message("Could not save the change to automatic resume. Check your file permissions before reopening Doctor."); }
}

function stop() {
  clearResume();
  send("preferences", settings());
  return setup.cancel();
}

function scheduleCheck(delay) {
  if (windowTest || quitting) return;
  clearTimeout(scheduled);
  scheduled = setTimeout(backgroundCheck, delay);
}

function backgroundCheck() {
  if (quitting) return;
  session.check().catch(() => {
    message("The checks did not finish. Retrying in one minute.");
    scheduleCheck(60000);
  });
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
  } catch {
    loopbackIssue = "Browser sign-in is unavailable on port " + doctor.CONNECT_PORT + ". Close any other Guild Doctor session and reopen this app, or enter your existing token below.";
    send("listener", loopbackIssue);
  } finally { await setup.detect(); }
}

// On Linux Electron can construct a Tray even when the desktop has no tray
// host. Check the watcher on close so the app never hides into an absent tray.
function closeWindow(event) {
  if (quitting || windowTest) return;
  event.preventDefault();
  hideWindow();
}

function minimizeWindow() {
  if (!windowRef || windowRef.isDestroyed()) return;
  if (!windowRef.isVisible()) windowRef.showInactive();
  windowRef.minimize();
}

function hideWindow() {
  if (!tray) return minimizeWindow();
  if (process.platform !== "linux") {
    windowRef.hide();
    return;
  }
  execFile("gdbus", ["call", "--session", "--dest", "org.freedesktop.DBus",
    "--object-path", "/org/freedesktop/DBus", "--method", "org.freedesktop.DBus.NameHasOwner",
    "org.kde.StatusNotifierWatcher"], { timeout: 1200 }, (error, out) => {
    if (quitting || !windowRef || windowRef.isDestroyed()) return;
    if (!error && /\btrue\b/.test(out)) windowRef.hide();
    else minimizeWindow();
  });
}

function showWindow(visible = true) {
  if (windowRef && !windowRef.isDestroyed()) {
    if (windowRef.isMinimized()) windowRef.restore();
    windowRef.show();
    windowRef.focus();
    return windowRef;
  }
  const win = windowRef = new BrowserWindow({
    width: 910,
    height: 790,
    minWidth: 384,
    minHeight: 460,
    icon: join(here, "mascot.png"),
    show: visible && !windowTest,
    autoHideMenuBar: true,
    title: "Guild Doctor",
    backgroundColor: "#f6f7f5",
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  rendererLoaded = false;
  win.on("close", closeWindow);
  win.on("closed", () => { windowRef = undefined; });
  win.webContents.on("did-finish-load", () => {
    rendererLoaded = true;
    send("setup-state", setup.snapshot());
    if (lastReport) send("report", lastReport, false);
    send("preferences", settings());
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

function updateTray() {
  if (!tray) return;
  const state = setup.snapshot();
  const issue = state.phase === "error" || state.activity === "retrying" || lastReport?.connectionInterrupted;
  const tone = state.phase === "error" ? "fail" : issue ? "warn" : lastReport?.worst || "warn";
  const line = state.phase === "error" ? "Worker needs attention"
    : issue ? "Reconnecting"
    : state.phase === "stopping" ? "Stopping worker"
    : state.regular ? ({
      limited: "Agent usage limit reached", paused: "New jobs paused", drafting: "Writing a draft", benchmark: "Running a 3-SAT benchmark",
    }[state.activity] || "Worker running")
    : state.busy ? "Practice setup in progress"
    : state.paired ? "Local worker stopped"
    : lastReport?.capacity?.online ? "Monitoring the Guild" : "Open to check your setup";
  const key = [tone, line, state.regular, state.busy].join("/");
  if (traySummary === key) return;
  traySummary = key;
  tray.setImage(trayImage(tone));
  tray.setToolTip("Guild Doctor · " + line);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: line, enabled: false },
    { type: "separator" },
    { label: "Open Guild Doctor", click: showWindow },
    { label: "Check now", click: backgroundCheck },
    ...(state.busy ? [{ label: state.regular ? "Stop worker" : "Cancel setup", enabled: state.phase !== "stopping", click: stop }] : []),
    { type: "separator" },
    { label: "Quit Guild Doctor", click: () => app.quit() },
  ]));
}

function startTray() {
  try {
    tray = new Tray(trayImage("warn"));
    updateTray();
    tray.on("click", showWindow);
  } catch {
    tray?.destroy();
    tray = undefined;
  }
}

// The board is separate from the Guild session. The renderer can select a
// project, but only the main process can resolve an allowed local destination.
const localPrizes = () => readPrizeAtlas(windowTest ? { request: async () => Response.json({
  revision: 1, custom: [], entries: { "rule30-periodicity": { saved: true, goal: "Test goal",
    next: "Check the next case.", summary: "Local fixture", milestones: [{ text: "One step", done: false }] } },
}) } : undefined);
ipcMain.handle("guild-doctor:prize-atlas", localPrizes);
ipcMain.handle("guild-doctor:open-prize", async (_event, id, target) => {
  const url = target === "plan" ? planUrl(id) : target === "report"
    ? (await localPrizes()).projects.find(project => project.id === id)?.report : "";
  if (!url) return false;
  if (!windowTest) await openGuild(url);
  return true;
});
ipcMain.handle("guild-doctor:begin-setup", (_event, agent) => setup.begin(agent));
ipcMain.handle("guild-doctor:cancel-setup", stop);
ipcMain.on("guild-doctor:hide", hideWindow);
ipcMain.handle("guild-doctor:preferences", (_event, key, enabled) => {
  if (key === "login") return { ...settings(), login: login.set(enabled) };
  if (key === "alerts") preferences.setAlerts(enabled);
  else if (key === "resume") preferences.setResume(enabled, identity());
  else if (key !== undefined) throw new Error("Unknown preference.");
  return settings();
});
ipcMain.handle("guild-doctor:start-worker", () => setup.startWorker());
ipcMain.handle("guild-doctor:latest-release", async () => {
  if (!windowTest) await openGuild("https://github.com/vdimarco/clanksmith/releases/latest");
  return true;
});
const startJob = createJobStarter(session);
ipcMain.handle("guild-doctor:jobs", async () => {
  const report = lastReport;
  const board = await readJobs({ session, report, parse: doctor.desktopJobBoard }).catch(() => undefined);
  // Listings can change between health checks. Authorize against the same
  // board as the renderer, without upgrading a legacy response.
  if (board && report?.jobBoard && report === lastReport) lastReport = { ...report, jobBoard: board };
  return board;
});
ipcMain.handle("guild-doctor:start-job", (event, id, mode, accountId) => {
  if (event.sender !== windowRef?.webContents || event.senderFrame !== event.sender.mainFrame)
    return { ok: false, code: "invalid_request", error: "Open the job again in Overview." };
  return startJob(lastReport, id, mode, accountId);
});
ipcMain.handle("guild-doctor:open-job", async (_event, kind, id) => {
  if (!session.signedIn()) return false;
  const url = jobDestination(session.credential().origin, kind, id);
  if (!url) return false;
  if (!windowTest) await openGuild(url);
  return true;
});
ipcMain.handle("guild-doctor:dashboard", async (_event, section) => {
  const origin = doctor.originOf(session.credential().origin);
  if (!worker.approvedOrigin(origin) || !["overview", "prizes", "drafts"].includes(section)) throw new Error("Invalid dashboard destination.");
  const url = origin + "/guild/dashboard" + (section === "overview" ? "" : "#" + section);
  if (!windowTest) await openGuild(url);
  return true;
});
ipcMain.handle("guild-doctor:work-settings", async () => {
  const origin = doctor.originOf(session.credential().origin);
  if (!session.signedIn() || !worker.approvedOrigin(origin)) throw new Error("Check your Guild sign-in.");
  await openGuild(origin + "/guild#capacity");
});
ipcMain.handle("guild-doctor:check", () => session.check().catch(error => {
  scheduleCheck(60000);
  throw error;
}));
// Scan only. Nothing is connected until the member selects an agent and confirms.
async function localAgents() {
  const connections = doctor.agentConnections({ home, ...session.credential() });
  const agents = windowTest ? [
    { id: "cursor", label: "Cursor", signedIn: null, plan: "", connected: false, state: "missing", reason: "", drafts: false },
    { id: "codex", label: "Codex", signedIn: true, plan: "Pro", connected: true, state: "correct", reason: "", drafts: true },
    { id: "grok-bot", label: "Grok Bot", signedIn: null, plan: "", state: "in-app", reason: "", drafts: false },
  ] : await scanAgents({ home, connections });
  const reviewed = preferences.reviewedAgents();
  return { agents, isNew: agents.some(agent => agent.state !== "correct" && !reviewed.includes(agent.id)) };
}
ipcMain.handle("guild-doctor:agents", localAgents);
ipcMain.handle("guild-doctor:review-agents", async () => {
  preferences.reviewAgents((await localAgents()).agents.map(agent => agent.id));
  return localAgents();
});
ipcMain.handle("guild-doctor:connect-agents", async (_event, ids) => {
  const { agents } = await localAgents();
  const allowed = agents.filter(agent => ["missing", "wrong"].includes(agent.state)).map(agent => agent.id);
  if (!Array.isArray(ids) || !ids.every(id => allowed.includes(id))) return { ok: false, error: "Check the agent list and try again." };
  return session.connectAgents(ids);
});
ipcMain.handle("guild-doctor:disconnect-agent", async (_event, id) => {
  const { agents } = await localAgents();
  if (!agents.some(agent => agent.connected && agent.id === id)) return { ok: false, error: "Check the agent list and try again." };
  if (windowTest) return { ok: true };
  const result = session.disconnectAgent(id);
  // The member made this change, so the next check must not raise an alert about it.
  if (result.ok) alertBaseline = undefined;
  return result;
});
ipcMain.handle("guild-doctor:connect-grok-bot", async () => {
  const origin = doctor.originOf(session.credential().origin);
  if (!worker.approvedOrigin(origin)) throw new Error("Check your Guild sign-in.");
  if (!windowTest) await openGuild(grokBotLink(origin));
  return true;
});
ipcMain.handle("guild-doctor:agent-steps", async () => {
  const origin = doctor.originOf(session.credential().origin);
  if (!worker.approvedOrigin(origin)) throw new Error("Check your Guild sign-in.");
  if (!windowTest) await openGuild(origin + "/guild#agent-tools");
  return true;
});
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
  clearTimeout(scheduled);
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
        // An IPC reply can arrive before its separate report or setup event.
        const rendered = async (predicate, label) => {
          const deadline = Date.now() + 2000;
          while (!predicate()) {
            if (Date.now() >= deadline) throw new Error("Timed out waiting for " + label);
            await new Promise(resolve => setTimeout(resolve, 10));
          }
        };
        const report = await window.guildDoctor.check();
        await rendered(() => document.querySelectorAll("#checks li").length === report.checks.length, "health checks");
        const checks = document.querySelectorAll("#checks li");
        const pass = report.checks.length > 0 && !document.getElementById("welcome").hidden;
        const visible = id => !document.getElementById(id).hidden;
        if (!visible("setup") || !visible("codex") || !visible("claude")) return false;
        document.querySelector("nav [data-view=prizes]").click();
        await prizeView.refresh();
        const task = document.querySelector("#prize-projects .primary");
        if (!visible("prizes") || !task || visible("overview")) return false;
        task.click();
        const review = document.getElementById("prize-review");
        if (!review.open || !review.textContent.includes("Check the next case.")) return false;
        document.getElementById("prize-mark").click();
        if (review.open || !document.querySelector("#prize-projects .reviewed")) return false;
        document.querySelector("#prize-projects .primary").click();
        document.getElementById("prize-mark").click();
        if (document.querySelector("#prize-projects .reviewed")) return false;
        if (await window.guildDoctor.openPrize("other", "plan")) return false;
        if (!await window.guildDoctor.dashboard("prizes") || !await window.guildDoctor.dashboard("overview") ||
            !await window.guildDoctor.dashboard("drafts")) return false;
        if (await window.guildDoctor.dashboard("other").then(() => true, () => false)) return false;
        document.querySelector("nav [data-view=health]").click();
        if (!visible("health") || visible("overview")) return false;
        document.querySelector("nav [data-view=settings]").click();
        if (!visible("settings") || !document.getElementById("resume").disabled) return false;
        if (!visible("release") || !await window.guildDoctor.latestRelease()) return false;
        await openAgents();
        const choice = document.querySelector("#agent-list input");
        if (!document.getElementById("agents-dialog").open || document.querySelectorAll("#agent-list li").length !== 3 ||
            choice.checked || !document.getElementById("agents-connect").disabled) return false;
        if ((await window.guildDoctor.connectAgents(["other"])).ok || (await window.guildDoctor.connectAgents(["cursor"])).ok) return false;
        if ((await window.guildDoctor.disconnectAgent("cursor")).ok) return false;
        const disconnect = document.querySelectorAll("#agent-list .disconnect");
        // Clicking an agent's name must never disconnect it.
        if (disconnect.length !== 1 || disconnect[0].closest("label") || disconnect[0].disabled) return false;
        disconnect[0].click();
        await new Promise(resolve => setTimeout(resolve, 300));
        if (!document.getElementById("agents-feedback").textContent.startsWith("Disconnected. Restart Codex")) return false;
        const grokBot = document.querySelector("#agent-list [aria-label='Connect Grok Bot']");
        if (!grokBot || grokBot.disabled) return false;
        grokBot.click();
        await rendered(() => document.getElementById("agents-feedback").textContent.startsWith("Finish in Grok Bot"), "Grok Bot steps");
        document.getElementById("agents-dialog").close();
        document.querySelector("nav [data-view=overview]").click();
        const pairedReport = { ...report, accountLabel: "Demo", work: {
          workerPaired: true, railwayWorker: true, pairedState: "assigned", lastPairedWorkPoll: Date.now(), workLimit: 2,
        }, checks: report.checks.map(c => ({ ...c, status: "ok" })) };
        render(pairedReport, true);
        if (!visible("drafts-link") || !document.getElementById("drafts-account").textContent.includes("Demo")
            || !document.getElementById("worker-location").textContent.includes("Railway")
            || !document.getElementById("setup-hint").textContent.includes("assignment")) return false;
        // Exercise the same renderer used by a connected member, without
        // a live account, worker, or external browser.
        const open = ["Guide", "Test", "Layout", "Colors"].map((title, i) => ({
          title, id: "job-" + i, skills: i === 3 ? ["reviews"] : ["code"], payLine: "100 USD",
          workerReady: i !== 1, manualAllowed: true, blockedReason: i === 1 ? "Needs a checkout." : "",
        }));
        const active = [{ id: "demo", title: "Update labels", rework: true, expiresAt: Date.now() + 300000 }];
        render({ ...pairedReport, jobBoard: { active, open } }, true);
        const byId = id => document.getElementById(id);
        if (!visible("jobs") || !byId("active-jobs").textContent.includes("Revision requested") ||
            !document.querySelector("#active-jobs [data-soon=true]") || byId("open-total").textContent !== "4") return false;
        const filter = name => document.querySelector("#job-filters [data-filter=" + name + "]");
        filter("blocked").click();
        if (!byId("open-jobs").textContent.includes("Needs a checkout.") || byId("open-jobs").children.length !== 1) return false;
        filter("ready").click();
        if (byId("open-jobs").textContent.includes("Needs a checkout.") || byId("open-jobs").children.length !== 3) return false;
        filter("all").click();
        document.querySelector("#open-pager button:last-child").click();
        if (!byId("open-jobs").textContent.includes("Colors")) return false;
        byId("job-query").value = "CODE";
        byId("job-query").dispatchEvent(new Event("input"));
        if (byId("open-total").textContent !== "3" || byId("open-jobs").textContent.includes("Colors")) return false;
        render({ ...pairedReport, jobBoard: { active, open: [...open, { ...open[0], id: "extra", title: "New listing" }] } });
        byId("new-jobs").click();
        if (byId("open-total").textContent !== "1") return false;
        document.querySelector("#open-jobs button").click();
        if (!byId("job-dialog").open || byId("job-name").textContent !== "New listing") return false;
        render({ ...pairedReport, jobBoard: { active, open: null } }, true);
        if (byId("job-dialog").open || byId("job-name").textContent || byId("job-query").value ||
            !byId("open-note").textContent.includes("unavailable")) return false;
        const initialSetup = setup;
        for (const [activity, label] of [
          ["benchmark", "Started 3-SAT benchmark"], ["benchmarkSubmitted", "3-SAT result submitted"],
          ["pendingVerification", "Receipt awaiting verification"], ["receiptVerified", "Receipt verified"],
          ["submitted", "Draft submitted"],
        ]) {
          onSetup({ ...initialSetup, phase: "running", busy: true, regular: true, activity });
          if (!document.querySelector("#events li")?.textContent.includes(label)) return false;
        }
        onSetup(initialSetup);
        render(report, true);
        if (visible("jobs") || byId("active-jobs").textContent || visible("drafts-link") || document.getElementById("account-detail").textContent.includes("Demo")) return false;
        await window.guildDoctor.beginSetup("codex");
        await rendered(() => visible("cancel-setup") && visible("pairing-id"), "practice approval");
        if (!visible("cancel-setup") || !document.getElementById("pairing-id").textContent.endsWith("abcd1234")) return false;
        await window.guildDoctor.cancelSetup();
        await rendered(() => visible("codex") && visible("welcome"), "practice cancellation");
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
    else if (!argv.includes("--background")) showWindow();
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
    // Monitoring is independent of the window, including on background login.
    powerMonitor.on("resume", backgroundCheck);
    if (queuedUrl) acceptLink(queuedUrl);
    else if (login.isBackgroundLaunch()) {
      showWindow(false);
      hideWindow();
    } else showWindow();
    backgroundCheck();
  });
}
