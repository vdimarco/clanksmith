const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("guildDoctor", {
  check: () => ipcRenderer.invoke("guild-doctor:check"),
  fix: () => ipcRenderer.invoke("guild-doctor:fix"),
  signIn: () => ipcRenderer.invoke("guild-doctor:sign-in"),
  saveCapacity: (value) => ipcRenderer.invoke("guild-doctor:capacity", value),
  onReport: (listener) => {
    const wrapped = (_event, report) => listener(report);
    ipcRenderer.on("guild-doctor:report", wrapped);
  },
});
