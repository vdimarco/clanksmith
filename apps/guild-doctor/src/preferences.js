import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function scope({ accountId, origin, agent } = {}) {
  if (!accountId || !origin || !["codex", "claude"].includes(agent)) return "";
  return createHash("sha256").update(JSON.stringify([origin, accountId, agent])).digest("hex");
}

// Store only preferences. CLI credentials, member IDs, briefs and activity
// never go in this file. Only an already running worker can opt in.
export function createPreferences(directory) {
  const path = join(directory, "preferences.json");
  let data = {};
  try { data = JSON.parse(readFileSync(path, "utf8")) || {}; } catch { /* First launch or unreadable. */ }
  let resume = typeof data.resume === "string" ? data.resume : "";
  let alerts = data.alerts !== false;
  let reviewed = Array.isArray(data.reviewed) ? data.reviewed.filter(id => typeof id === "string") : [];
  function save() {
    mkdirSync(directory, { mode: 0o700, recursive: true });
    const temporary = join(directory, randomUUID() + ".tmp");
    try {
      writeFileSync(temporary, JSON.stringify({ alerts, resume, reviewed }), { mode: 0o600, flag: "wx" });
      renameSync(temporary, path);
    } finally { rmSync(temporary, { force: true }); }
  }
  return {
    alerts: () => alerts,
    // Agents the member has already been asked about. This grants no access.
    reviewedAgents: () => [...reviewed],
    reviewAgents(ids) {
      const next = [...new Set([...reviewed, ...ids])];
      if (next.length === reviewed.length) return;
      reviewed = next;
      save();
    },
    shouldResume: identity => Boolean(resume && resume === scope(identity)),
    setAlerts(enabled) {
      if (typeof enabled !== "boolean") throw new TypeError("Invalid notification setting.");
      const old = alerts;
      alerts = enabled;
      try { save(); } catch (error) { alerts = old; throw error; }
    },
    setResume(enabled, identity) {
      if (typeof enabled !== "boolean" || (enabled && (!scope(identity) || !identity.running)))
        throw new TypeError("Start the verified worker before enabling automatic resume.");
      const next = enabled ? scope(identity) : "";
      if (next === resume) return;
      resume = next;
      try { save(); } catch (error) { resume = ""; throw error; }
    },
  };
}
