import { recentCampaignTags } from "./campaign-capture.js";

const form = document.querySelector("#guild-form");
if (form) {
  const params = new URLSearchParams(location.search);
  const fields = ["utm_source", "utm_medium", "utm_campaign", "utm_content"];
  const previous = fields.some(key => params.has(key)) ? {} : recentCampaignTags(window);
  for (const key of fields) {
    const field = form.querySelector('[name="' + key + '"]');
    const value = params.get(key) || previous[key];
    if (field && value) field.value = value;
  }
  const status = document.querySelector("#guild-status");
  const check = document.querySelector("#guild-check");
  const card = document.querySelector("#guild-form-card");
  const button = form.querySelector('button[type="submit"]');
  const buttonLabel = button.textContent;
  form.elements.email.addEventListener("invalid", () => {
    status.textContent = "Enter a valid email address.";
    status.classList.add("is-error");
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    status.textContent = "Requesting your sign-in email…";
    status.classList.remove("is-error");
    button.textContent = "Sending…";
    button.disabled = true;
    const body = new URLSearchParams();
    for (const [key, value] of new FormData(form).entries()) {
      if (typeof value === "string") body.append(key, value);
    }
    try {
      const response = await fetch("/guild", {
        method: "POST",
        body,
        signal: AbortSignal.timeout(30000),
        headers: { accept: "application/json" },
      });
      let payload = {};
      try { payload = await response.json(); } catch { payload = {}; }
      if (!response.ok || !payload.ok) {
        status.textContent = payload.error || "Something went wrong. Try again.";
        status.classList.add("is-error");
        return;
      }
      card.hidden = true;
      check.hidden = false;
      if (payload.sent) document.dispatchEvent(new Event("guild-signin-link-sent"));
      const link = document.querySelector("#guild-dev-link");
      if (link && payload.devLink) {
        link.href = payload.devLink;
        link.hidden = false;
      }
      for (const entry of document.querySelectorAll('a[href="#guild-email"]')) entry.hash = "guild-check";
      check.focus();
    } catch (error) {
      status.textContent = error.name === "TimeoutError"
        ? "The request timed out. Check your inbox before trying again."
        : "Couldn’t reach the Guild. Check your connection and try again.";
      status.classList.add("is-error");
    } finally {
      button.textContent = buttonLabel;
      button.disabled = false;
    }
  });
}

const copySetup = document.querySelector("[data-copy-agent-setup]");
if (copySetup && navigator.clipboard) {
  copySetup.hidden = false;
  copySetup.addEventListener("click", async () => {
    const prompt = document.querySelector("#agent-setup-prompt");
    try {
      await navigator.clipboard.writeText(prompt.textContent.trim());
      copySetup.textContent = "Copied to clipboard";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(prompt);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      copySetup.textContent = "Instructions selected. Copy to continue.";
    }
  });
}

const copyConfig = document.querySelector("[data-copy-config]");
if (copyConfig && navigator.clipboard) {
  copyConfig.addEventListener("click", async () => {
    const text = copyConfig.getAttribute("data-copy-config") || "";
    const label = copyConfig.textContent;
    try {
      await navigator.clipboard.writeText(text);
      copyConfig.textContent = "Copied";
    } catch {
      copyConfig.textContent = label;
    }
  });
}

const activityLink = document.querySelector("[data-refresh-connection]");
if (activityLink) {
  activityLink.addEventListener("click", async event => {
    event.preventDefault();
    const output = document.getElementById("mcp-activity");
    output.textContent = "Checking connector activity…";
    try {
      const response = await fetch("/guild/connections", { cache: "no-store" });
      if (response.status === 401) {
        output.textContent = "Your browser session expired. Sign in to see connector activity.";
        return;
      }
      if (!response.ok) throw new Error("Connection status unavailable");
      const state = await response.json();
      output.textContent = state.lastMcpRequest
        ? "Last successful MCP check-in: " + new Date(state.lastMcpRequest).toLocaleString() + "."
        : "No successful MCP check-in for this token yet. Ask your agent to call check_guild_connection, then check again.";
      if (state.agentAddedEventId) {
        document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: state.agentAddedEventId }));
      }
    } catch {
      output.textContent = "Couldn’t check connector activity. Try again.";
    }
  });
}

function doctorOs() {
  const ua = navigator.userAgent || "";
  if (/Windows/i.test(ua)) return "windows";
  if (/Android|iPhone|iPad|iPod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "";
  if (/Mac/i.test(ua)) return "mac";
  return "linux";
}

function paintDoctorDownloads() {
  const os = doctorOs();
  for (const link of document.querySelectorAll("[data-doctor-download]")) {
    if (os) link.href = "/guild/doctor/download/" + os;
    else {
      link.href = "/guild/doctor/connect";
      link.textContent = "Desktop setup";
    }
  }
  const root = document.getElementById("doctor-downloads");
  if (!root) return;
  if (!os) { root.hidden = true; return; }
  const full = { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" };
  const short = { mac: "macOS", windows: "Windows", linux: "Linux" };
  const links = [...root.querySelectorAll("[data-os]")];
  const primary = links.find((link) => link.dataset.os === os) || links[0];
  for (const link of links) {
    const mine = link === primary;
    link.className = mine ? "btn hot" : "os-link";
    link.textContent = mine ? full[link.dataset.os] : short[link.dataset.os];
  }
  if (primary) root.prepend(primary);
}

paintDoctorDownloads();

// A fragment targeting the details element itself does not expand its form.
function openDeskSection() {
  const id = location.hash.slice(1);
  if (!["capacity", "agent-tools", "token", "claims", "profile", "earnings", "jobs", "setup", "wallet", "reminders"].includes(id)) return;
  const section = document.getElementById(id)?.closest("details");
  if (section) section.open = true;
}
window.addEventListener("hashchange", openDeskSection);
openDeskSection();
