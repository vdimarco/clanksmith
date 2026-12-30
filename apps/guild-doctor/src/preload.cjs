const { contextBridge, ipcRenderer } = require("electron");

// Pin each start to the account whose board is on screen. The main process
// may have switched accounts while a new report is still in transit.
let displayedAccount;
contextBridge.exposeInMainWorld("guildDoctor", {
  beginSetup: agent => ipcRenderer.invoke("guild-doctor:begin-setup", agent),
  cancelSetup: () => ipcRenderer.invoke("guild-doctor:cancel-setup"),
  jobs: () => ipcRenderer.invoke("guild-doctor:jobs"),
  startJob: (id, mode) => ipcRenderer.invoke("guild-doctor:start-job", id, mode, displayedAccount),
  openJob: (kind, id) => ipcRenderer.invoke("guild-doctor:open-job", kind, id),
  dashboard: section => ipcRenderer.invoke("guild-doctor:dashboard", section),
  latestRelease: () => ipcRenderer.invoke("guild-doctor:latest-release"),
  workSettings: () => ipcRenderer.invoke("guild-doctor:work-settings"),
  startWorker: () => ipcRenderer.invoke("guild-doctor:start-worker"),
  onSetup: listener => { ipcRenderer.on("guild-doctor:setup-state", (_event, state) => listener(state)); },
  prizeAtlas: () => ipcRenderer.invoke("guild-doctor:prize-atlas"),
  openPrize: (id, target) => ipcRenderer.invoke("guild-doctor:open-prize", id, target),
  check: () => ipcRenderer.invoke("guild-doctor:check"),
  agents: () => ipcRenderer.invoke("guild-doctor:agents"),
  reviewAgents: () => ipcRenderer.invoke("guild-doctor:review-agents"),
  connectAgents: ids => ipcRenderer.invoke("guild-doctor:connect-agents", ids),
  disconnectAgent: id => ipcRenderer.invoke("guild-doctor:disconnect-agent", id),
  connectGrokBot: () => ipcRenderer.invoke("guild-doctor:connect-grok-bot"),
  agentSteps: () => ipcRenderer.invoke("guild-doctor:agent-steps"),
  signIn: () => ipcRenderer.invoke("guild-doctor:sign-in"),
  connect: (token) => ipcRenderer.invoke("guild-doctor:token", token),
  saveCapacity: (value) => ipcRenderer.invoke("guild-doctor:capacity", value),
  hide: () => ipcRenderer.send("guild-doctor:hide"),
  preferences: (...args) => ipcRenderer.invoke("guild-doctor:preferences", ...args),
  onPreferences: listener => { ipcRenderer.on("guild-doctor:preferences", (_event, value) => listener(value)); },
  quit: () => ipcRenderer.send("guild-doctor:quit"),
  onReport: (listener) => { ipcRenderer.on("guild-doctor:report", (_event, report, changed) => {
    displayedAccount = report?.accountId;
    listener(report, changed);
  }); },
  onMessage: (listener) => { ipcRenderer.on("guild-doctor:message", (_event, message) => listener(message)); },
  onListener: (listener) => { ipcRenderer.on("guild-doctor:listener", (_event, message) => listener(message)); },
});
