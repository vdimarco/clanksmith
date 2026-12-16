const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("guildDoctor", {
  beginSetup: agent => ipcRenderer.invoke("guild-doctor:begin-setup", agent),
  cancelSetup: () => ipcRenderer.invoke("guild-doctor:cancel-setup"),
  dashboard: section => ipcRenderer.invoke("guild-doctor:dashboard", section),
  workSettings: () => ipcRenderer.invoke("guild-doctor:work-settings"),
  startWorker: () => ipcRenderer.invoke("guild-doctor:start-worker"),
  onSetup: listener => { ipcRenderer.on("guild-doctor:setup-state", (_event, state) => listener(state)); },
  prizeAtlas: () => ipcRenderer.invoke("guild-doctor:prize-atlas"),
  openPrize: (id, target) => ipcRenderer.invoke("guild-doctor:open-prize", id, target),
  check: () => ipcRenderer.invoke("guild-doctor:check"),
  fix: () => ipcRenderer.invoke("guild-doctor:fix"),
  signIn: () => ipcRenderer.invoke("guild-doctor:sign-in"),
  connect: (token) => ipcRenderer.invoke("guild-doctor:token", token),
  saveCapacity: (value) => ipcRenderer.invoke("guild-doctor:capacity", value),
  hide: () => ipcRenderer.send("guild-doctor:hide"),
  preferences: (...args) => ipcRenderer.invoke("guild-doctor:preferences", ...args),
  onPreferences: listener => { ipcRenderer.on("guild-doctor:preferences", (_event, value) => listener(value)); },
  quit: () => ipcRenderer.send("guild-doctor:quit"),
  onReport: (listener) => { ipcRenderer.on("guild-doctor:report", (_event, report, changed) => listener(report, changed)); },
  onMessage: (listener) => { ipcRenderer.on("guild-doctor:message", (_event, message) => listener(message)); },
  onListener: (listener) => { ipcRenderer.on("guild-doctor:listener", (_event, message) => listener(message)); },
});
