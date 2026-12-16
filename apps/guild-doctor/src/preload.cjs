const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("guildDoctor", {
  check: () => ipcRenderer.invoke("guild-doctor:check"),
  fix: () => ipcRenderer.invoke("guild-doctor:fix"),
  signIn: () => ipcRenderer.invoke("guild-doctor:sign-in"),
  connect: (token) => ipcRenderer.invoke("guild-doctor:token", token),
  saveCapacity: (value) => ipcRenderer.invoke("guild-doctor:capacity", value),
  quit: () => ipcRenderer.send("guild-doctor:quit"),
  onReport: (listener) => { ipcRenderer.on("guild-doctor:report", (_event, report, changed) => listener(report, changed)); },
  onMessage: (listener) => { ipcRenderer.on("guild-doctor:message", (_event, message) => listener(message)); },
  onListener: (listener) => { ipcRenderer.on("guild-doctor:listener", (_event, message) => listener(message)); },
});
