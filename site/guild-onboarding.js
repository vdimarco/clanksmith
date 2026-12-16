import { recentCampaignTags } from "./campaign-capture.js";
import { copyText } from "./guild-copy.js";
import { attemptDoctorConnect, CONNECT_COMMAND, doctorButtonLabel, LINUX_OFFLINE_HELP } from "./guild-doctor-handoff.js";

const ROOT = "/guild/onboarding";
const byId = id => document.getElementById(id);
const onboarding = byId("onboarding");
const onboardingPath = onboarding.dataset.onboardingPath || ROOT;
const workerPrompt = "Set up my Guild worker using https://clanksmith.com/guild/connect.md and show me its approval link.";
const agents = { codex: "Codex", claude: "Claude Code", grok: "Grok Bot", mcp: "your MCP agent" };
const stages = ["doctor", "choose", "waiting", "connected", "first-draft"];
const DOCTOR_PORT = 47321;

function doctorOs() {
  const ua = navigator.userAgent || "";
  if (/Windows/i.test(ua)) return "windows";
  if (/Android/i.test(ua)) return "linux";
  if (/Mac|iPhone|iPad/i.test(ua)) return "mac";
  return "linux";
}

function paintOffer() {
  const root = byId("doctor-downloads");
  if (!root) return;
  const os = doctorOs();
  const full = { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" };
  const short = { mac: "macOS", windows: "Windows", linux: "Linux" };
  const links = [...root.querySelectorAll("[data-os]")];
  const primary = links.find(link => link.dataset.os === os) || links[0];
  for (const link of links) {
    const mine = link === primary;
    link.classList.toggle("button", mine);
    link.classList.toggle("text-button", !mine);
    link.textContent = mine ? full[link.dataset.os] : short[link.dataset.os];
  }
  if (primary) root.prepend(primary);
}

async function request(path, method = "GET", body) {
  const response = await fetch(path.startsWith("/") ? path : ROOT + "/" + path, {
    method,
    cache: "no-store",
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The Guild did not respond. Try again.");
  return data;
}

function copy(text, feedback) {
  return copyText(text).then((ok) => {
    if (feedback) feedback.textContent = ok ? "Copied." : text;
    return ok;
  });
}

function bindSignIn(form) {
  const blocked = () => navigator.globalPrivacyControl || navigator.doNotTrack === "1";
  if (blocked() && byId("ads-choice")) byId("ads-choice").hidden = true;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    const status = byId("login-status");
    status.textContent = "Sending your sign-in link…";
    try {
      const fields = Object.fromEntries(new FormData(form));
      if (onboardingPath === ROOT + "/paid" && !Object.keys(fields).some(key => key.startsWith("utm_"))) {
        Object.assign(fields, recentCampaignTags(window));
      }
      if (blocked()) {
        delete fields.ads_consent;
        fields.measurement_blocked = "1";
      } else if (fields.ads_consent === "yes") {
        const ref = new URL(location.href).searchParams.get("oppref");
        if (ref) fields.oppref = ref;
      }
      const data = await request(form.getAttribute("action"), "POST", fields);
      status.textContent = "Check your email. The link works once and expires in 30 minutes.";
      button.textContent = "Resend sign-in link";
      if (data.sent) document.dispatchEvent(new Event("guild-signin-link-sent"));
      if (data.devLink) {
        const link = byId("local-signin");
        link.href = data.devLink;
        link.hidden = false;
      }
    } catch (error) {
      status.textContent = error.message;
      window.turnstile?.reset();
    } finally {
      button.disabled = false;
    }
  });
}

function parsePair(value) {
  try {
    const url = new URL(value);
    if (url.origin !== location.origin || !/^\/guild\/?$/.test(url.pathname)) return "";
    const code = url.searchParams.get("pair");
    return /^gwc_[0-9a-f]{64}$/.test(code || "") ? code : "";
  } catch {
    return "";
  }
}

function paintStep(next) {
  const n = { doctor: 2, choose: 3, waiting: 4, connected: 5, "first-draft": 5 }[next] || 2;
  const label = byId("step-label");
  if (label) label.textContent = "Step " + n + " of 5";
  document.querySelectorAll(".step-seg").forEach((seg, index) => {
    const step = index + 1;
    seg.dataset.state = next === "first-draft" || step < n ? "done" : step === n ? "current" : "upcoming";
  });
  const track = document.querySelector(".step-track");
  if (track) track.setAttribute("aria-label", "Step " + n + " of 5");
}

function bindDesk() {
  let selected = "codex";
  try {
    const saved = sessionStorage.getItem("guild-preview-agent");
    if (Object.hasOwn(agents, saved)) selected = saved;
  } catch {}
  let stage = "doctor";
  let state;
  let pair = onboarding.dataset.pair || "";
  let doctorSeen = false;
  let doctorSignedIn = false;
  let connecting = false;
  let handedOff = false;
  let capacitySaved = false;
  let capacityDirty = false;
  let leftDoctor = false;
  let pending = false;
  let polling;
  let pollUntil = 0;
  let refreshVersion = 0;
  let pollPending = false;
  const settings = byId("work-settings");
  const channel = () => selected === "mcp" || selected === "grok" ? "mcp" : "local";

  function selectAgent(value) {
    selected = value;
    document.querySelector(`input[name="agent"][value="${selected}"]`).checked = true;
    try { sessionStorage.setItem("guild-preview-agent", selected); } catch {}
    const mcp = channel() === "mcp";
    const agent = agents[selected];
    byId("instruction-title").textContent = mcp ? "Add the Guild to " + agent : "Set up on the machine that will run " + agent;
    byId("instruction-note").textContent = mcp ? "Open the connector settings in " + agent + ". Keep your Guild token private." : "Open your signed-in agent and paste this prompt.";
    byId("command").textContent = mcp ? "Add a Streamable HTTP connector at " + location.origin + "/guild/mcp. In the Authorization header use Bearer followed by your Guild token. Ask your agent to call check_guild_connection." : workerPrompt;
    byId("grok-checkin").hidden = selected !== "grok";
    if (!mcp) byId("one-tap").hidden = true;
    else if (byId("one-tap").getAttribute("href")?.startsWith("cursor:")) byId("one-tap").hidden = false;
    byId("token-tools").hidden = !mcp;
    byId("waiting-note").textContent = mcp ? "Finish the MCP setup, then return here." : "Keep your worker running on this computer.";
    byId("wait-first").textContent = mcp ? "Save the Guild connector in your agent." : "Open the approval link from your agent or paste it below.";
    byId("wait-second").textContent = mcp ? "Ask your agent to call check_guild_connection." : "Compare the pairing ID, approve the worker, and keep it running.";
    byId("copy-feedback").textContent = "";
  }

  function show(next, focus = true) {
    const changed = stage !== next;
    stage = next;
    for (const id of stages) byId(id).hidden = id !== next;
    paintStep(next);
    if (changed && focus) byId(next === "first-draft" ? "draft-title" : next + "-title").focus();
  }

  function showPair() {
    const local = channel() === "local";
    byId("pair-link").hidden = !local || Boolean(pair) || state?.workerPaired === true;
    byId("pair-confirmation").hidden = !local || !pair || state?.workerPaired === true;
    byId("pair-id").textContent = pair ? pair.slice(-8) : "";
  }

  function render({ initial = false } = {}) {
    if (initial && !pair) {
      const savedChannel = state.practice?.agent || (!state.localReady && state.mcpReady ? "mcp" : "");
      if (savedChannel && savedChannel !== channel()) selectAgent(savedChannel === "mcp" ? "mcp" : "codex");
    }
    if (state.practice?.status === "submitted" && (!pair || stage !== "waiting")) {
      byId("practice-draft").textContent = state.practice.result;
      show("first-draft", !initial);
      return;
    }
    if (stage === "doctor") return;
    const ready = channel() === "local" ? state.localReady : state.mcpReady;
    if (stage === "waiting") {
      showPair();
      byId("connection-status").textContent = state.workerPaired && channel() === "local" ? "Worker paired. Waiting for its first check-in." : "No check-in yet";
      if (ready) show("connected");
    } else if (initial && ready && !pair) {
      show("connected", false);
    }
    if (!["connected", "first-draft"].includes(stage)) return;
    const practice = state.practice;
    const running = ["queued", "open"].includes(practice?.status);
    byId("start-draft").hidden = running;
    byId("start-draft").textContent = practice?.status === "failed" ? "Retry practice draft" : "Start one draft";
    byId("check-draft").hidden = !running;
    const feedback = byId("draft-feedback");
    if (practice?.status === "queued") {
      feedback.textContent = practice.agent === "mcp"
        ? "Ask your agent to call next_guild_work with its stable worker ID. It can then write and submit this practice draft."
        : "Queued. Your worker will pick it up on its next poll.";
    } else if (practice?.status === "open") {
      feedback.textContent = "Your agent is writing the draft.";
    } else if (practice?.status === "failed") {
      feedback.textContent = "The practice draft didn’t finish. Check your agent and try again.";
    }
  }

  function syncSettings() {
    const select = settings.elements.limit;
    const limit = String(state.workLimit);
    if (!Array.from(select.options).some(option => option.value === limit)) select.add(new Option("Current limit · " + limit + " per day", limit));
    select.value = limit;
    settings.elements.research.checked = state.research;
  }

  async function refresh(options = {}) {
    const version = ++refreshVersion;
    const next = await request("status");
    if (version !== refreshVersion) return;
    state = next;
    if (state.agentAddedEventId && onboarding.dataset.agentAddedEventId !== state.agentAddedEventId) {
      onboarding.dataset.agentAddedEventId = state.agentAddedEventId;
      document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: state.agentAddedEventId }));
    }
    if (options.initial) syncSettings();
    render(options);
  }

  function startPolling() {
    pollUntil = Date.now() + 10 * 60 * 1000;
    if (polling) return;
    polling = setInterval(async () => {
      const waiting = stage === "waiting" || (stage === "connected" && ["queued", "open"].includes(state?.practice?.status));
      if (!waiting || Date.now() >= pollUntil) {
        clearInterval(polling);
        polling = undefined;
        if (waiting) byId(stage === "waiting" ? "wait-feedback" : "draft-feedback").textContent =
          "Automatic checking stopped. Use the check button to try again.";
      } else if (!document.hidden && !pending && !pollPending) {
        pollPending = true;
        try {
          await refresh();
          if (stage === "waiting") byId("wait-feedback").textContent = "";
        } catch {
          byId(stage === "waiting" ? "wait-feedback" : "draft-feedback").textContent =
            "The Guild could not check for updates. Use the check button to retry.";
        } finally {
          pollPending = false;
        }
      }
    }, 6500);
  }

  async function run(control, feedback, task) {
    if (pending) return;
    pending = true;
    control.disabled = true;
    feedback.textContent = "";
    try { await task(); }
    catch (error) { feedback.textContent = error.message; }
    finally {
      control.disabled = false;
      pending = false;
    }
  }

  byId("choose").addEventListener("change", event => {
    if (event.target.name === "agent") selectAgent(event.target.value);
  });
  byId("copy-instructions").addEventListener("click", () => copy(byId("command").textContent, byId("copy-feedback")));
  byId("reveal-token").addEventListener("click", event => run(event.target, byId("token-feedback"), async () => {
    const data = await request("token", "POST", {});
    if (!data.token) {
      byId("token-feedback").textContent = "This token was already shown. Use your saved token or create a new one in the Guild desk.";
      return;
    }
    byId("token-value").textContent = data.token;
    byId("token-value").hidden = false;
    byId("reveal-token").hidden = true;
    if (data.cursor) {
      const tap = byId("one-tap");
      tap.href = data.cursor;
      tap.hidden = false;
    }
  }));
  byId("continue").addEventListener("click", () => {
    show("waiting");
    showPair();
    startPolling();
    byId("check-connection").click();
  });
  byId("change-agent").addEventListener("click", () => show("choose"));
  byId("pair-link").addEventListener("submit", event => {
    event.preventDefault();
    pair = parsePair(event.currentTarget.elements.connection.value.trim());
    byId("wait-feedback").textContent = pair ? "" : "Use the full approval link from your local worker.";
    showPair();
    if (pair) byId("approve").focus();
  });
  byId("approve").addEventListener("click", event => run(event.target, byId("wait-feedback"), async () => {
    await request("pair", "POST", { connection: pair });
    pair = "";
    history.replaceState(null, "", onboardingPath);
    await refresh();
    startPolling();
  }));
  byId("check-connection").addEventListener("click", event => run(event.target, byId("wait-feedback"), async () => {
    await refresh();
    startPolling();
  }));
  byId("start-draft").addEventListener("click", event => run(event.target, byId("draft-feedback"), async () => {
    await request("practice", "POST", { agent: channel() });
    await refresh();
    if (!byId("check-draft").hidden) byId("check-draft").focus();
    startPolling();
  }));
  byId("check-draft").addEventListener("click", event => run(event.target, byId("draft-feedback"), async () => {
    await refresh();
    startPolling();
  }));
  settings.addEventListener("submit", event => {
    event.preventDefault();
    const limit = settings.elements.limit.value;
    const feedback = byId("settings-feedback");
    run(settings.querySelector("button"), feedback, async () => {
      await request("settings", "POST", { limit: limit === "continuous" ? limit : Number(limit), research: settings.elements.research.checked });
      await refresh();
      syncSettings();
      feedback.textContent = "Work settings saved.";
    });
  });

  selectAgent(pair && channel() === "mcp" ? "codex" : selected);
  if (pair) {
    show("waiting", false);
    showPair();
    startPolling();
  }
  refresh({ initial: true }).then(() => {
    if (stage === "connected" && ["queued", "open"].includes(state?.practice?.status)) startPolling();
  }).catch(error => {
    const feedbackId = stage === "waiting" ? "wait-feedback" : stage === "doctor" ? "doctor-feedback" : "copy-feedback";
    byId(feedbackId).textContent = error.message;
  });

  function paintDownload() {
    const link = byId("doctor-download");
    const os = doctorOs();
    const labels = { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" };
    const href = link.dataset[os];
    if (href) link.href = href;
    link.textContent = labels[os];
    const linux = byId("linux-appimage");
    if (linux) linux.hidden = os !== "linux";
  }

  function linuxDesktop() {
    const ua = navigator.userAgent || "";
    return /Linux/i.test(ua) && !/Android/i.test(ua);
  }

  async function doctorApp() {
    try {
      const response = await fetch("http://127.0.0.1:" + DOCTOR_PORT + "/status", {
        cache: "no-store",
        targetAddressSpace: "loopback",
        signal: AbortSignal.timeout(800),
      });
      if (!response.ok) return null;
      return await response.json();
    } catch {
      return null;
    }
  }

  function paintDoctorActions() {
    if (connecting) return;
    const download = byId("doctor-download");
    const connect = byId("open-doctor");
    const save = byId("spare-capacity").querySelector('button[type="submit"]');
    const lead = byId("doctor-lead");
    byId("doctor-connected").hidden = !doctorSignedIn;
    if (doctorSignedIn) connect.textContent = doctorButtonLabel("connected");
    if (doctorSignedIn && !capacitySaved) {
      download.className = "text-button";
      connect.hidden = false;
      connect.disabled = true;
      save.className = "button";
      if (lead) lead.textContent = "Guild Doctor is connected. Save spare hours to continue.";
    } else if (doctorSignedIn) {
      download.className = "text-button";
      connect.hidden = false;
      connect.disabled = true;
      save.className = "button secondary";
      if (lead) lead.textContent = "Guild Doctor is connected.";
    } else if (doctorSeen) {
      download.className = "text-button";
      connect.hidden = false;
      connect.disabled = false;
      connect.textContent = doctorButtonLabel("idle");
      connect.className = "button";
      save.className = "button secondary";
      if (lead) lead.textContent = "Guild Doctor is open. Connect it to this Guild account.";
    } else {
      download.className = "button";
      connect.hidden = false;
      connect.disabled = false;
      connect.textContent = doctorButtonLabel("idle");
      connect.className = "button secondary";
      save.className = "button secondary";
      if (lead) lead.textContent = "Download it on this computer. This step moves on when Guild Doctor connects.";
    }
  }

  function maybeAdvanceFromDoctor(force) {
    if (leftDoctor || stage !== "doctor" || !doctorSignedIn || !capacitySaved || capacityDirty) return;
    if (!force && byId("spare-capacity").contains(document.activeElement)) return;
    leftDoctor = true;
    if (state?.practice?.status === "submitted") {
      byId("practice-draft").textContent = state.practice.result || "";
      show("first-draft");
      return;
    }
    const ready = state ? (channel() === "local" ? state.localReady : state.mcpReady) : false;
    if (ready) {
      show("connected", false);
      render();
      return;
    }
    show("choose");
  }

  async function pollDoctor() {
    const data = await doctorApp();
    doctorSeen = Boolean(data) || handedOff;
    if (data?.signedIn === true || handedOff) doctorSignedIn = true;
    else doctorSignedIn = false;
    paintDoctorActions();
    maybeAdvanceFromDoctor();
  }

  function launchDoctor() {
    if (linuxDesktop()) return;
    const link = document.createElement("a");
    link.href = "clanksmith-guild-doctor://connect";
    document.body.append(link);
    link.click();
    link.remove();
  }

  paintDownload();
  loadCapacity();
  byId("spare-capacity").addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector("button");
    const feedback = byId("capacity-feedback");
    button.disabled = true;
    feedback.textContent = "Saving capacity…";
    const fields = Object.fromEntries(new FormData(form));
    request("/guild/doctor/capacity", "POST", {
      maxConcurrent: Number(fields.maxConcurrent),
      hoursPerWeek: Number(fields.hoursPerWeek),
    }).then(data => {
      capacitySaved = true;
      capacityDirty = false;
      feedback.textContent = data.capacity?.set ? "Capacity saved. Max concurrent jobs " + data.capacity.maxConcurrent + ". Hours each week " + data.capacity.hoursPerWeek + "." : "Capacity saved.";
      paintDoctorActions();
      maybeAdvanceFromDoctor(true);
    }).catch(error => {
      feedback.textContent = error.message;
    }).finally(() => {
      button.disabled = false;
    });
  });

  async function loadCapacity() {
    try {
      const data = await request("/guild/doctor");
      const capacity = data.capacity;
      if (!capacity?.set) return;
      capacitySaved = true;
      byId("max-concurrent").value = String(capacity.maxConcurrent);
      byId("hours-per-week").value = String(capacity.hoursPerWeek);
      paintDoctorActions();
      maybeAdvanceFromDoctor();
    } catch { /* the form still saves */ }
  }
  byId("max-concurrent").addEventListener("input", () => { capacityDirty = true; });
  byId("hours-per-week").addEventListener("input", () => { capacityDirty = true; });
  byId("skip-doctor").addEventListener("click", event => {
    event.preventDefault();
    leftDoctor = true;
    show("choose");
  });
  byId("open-doctor").addEventListener("click", async (event) => {
    if (pending) return;
    pending = true;
    const button = event.currentTarget;
    const feedback = byId("doctor-feedback");
    const offline = byId("doctor-offline");
    connecting = true;
    button.disabled = true;
    offline.hidden = true;
    button.textContent = doctorButtonLabel("trying");
    feedback.textContent = "Trying";
    try {
      const result = await attemptDoctorConnect({
        probe: doctorApp,
        launch: linuxDesktop() ? null : launchDoctor,
        fetchToken: () => request("token", "POST", { keep: true }),
        postToken: async (token) => {
          const posted = await fetch("http://127.0.0.1:" + DOCTOR_PORT + "/connect", {
            method: "POST",
            headers: { "content-type": "application/json" },
            targetAddressSpace: "loopback",
            body: JSON.stringify({ token, origin: location.origin }),
            signal: AbortSignal.timeout(4000),
          });
          if (!posted.ok) return false;
          try { await request("token", "POST", {}); } catch { /* Guild Doctor already stored this token. */ }
          return true;
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      if (result.state === "connected") {
        handedOff = true;
        doctorSeen = true;
        doctorSignedIn = true;
        button.textContent = doctorButtonLabel("connected");
        feedback.textContent = "Connected";
        offline.hidden = true;
        await pollDoctor();
        maybeAdvanceFromDoctor(true);
        return;
      }
      if (result.state === "offline") {
        button.textContent = doctorButtonLabel("idle");
        feedback.textContent = "";
        byId("doctor-offline-help").textContent = result.help || (linuxDesktop() ? LINUX_OFFLINE_HELP : "");
        offline.hidden = false;
        return;
      }
      button.textContent = doctorButtonLabel("idle");
      feedback.textContent = result.message || "Guild Doctor did not accept the sign-in.";
    } finally {
      connecting = false;
      paintDoctorActions();
      if (!doctorSignedIn) button.disabled = false;
      pending = false;
    }
  });
}

const agentCopy = byId("copy-agent-instructions");
if (agentCopy) {
  let copiedTimer;
  agentCopy.addEventListener("click", () => {
    const text = byId("agent-instructions").textContent;
    copyText(text).then((ok) => {
      const feedback = byId("agent-copy-feedback");
      if (!ok) {
        feedback.textContent = "Select the instructions and copy them.";
        return;
      }
      agentCopy.textContent = "Copied";
      feedback.textContent = "Copied";
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => {
        agentCopy.textContent = "Copy agent instructions";
        feedback.textContent = "";
      }, 2000);
    });
  });
}
const connectCopy = byId("copy-doctor-connect");
if (connectCopy) {
  let connectTimer;
  connectCopy.addEventListener("click", () => {
    copyText(CONNECT_COMMAND).then((ok) => {
      const feedback = byId("doctor-connect-copy");
      if (!ok) {
        feedback.textContent = CONNECT_COMMAND;
        return;
      }
      connectCopy.textContent = "Copied";
      feedback.textContent = "Copied";
      clearTimeout(connectTimer);
      connectTimer = setTimeout(() => {
        connectCopy.textContent = "Copy connect command";
        feedback.textContent = "";
      }, 2000);
    });
  });
}
const signIn = byId("preview-login");
if (signIn) {
  bindSignIn(signIn);
  paintOffer();
} else bindDesk();
