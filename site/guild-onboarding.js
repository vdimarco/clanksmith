import { recentCampaignTags } from "./campaign-capture.js";
import { copyText } from "./guild-copy.js";
import { attemptDoctorConnect, CONNECT_COMMAND, doctorButtonLabel, doctorSetup, doctorSetupId, setupConflict } from "./guild-doctor-handoff.js?v=13";

const ROOT = "/guild/onboarding";
const byId = id => document.getElementById(id);
const onboarding = byId("onboarding");
const onboardingPath = onboarding.dataset.onboardingPath || ROOT;
const workerPrompt = "Set up my Guild worker using https://clanksmith.com/guild/connect.md and show me its approval link.";
const agents = { codex: "Codex", claude: "Claude Code", grok: "Grok Bot", mcp: "your MCP agent" };
const stages = ["doctor", "choose", "waiting", "connected", "first-draft"];
const DOCTOR_URL = "http://127.0.0.1:47321";
const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const params = new URL(location.href).searchParams;
const reconnect = params.get("doctor") === "connect";
const setupId = reconnect && !onboarding.dataset.pair ? doctorSetupId(params.get("setup")) : "";

// Send only bounded setup milestones to the member's own Guild record.
const reported = new Set();
function track(step) {
  if (!onboarding.dataset.accountId || reported.has(step) || navigator.globalPrivacyControl || navigator.doNotTrack === "1") return;
  reported.add(step);
  request("progress", "POST", { step }).catch(() => reported.delete(step));
}

function bindHandoff() {
  const root = byId("desktop-handoff");
  const button = byId("email-desktop-link");
  const label = button.querySelector("span");
  const status = byId("handoff-status");
  root.hidden = false;
  button.addEventListener("click", async () => {
    button.disabled = true;
    label.textContent = "Sending…";
    try {
      const doctor = new URL(location.href).searchParams.get("doctor") === "connect" ? "connect" : "";
      await request("handoff", "POST", { doctor, ...(setupId ? { setup: setupId } : {}) });
      root.dataset.sent = "yes";
      label.textContent = "Link sent";
      status.textContent = "Open the email on your computer and confirm sign-in within 30 minutes. You can close this tab.";
    } catch (error) {
      delete root.dataset.sent;
      label.textContent = "Try again in a minute";
      status.textContent = error.message;
    }
    setTimeout(() => {
      label.textContent = "Send another link";
      button.disabled = false;
    }, 60000);
  });
}

function doctorOs() {
  const ua = navigator.userAgent || "";
  if (/Windows/i.test(ua)) return "windows";
  if (/Mac/i.test(ua)) return "mac";
  return "linux";
}

// The original email can take a phone visitor straight to setup on their computer.
const desktopInvite = mobile && !reconnect && !onboarding.dataset.pair &&
  [ROOT + "/paid", ROOT + "/start"].includes(onboardingPath);

function paintOffer() {
  const root = byId("doctor-downloads");
  if (!root) return;
  if (mobile) {
    if (desktopInvite) {
      // Copying a bare page URL before signup would lose the original ad.
      byId("doctor-offer").hidden = true;
      return;
    }
    byId("doctor-offer-title").textContent = "Continue on a computer";
    byId("doctor-offer").querySelector("p").textContent = "Copy the desktop link below and sign in with the same Guild email on the computer that runs your agent.";
    return;
  }
  const os = doctorOs();
  byId("linux-appimage").hidden = os !== "linux";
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
  // A sign-in in another tab can change the session while this page remains open.
  const accountId = onboarding.dataset.accountId;
  if (body && accountId) body = { ...body, accountId };
  const response = await fetch(path.startsWith("/") ? path : ROOT + "/" + path, {
    method,
    cache: "no-store",
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    keepalive: path === "progress",
    signal: AbortSignal.timeout(12000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "The Guild did not respond. Try again.");
  if (accountId && data.accountId && data.accountId !== accountId)
    throw new Error("Your Guild account changed. Refresh the page before continuing.");
  return data;
}

function copy(text, feedback) {
  return copyText(text).then((ok) => {
    if (feedback) feedback.textContent = ok ? "Copied." : text;
    return ok;
  });
}

function bindSignIn(form) {
  const button = form.querySelector('button[type="submit"]');
  const sent = byId("desktop-invite-sent");
  function showInviteForm() {
    sent.hidden = true;
    form.hidden = false;
    byId("login-title").textContent = "Finish on your computer";
    byId("login-help").textContent = "Use an email you can open on your computer. The link lasts 30 minutes.";
    button.textContent = "Email me a setup link";
  }
  if (desktopInvite) {
    showInviteForm();
    byId("desktop-invite-edit").addEventListener("click", () => {
      showInviteForm();
      form.elements.email.focus();
    });
  }
  const blocked = () => navigator.globalPrivacyControl || navigator.doNotTrack === "1";
  if (blocked() && byId("ads-choice")) byId("ads-choice").hidden = true;
  form.addEventListener("submit", async event => {
    event.preventDefault();
    button.disabled = true;
    const status = byId("login-status");
    status.textContent = "Sending your sign-in link…";
    try {
      const fields = Object.fromEntries(new FormData(form));
      if (desktopInvite) fields.desktop_invite = "yes";
      if (reconnect) fields.doctor = "connect";
      if (setupId) fields.setup = setupId;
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
      if (desktopInvite) {
        byId("login-title").textContent = "Open your email on your computer";
        byId("login-help").textContent = "Confirm sign-in there to connect your agent. You can close this tab.";
        const message = byId("desktop-invite-status");
        message.textContent = "Check " + fields.email + " for a one-time link. It expires in 30 minutes.";
        status.textContent = "";
        form.hidden = !data.devLink;
        sent.hidden = false;
        message.focus();
      } else {
        status.textContent = "Check your email. The link works once and expires in 30 minutes.";
      }
      if (!desktopInvite) button.textContent = "Resend sign-in link";
      if (data.sent) document.dispatchEvent(new Event("guild-signin-link-sent"));
      if (data.devLink) {
        const link = byId("local-signin");
        link.href = data.devLink;
        link.hidden = false;
      }
    } catch (error) {
      document.dispatchEvent(new Event("guild-signin-error"));
      status.textContent = error.message;
    } finally {
      window.turnstile?.reset();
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
  track(mobile ? "mobile_view" : "desktop_view");
  for (const id of ["doctor-download", "doctor-linux-archive"]) {
    byId(id)?.addEventListener("click", () => track("doctor_download"));
  }
  byId("automatic-manual")?.addEventListener("click", () => track("manual_setup"));
  byId("one-tap")?.addEventListener("click", () => track("check_started"));
  let selected = "codex";
  try {
    const saved = sessionStorage.getItem("guild-preview-agent");
    if (Object.hasOwn(agents, saved)) selected = saved;
  } catch {}
  let stage = "doctor";
  let state;
  let pair = onboarding.dataset.pair || "";
  let reviewingReplacement = false;
  let automatic = Boolean(setupId && !mobile);
  let waitingForPractice = 0;
  let previousFailure;
  let doctorSignedIn = false;
  let connecting;
  let capacitySaved = false;
  let capacityDirty = false;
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
    const grok = selected === "grok";
    if (grok) {
      byId("instruction-title").textContent = "Connect Grok Bot";
      byId("instruction-note").textContent = "Choose Connect Grok Bot and send the message it writes. Then choose Allow in your browser. You can also paste the message yourself.";
      byId("command").textContent = new URL(byId("grok-checkin").href).searchParams.get("text");
    }
    byId("grok-checkin").hidden = !grok;
    if (!mcp || grok) byId("one-tap").hidden = true;
    else if (byId("one-tap").getAttribute("href")?.startsWith("cursor:")) byId("one-tap").hidden = false;
    byId("token-tools").hidden = !mcp || grok;
    byId("waiting-note").textContent = mcp ? "Finish the MCP setup, then return here." : "Keep your worker running on this computer.";
    byId("wait-first").textContent = grok ? "Send the message in Grok Bot, then choose Allow in your browser." : mcp ? "Save the Guild connector in your agent." : "Open the approval link from your agent or paste it below.";
    byId("wait-second").textContent = grok ? "Grok Bot calls check_guild_connection for you." : mcp ? "Ask your agent to call check_guild_connection." : "Compare the pairing ID, approve the worker, and keep it running.";
    byId("copy-feedback").textContent = "";
  }

  function show(next, focus = true) {
    const changed = stage !== next;
    stage = next;
    for (const id of stages) byId(id).hidden = id !== next;
    byId("reconnect-doctor").hidden = mobile || next === "doctor";
    paintStep(next);
    if (changed && focus) byId(next === "first-draft" ? "draft-title" : next + "-title").focus();
  }

  function clearPair() {
    pair = "";
    history.replaceState(null, "", onboardingPath);
    byId("pair-link").reset();
  }

  function showPair() {
    const local = channel() === "local";
    const replacing = state?.workerPaired;
    byId("pair-link").hidden = !local || Boolean(pair);
    byId("pair-confirmation").hidden = !local || !pair;
    if (local && pair) track("approval_shown");
    byId("pair-id").textContent = pair.slice(-8);
    byId("pair-note").textContent = replacing
      ? "Approving this link disconnects worker " + state.workerPairingId + " and pauses automatic starts. Check the new ID first."
      : "Compare the ID with your agent. Approval pauses automatic starts until you set an allowance.";
    byId("approve").textContent = replacing ? "Replace worker and pause starts" : state?.workLimit ? "Approve and pause starts" : "Approve and check in";
    byId("approve").disabled = !state;
    byId("connection-status").textContent = pair ? "Waiting for approval" : reviewingReplacement ? "Enter your new worker link" :
      replacing && local ? "Worker paired. Waiting for a recent check-in." : "No check-in yet";
  }

  function render({ initial = false } = {}) {
    const practice = state.practice;
    const running = ["queued", "open"].includes(practice?.status);
    if (initial && !pair) {
      const savedChannel = practice?.agent || (!state.localReady && state.mcpReady ? "mcp" : "");
      if (savedChannel && savedChannel !== channel()) selectAgent(savedChannel === "mcp" ? "mcp" : "codex");
      if (!reconnect && practice && stage === "doctor") show("connected", false);
    }
    if (stage === "doctor" || stage === "choose") return;
    const ready = channel() === "local" ? state.localReady : state.mcpReady;
    if (stage === "waiting") {
      if (pair && state.workerPaired && state.workerPairingId === pair.slice(-8)) {
        clearPair();
        reviewingReplacement = false;
      }
      showPair();
      if (pair || reviewingReplacement || !ready) return;
      show("connected");
    }
    if (practice?.status === "submitted") {
      if (automatic && stage !== "first-draft") {
        history.replaceState(null, "", onboardingPath);
        byId("draft-lead").textContent = "Regular work is paused. To begin, save a daily limit below and select Start worker in Guild Doctor.";
        settings.closest("details").open = true;
        byId("first-draft").querySelector('a[href="/guild#capacity"]').hidden = true;
      }
      if (stage !== "first-draft") syncSettings();
      byId("practice-draft").textContent = practice.result;
      show("first-draft", !initial);
      return;
    }
    if (automatic) {
      const failed = practice?.status === "failed" && previousFailure !== practice.expiresAt;
      if (running || failed || Date.now() >= waitingForPractice) waitingForPractice = 0;
      const active = running || Boolean(waitingForPractice);
      byId("connected-title").textContent = active ? "Practice draft in progress" : "Practice draft interrupted";
      byId("start-draft").hidden = true;
      byId("check-draft").hidden = false;
      byId("cancel-draft").hidden = true;
      byId("replace-worker").hidden = true;
      byId("draft-agent").hidden = active;
      byId("draft-agent").textContent = "Use manual setup";
      byId("draft-feedback").textContent = running ? "Your agent is writing the private draft. Keep Guild Doctor open." :
        active ? "Guild Doctor is starting your agent. This page will update automatically." :
        "The draft didn’t finish. Check Guild Doctor and start a new setup there to retry, or check again for a late result.";
      return;
    }
    byId("connected-title").textContent = running ? "Practice draft in progress" : ready ? "Your agent checked in" : "Reconnect your agent";
    byId("start-draft").hidden = running || !ready;
    byId("start-draft").textContent = practice?.status === "failed" ? "Retry practice draft" : "Start one draft";
    byId("check-draft").hidden = !running && ready;
    byId("cancel-draft").hidden = practice?.status !== "queued";
    byId("draft-agent").hidden = running;
    byId("replace-worker").hidden = running || !state.workerPaired;
    const feedback = byId("draft-feedback");
    if (practice?.status === "queued") {
      feedback.textContent = practice.agent === "mcp"
        ? "Ask your agent to call next_guild_work with its stable worker ID. It can then write and submit this practice draft."
        : "Queued. Leave the paired worker running for its next poll. Cancel the draft to switch agents.";
    } else if (practice?.status === "open") {
      feedback.textContent = "Your agent is writing the draft.";
    } else if (practice?.status === "failed") {
      feedback.textContent = "The practice draft didn’t finish. Check your agent and try again.";
    } else {
      feedback.textContent = ready ? "" : "Ask your agent to check in, or choose another agent.";
    }
    if (running && practice.expiresAt) {
      const expires = new Date(practice.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      feedback.textContent += " If unfinished, you can retry at " + expires + ".";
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
    const next = await request("status").catch(error => {
      track("check_failed");
      throw error;
    });
    if (version !== refreshVersion) return;
    state = next;
    if (state.localReady || state.mcpReady) track("connection_seen");
    if (state.agentAddedEventId && onboarding.dataset.agentAddedEventId !== state.agentAddedEventId) {
      onboarding.dataset.agentAddedEventId = state.agentAddedEventId;
      document.dispatchEvent(new CustomEvent("guild-agent-added", { detail: state.agentAddedEventId }));
    }
    render(options);
  }

  function startPolling() {
    pollUntil = Date.now() + 10 * 60 * 1000;
    if (polling) return;
    polling = setInterval(async () => {
      const waiting = stage === "waiting" || (stage === "connected" && (waitingForPractice || ["queued", "open"].includes(state?.practice?.status)));
      if (!waiting || Date.now() >= pollUntil) {
        clearInterval(polling);
        polling = undefined;
        if (waiting) byId(stage === "waiting" ? "wait-feedback" : "draft-feedback").textContent =
          "Automatic checking stopped. Use the check button to try again.";
      } else if (!document.hidden && !pending && !pollPending) {
        pollPending = true;
        try {
          await refresh();
          if (stage === "waiting" && !pair) byId("wait-feedback").textContent = "";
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
    if (event.target.name === "agent") {
      selectAgent(event.target.value);
      track("selected_" + selected);
    }
  });
  byId("copy-instructions").addEventListener("click", async () => {
    track("selected_" + selected);
    track(await copy(byId("command").textContent, byId("copy-feedback")) ? "instructions_copied" : "copy_failed");
  });
  byId("reveal-token").addEventListener("click", event => run(event.target, byId("token-feedback"), async () => {
    track("token_requested");
    const data = await request("token", "POST", {});
    if (!data.token) {
      track("token_unavailable");
      byId("token-feedback").textContent = "This agent token was already shown. Use the one you saved or rotate it in the Guild desk. Rotation disconnects other agents using it.";
      byId("manage-token").hidden = false;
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
  function waitForAgent(replace = false) {
    track("selected_" + selected);
    track("check_started");
    reviewingReplacement = replace;
    show("waiting");
    showPair();
    startPolling();
    byId("check-connection").click();
  }
  byId("continue").addEventListener("click", () => waitForAgent());
  byId("change-agent").addEventListener("click", () => {
    clearPair();
    show("choose");
  });
  byId("draft-agent").addEventListener("click", () => {
    if (automatic) return manualSetup();
    show("choose");
  });
  byId("replace-worker").addEventListener("click", () => {
    if (channel() !== "local") selectAgent("codex");
    waitForAgent(true);
  });
  byId("cancel-pair").addEventListener("click", () => {
    clearPair();
    reviewingReplacement = true;
    showPair();
    byId("pair-link").elements.connection.focus();
  });
  byId("pair-link").addEventListener("submit", event => {
    event.preventDefault();
    pair = parsePair(event.currentTarget.elements.connection.value.trim());
    if (!pair) track("invalid_pair");
    byId("wait-feedback").textContent = pair ? "" : "Use the full approval link from your local worker.";
    showPair();
    if (pair) byId("approve").focus();
  });
  byId("approve").addEventListener("click", event => run(event.target, byId("wait-feedback"), async () => {
    track("approval_confirmed");
    track("pair_attempt");
    try {
      await request("pair", "POST", { connection: pair, replace: Boolean(state.workerPaired || state.workLimit) });
      track("pair_approved");
    } catch (error) {
      track("pair_failed");
      throw error;
    }
    clearPair();
    reviewingReplacement = false;
    await refresh();
    startPolling();
  }));
  byId("check-connection").addEventListener("click", event => run(event.target, byId("wait-feedback"), async () => {
    track("check_again");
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
  byId("cancel-draft").addEventListener("click", event => run(event.target, byId("draft-feedback"), async () => {
    await request("practice", "POST", { cancel: true });
    await refresh();
    show("choose");
    byId("copy-feedback").textContent = "Draft canceled. Choose an agent to continue.";
  }));
  settings.addEventListener("submit", event => {
    event.preventDefault();
    const limit = settings.elements.limit.value;
    const feedback = byId("settings-feedback");
    run(settings.querySelector("button"), feedback, async () => {
      await request("settings", "POST", { limit: limit === "continuous" ? limit : Number(limit), research: settings.elements.research.checked });
      await refresh();
      syncSettings();
      if (automatic) {
        byId("draft-lead").textContent = state.workLimit
          ? "Daily limit saved. Select Start worker in Guild Doctor when you’re ready. A running worker uses the new limit automatically."
          : "Regular work is paused. To begin, save a daily limit below and select Start worker in Guild Doctor.";
      }
      feedback.textContent = "Work settings saved.";
    });
  });

  selectAgent(pair && channel() === "mcp" ? "codex" : selected);
  if (pair) {
    show("waiting", false);
    showPair();
    startPolling();
  }
  if (!automatic) refresh({ initial: true }).then(() => {
    if (stage === "connected" && ["queued", "open"].includes(state?.practice?.status)) startPolling();
  }).catch(error => {
    const feedbackId = stage === "waiting" ? "wait-feedback" : stage === "doctor" ? "doctor-feedback" : "copy-feedback";
    byId(feedbackId).textContent = error.message;
  });

  const form = byId("spare-capacity");
  const connect = byId("open-doctor");
  const feedback = byId("doctor-feedback");
  const save = form.querySelector("button");
  let capacityVersion = 0;
  let confirmSwitch = false;

  if (mobile) {
    if (setupId) manualSetup();
    byId("doctor-title").textContent = "Continue on a computer";
    byId("doctor-lead").textContent = "Your email is verified. Finish setup on the computer where you run your agent.";
    bindHandoff();
  } else {
    const link = byId("doctor-download");
    const os = doctorOs();
    if (link.dataset[os]) link.href = link.dataset[os];
    link.textContent = { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" }[os];
    byId("linux-appimage").hidden = os !== "linux";
    byId("linux-appimage").querySelector("p").textContent = "To run the downloaded Linux AppImage, use this command.";
    if (byId("doctor-linux-archive")) byId("doctor-linux-archive").hidden = os !== "linux";
  }

  function leaveDoctor() {
    connecting?.abort();
    if (reconnect) history.replaceState(null, "", onboardingPath);
    const ready = channel() === "local" ? state?.localReady : state?.mcpReady;
    if (state?.practice || ready) {
      show("connected");
      render();
      if (["queued", "open"].includes(state.practice?.status)) startPolling();
    } else show("choose");
  }

  function maybeAdvanceFromDoctor() {
    if (!automatic && stage === "doctor" && doctorSignedIn && capacitySaved && !capacityDirty) leaveDoctor();
  }

  async function loadCapacity() {
    const version = ++capacityVersion;
    const data = await request("/guild/doctor");
    if (version !== capacityVersion || capacityDirty || stage !== "doctor") return;
    if (state?.accountId && data.accountId !== state.accountId) throw new Error("Your account changed. Refresh this page.");
    if (data.capacity?.set) {
      capacitySaved = true;
      form.elements.maxConcurrent.value = data.capacity.maxConcurrent;
      form.elements.hoursPerWeek.value = data.capacity.hoursPerWeek;
      maybeAdvanceFromDoctor();
    }
  }

  async function refreshCapacity() {
    if (automatic || stage !== "doctor" || document.hidden || capacityDirty || save.disabled) return;
    await loadCapacity().catch(error => { byId("capacity-feedback").textContent = error.message; });
  }
  refreshCapacity();
  window.addEventListener("focus", refreshCapacity);
  document.addEventListener("visibilitychange", refreshCapacity);
  form.addEventListener("input", () => { capacityDirty = true; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const note = byId("capacity-feedback");
    const fields = new FormData(form);
    save.disabled = true;
    ++capacityVersion;
    note.textContent = "Saving capacity…";
    try {
      const { capacity } = await request("/guild/doctor/capacity", "POST", {
        maxConcurrent: Number(fields.get("maxConcurrent")),
        hoursPerWeek: Number(fields.get("hoursPerWeek")),
      });
      capacitySaved = true;
      capacityDirty = form.elements.maxConcurrent.value !== fields.get("maxConcurrent") ||
        form.elements.hoursPerWeek.value !== fields.get("hoursPerWeek");
      note.textContent = capacityDirty ? "You changed your capacity. Save again to keep the latest values." :
        capacity?.maxConcurrent === 0 ? "Capacity saved. New assignments are paused." : "Capacity saved.";
      maybeAdvanceFromDoctor();
    } catch (error) {
      note.textContent = error.message;
    } finally {
      save.disabled = false;
    }
  });
  byId("skip-doctor").addEventListener("click", leaveDoctor);

  // A legacy bridge only reports that it stored the sign-in. Require a new
  // server-side heartbeat for this membership before showing success.
  async function verifyLegacy(accountId, before, signal) {
    feedback.textContent = "Waiting for Guild Doctor to check in…";
    for (let i = 0; i < 10; i++) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (signal.aborted) return false;
      const snapshot = await request("/guild/doctor");
      if (snapshot.accountId !== accountId) return false;
      if (snapshot.capacity?.online && snapshot.capacity.lastSeen > before) return true;
    }
    return false;
  }

  async function probeDoctor(signal) {
    try {
      const response = await fetch(DOCTOR_URL + "/status", {
        cache: "no-store", targetAddressSpace: "loopback",
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }

  async function connectDoctor(signal, output, replace, expected) {
    const accountId = state.accountId;
    const app = await probeDoctor(signal);
    if (expected && !doctorSetup(app, setupId, expected))
      throw new Error("Doctor setup changed or expired.");
    const currentAccount = app?.accountId || "";
    let before;
    const result = await attemptDoctorConnect({
      accountId, replace: expected ? replace === currentAccount : replace,
      probe: async () => app,
      fetchToken: async () => {
        const snapshot = await request("/guild/doctor");
        if (snapshot.accountId !== accountId || signal.aborted) return null;
        before = Math.max(snapshot.now - 1, snapshot.capacity?.lastSeen || 0);
        return request("doctor", "POST", { accountId });
      },
      postToken: async token => {
        output.textContent = "Verifying Guild Doctor with your Guild account…";
        const response = await fetch(DOCTOR_URL + "/connect", {
          method: "POST", targetAddressSpace: "loopback",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token, accountId, origin: location.origin }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(40000)]),
        });
        const body = await response.json().catch(() => null);
        return response.ok ? body : { ok: false, error: body?.error };
      },
    });
    return { result, accountId, before, currentAccount };
  }

  connect.addEventListener("click", async () => {
    if (connecting) return;
    track("doctor_attempt");
    connecting = new AbortController();
    const { signal } = connecting;
    connect.disabled = true;
    connect.setAttribute("aria-busy", "true");
    connect.textContent = doctorButtonLabel("trying");
    byId("doctor-offline").hidden = true;
    feedback.textContent = "Looking for Guild Doctor on this computer…";
    try {
      if (!state) await refresh();
      if (signal.aborted) return;
      const { result, accountId, before } = await connectDoctor(signal, feedback, confirmSwitch);
      if (signal.aborted) return;
      confirmSwitch = result.state === "confirm";
      if (result.state === "offline") {
        feedback.textContent = "";
        track("doctor_offline");
        byId("doctor-offline-help").textContent = result.help;
        byId("doctor-offline").hidden = false;
        byId("doctor-install-help").open = true;
        return;
      }
      if (result.state === "verifying") {
        if (!await verifyLegacy(accountId, before, signal)) {
          track("doctor_failed");
          feedback.textContent = "This version of Doctor has not confirmed your account yet. Check the app or try the latest terminal command.";
          byId("doctor-install-help").open = true;
          return;
        }
      } else if (result.state !== "connected") {
        if (!confirmSwitch) track("doctor_failed");
        feedback.textContent = result.message;
        return;
      }
      if (signal.aborted) return;
      track("doctor_connected");
      doctorSignedIn = true;
      byId("doctor-install-help").open = false;
      byId("doctor-permission").hidden = true;
      byId("doctor-title").textContent = "Guild Doctor is connected";
      byId("doctor-lead").hidden = true;
      byId("doctor-connected").hidden = false;
      byId("skip-doctor").textContent = "Continue without saving hours";
      save.className = "button";
      feedback.textContent = "";
      maybeAdvanceFromDoctor();
      // Capacity can also be saved from the desktop app while this page is open.
      const end = Date.now() + 120000;
      async function checkCapacity() {
        if (stage !== "doctor" || capacitySaved || Date.now() > end) return;
        await refreshCapacity();
        setTimeout(checkCapacity, 6000);
      }
      checkCapacity();
    } catch (error) {
      if (!signal.aborted) track("doctor_failed");
      if (!signal.aborted) feedback.textContent = error.name === "TimeoutError" ?
        "Guild Doctor took too long. Check the app and try again." : error.message;
    } finally {
      connecting = null;
      connect.disabled = doctorSignedIn;
      connect.removeAttribute("aria-busy");
      connect.textContent = doctorSignedIn ? doctorButtonLabel("connected") :
        confirmSwitch ? "Replace saved sign-in" : doctorButtonLabel("idle");
    }
  });

  function manualSetup() {
    automatic = false;
    waitingForPractice = 0;
    byId("automatic-setup").hidden = true;
    byId("manual-setup").hidden = false;
    byId("doctor-title").textContent = "Install Guild Doctor";
    byId("automatic-account").hidden = true;
    byId("doctor-lead").hidden = false;
    byId("continue-desktop").hidden = false;
    byId("draft-agent").textContent = "Change agent";
    if (mobile) return;
    history.replaceState(null, "", onboardingPath);
    show("doctor");
    refreshCapacity();
  }

  if (!automatic) return;
  const consent = byId("automatic-connect");
  const check = byId("automatic-check");
  const manual = byId("automatic-manual");
  const note = byId("automatic-feedback");
  let proposal;
  let replaceAccount;
  let keepDraft;
  manual.addEventListener("click", manualSetup);

  function resumePractice() {
    if (!["queued", "open"].includes(state.practice?.status)) return false;
    if (state.practice.status === "queued" || state.practice.agent === "mcp") {
      automatic = false;
      selectAgent(state.practice.agent === "mcp" ? "mcp" : "codex");
    }
    leaveDoctor();
    return true;
  }

  async function prepareSetup() {
    manual.disabled = true;
    consent.hidden = check.hidden = true;
    replaceAccount = undefined;
    note.textContent = "Looking for Guild Doctor on this computer. Allow local network access if asked.";
    try {
      await refresh();
      if (resumePractice()) return;
      track("doctor_attempt");
      const app = await probeDoctor(AbortSignal.timeout(10000));
      proposal = doctorSetup(app, setupId);
      keepDraft = state.practice?.status === "submitted";
      if (keepDraft && !proposal) return leaveDoctor();
      if (!proposal) throw new Error("Open a new setup in Guild Doctor on this computer and allow local network access if asked.");
      const conflict = setupConflict(state, proposal);
      if (conflict) throw new Error(conflict);
      const name = agents[proposal.agent];
      byId("automatic-pair").textContent = proposal.connection.slice(-8);
      byId("automatic-description").textContent = "Compare this ID with Guild Doctor. " + (keepDraft
        ? "You already have a private draft. Connecting this worker keeps that draft and leaves regular work paused."
        : "Doctor will use your signed-in " + name + " CLI on this computer for one unpaid private draft. Regular work stays paused.");
      byId("automatic-details").hidden = false;
      consent.textContent = "Connect " + name + (keepDraft ? " and keep my draft" : " and run one private draft");
      consent.hidden = false;
      track("approval_shown");
      note.textContent = "";
    } catch (error) {
      track("doctor_failed");
      note.textContent = error.message;
      check.hidden = false;
    } finally {
      manual.disabled = false;
    }
  }

  check.addEventListener("click", prepareSetup);
  consent.addEventListener("click", () => run(consent, note, async () => {
    track("approval_confirmed");
    manual.disabled = true;
    try {
      note.textContent = "Checking your Guild account…";
      await refresh();
      if (resumePractice()) return;
      if (keepDraft !== (state.practice?.status === "submitted")) throw new Error("Your practice status changed.");
      const conflict = setupConflict(state, proposal);
      if (conflict) throw new Error(conflict);
      const { result, accountId, currentAccount } = await connectDoctor(AbortSignal.timeout(65000), note, replaceAccount, proposal);
      if (result.state === "confirm") {
        replaceAccount = currentAccount;
        consent.textContent = keepDraft ? "Replace saved sign-in and keep my draft" : "Replace saved sign-in and run one private draft";
        note.textContent = result.message;
        return;
      }
      if (result.state !== "connected") throw new Error(result.message || "Guild Doctor could not verify this account.");
      track("doctor_connected");
      track("selected_" + proposal.agent);
      track("pair_attempt");
      selectAgent(proposal.agent);
      paintStep("choose");
      note.textContent = "Pairing " + agents[proposal.agent] + " with regular work paused…";
      const { connection, agent } = proposal;
      try {
        const approval = await request("automatic", "POST", { connection, agent, setupId });
        if (!approval.ok) throw new Error(approval.error || "Doctor could not pair this worker.");
        track("pair_approved");
      } catch (error) {
        track("pair_failed");
        throw error;
      }
      paintStep("waiting");
      note.textContent = keepDraft ? "Connecting Guild Doctor…" : "Starting one private draft in Guild Doctor…";
      const response = await fetch(DOCTOR_URL + "/setup", {
        method: "POST", targetAddressSpace: "loopback",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: setupId, accountId }),
        signal: AbortSignal.timeout(40000),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.ok) throw new Error(data?.error || "Guild Doctor could not start your agent.");
      // A retry can start while the previous attempt is still marked failed.
      // Let the next status request identify the outcome of the new attempt.
      previousFailure = state.practice?.status === "failed" ? state.practice.expiresAt : undefined;
      waitingForPractice = Date.now() + 45000;
      show("connected");
      render();
      startPolling();
    } catch (error) {
      track("setup_failed");
      paintStep("doctor");
      consent.hidden = true;
      check.hidden = false;
      byId("automatic-details").hidden = true;
      note.textContent = (error.name === "TimeoutError" ? "Guild Doctor took too long." : error.message) +
        " Check again or start a new setup in Guild Doctor.";
    } finally {
      manual.disabled = false;
    }
  }));
  prepareSetup();
}

if (mobile) {
  byId("continue-desktop").hidden = false;
  for (const element of document.querySelectorAll("[data-desktop-only]")) element.hidden = true;
  const link = byId("copy-desktop-link");
  link.className = "button";
  if (byId("doctor-offer")) byId("doctor-offer").append(link, byId("desktop-feedback"));
  else if (byId("desktop-handoff")) {
    link.className = "text-button";
    byId("desktop-handoff").append(link, byId("desktop-feedback"));
  } else byId("preview-login").after(link, byId("desktop-feedback"));
  byId("continue-desktop").querySelector("summary").textContent = "Instructions for your desktop agent";
}
byId("copy-desktop-link").addEventListener("click", () => {
  const url = new URL(onboardingPath, location.origin);
  if (reconnect) url.searchParams.set("doctor", "connect");
  if (setupId) url.searchParams.set("setup", setupId);
  copy(url.toString(), byId("desktop-feedback")).then(ok => track(ok ? "link_copied" : "copy_failed"));
});

const agentCopy = byId("copy-agent-instructions");
if (agentCopy) {
  let copiedTimer;
  agentCopy.addEventListener("click", () => {
    const text = byId("agent-instructions").textContent;
    copyText(text).then((ok) => {
      track(ok ? "instructions_copied" : "copy_failed");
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
