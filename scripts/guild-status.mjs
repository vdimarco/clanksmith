// One log line per idle state. Assigned work clears the key so the next wait is visible again.
export function waitingNotice(previous, next) {
  const state = next?.state || "";
  const working = state === "assigned" || state === "revision" || state === "awaiting_pair";
  if (working) return { key: "", line: "" };
  const reason = typeof next?.reason === "string" ? next.reason : "";
  const key = state + (reason ? ":" + reason : "");
  if (!state || key === previous) return { key, line: "" };
  const label = reason ? state + " (" + reason + ")" : state;
  const message = typeof next?.message === "string" && next.message ? " " + next.message : "";
  return { key, line: "Worker waiting: " + label + "." + message };
}
