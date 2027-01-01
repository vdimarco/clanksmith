import { campaignCapture } from "./campaign-capture.js?v=2";

// Events for the ChatGPT Ads pixel. The boot snippet in the head defines oaiq.
// Each measure call gets its own event_id so Ads Manager can dedupe.

export function isJobsIndex(pathname) {
  return pathname === "/jobs" || pathname === "/jobs/";
}

export function jobIdFromPath(pathname) {
  const match = String(pathname || "").match(/^\/jobs\/([A-Za-z0-9_-]+)\/?$/);
  if (!match || match[1] === "review" || match[1] === "receipts") return "";
  return match[1];
}

export function listSeenRatio(top, height, viewport) {
  const span = Number(height);
  if (!Number.isFinite(span) || span <= 0) return 0;
  const seen = Number(viewport) - Number(top);
  if (!Number.isFinite(seen)) return 0;
  return seen / span;
}

function isGuildConversionPage(pathname) {
  return /^\/guild(?:\/onboarding\/paid)?\/*$/.test(String(pathname || ""));
}

export function guildLeadReady({ pathname, heading, successHidden }) {
  if (!isGuildConversionPage(pathname)) return false;
  if (successHidden === false) return true;
  return /you're on the list/i.test(String(heading || ""));
}

function labelOf(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

function isFollow(link) {
  const host = link.hostname.replace(/^www\./, "");
  if (host !== "x.com" && host !== "twitter.com") return false;
  return /^\/clanksmith\/?$/.test(link.pathname);
}

function isGuild(link, label, page) {
  if (link.origin === page.origin && /^\/guild\/?$/.test(link.pathname)) return true;
  if (/^join the guild$/i.test(label)) return true;
  return link.hash === "#join" && /^join$/i.test(label);
}

function isPostJob(link, label, page) {
  if (/^post a job$/i.test(label)) return true;
  if (link.origin !== page.origin || link.hash !== "#request") return false;
  return link.pathname === "/" || link.pathname === page.pathname;
}

function isJobOutbound(link, page) {
  if (!jobIdFromPath(page.pathname)) return false;
  if (link.protocol !== "https:" && link.protocol !== "http:") return false;
  return link.origin !== page.origin;
}

export function classifyAnchor(href, text, pageUrl) {
  let page;
  let link;
  try {
    page = new URL(pageUrl);
    link = new URL(href, page);
  } catch {
    return "";
  }
  const label = labelOf(text);
  if (isFollow(link)) return "x_follow_click";
  if (isGuild(link, label, page)) return "guild_cta_click";
  if (isPostJob(link, label, page)) return "post_job_click";
  if (isJobOutbound(link, page)) return "job_outbound_click";
  return "";
}

export function createSender(getOaiq, newId) {
  return (name, data, options = {}) => {
    const event_id = options.event_id || newId();
    const oaiq = typeof getOaiq === "function" ? getOaiq() : getOaiq;
    if (typeof oaiq === "function") oaiq("measure", name, data, { ...options, event_id });
    return event_id;
  };
}

export function measureJobOpen(send, jobId, name) {
  send("contents_viewed", {
    type: "contents",
    contents: [{ id: jobId, name: name || jobId, content_type: "job" }],
  });
  send("custom", { type: "custom" }, { custom_event_name: "contents" });
}

function watchJobList(win, send) {
  const list = win.document.querySelector(".joblist");
  if (!list) return;
  let sent = false;
  const check = () => {
    if (sent) return;
    const rect = list.getBoundingClientRect();
    if (listSeenRatio(rect.top, rect.height, win.innerHeight) < 0.75) return;
    sent = true;
    win.removeEventListener("scroll", check);
    send("custom", {
      type: "custom",
      contents: [{ id: "jobs", name: "Jobs", content_type: "page" }],
    }, { custom_event_name: "scroll_75" });
  };
  win.addEventListener("scroll", check, { passive: true });
}

function watchGuild(win, send) {
  const doc = win.document;
  let sent = false;
  const fire = () => {
    if (sent) return;
    const success = doc.querySelector("#guild-success");
    const ready = guildLeadReady({
      pathname: win.location.pathname,
      heading: labelOf(doc.querySelector("h1") && doc.querySelector("h1").textContent),
      successHidden: success ? Boolean(success.hidden) : undefined,
    });
    if (!ready) return;
    sent = true;
    send("lead_created", { type: "customer_action" });
    if (success?.dataset.signupAttribution !== undefined && allowsConversionTracking(win)) {
      send("registration_completed", { type: "customer_action" });
    }
  };
  fire();
  const success = doc.querySelector("#guild-success");
  if (!success || typeof win.MutationObserver !== "function") return;
  const observer = new win.MutationObserver(fire);
  observer.observe(success, { attributes: true, attributeFilter: ["hidden"] });
}

function allowsConversionTracking(win) {
  return !win.navigator.globalPrivacyControl && win.navigator.doNotTrack !== "1";
}

function watchGuildAgentAdded(win, send) {
  if (typeof win.oaiq !== "function" || !allowsConversionTracking(win)) return;
  let sent = false;
  const fire = (eventId) => {
    if (!eventId || sent) return;
    send("custom", { type: "custom" }, { custom_event_name: "guild_agent_added", event_id: eventId });
    sent = true;
    // Only clear the server marker once the browser has queued the pixel call.
    win.fetch("/guild/connections", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ agent_added_event_id: eventId }),
      keepalive: true,
    }).catch(() => {});
  };
  const marker = win.document.querySelector("#capacity[data-agent-added-event-id]") ||
    win.document.querySelector("#onboarding[data-agent-added-event-id]");
  fire(marker?.dataset.agentAddedEventId);
  win.document.addEventListener("guild-agent-added", (event) => fire(event.detail));
}

function onClick(win, send, event) {
  const target = event.target;
  const anchor = target && target.closest ? target.closest("a") : null;
  if (!anchor || !anchor.href) return;
  const kind = classifyAnchor(anchor.href, anchor.textContent, win.location.href);
  if (kind === "job_outbound_click") {
    const id = jobIdFromPath(win.location.pathname);
    const name = labelOf(anchor.textContent).slice(0, 120) || id;
    send("custom", {
      type: "custom",
      contents: [{ id, name, content_type: "job" }],
    }, { custom_event_name: "job_outbound_click" });
    return;
  }
  if (!kind) return;
  send("custom", { type: "custom" }, { custom_event_name: kind });
}

export function bind(win = globalThis) {
  const doc = win.document;
  if (!doc || !win.location) return;
  const sendPixel = createSender(() => win.oaiq, () => win.crypto.randomUUID());
  const capture = campaignCapture(win);
  const path = win.location.pathname;
  const send = (name, data, options) => {
    sendPixel(name, data, options);
    if (name === "custom") capture(options.custom_event_name);
    else if (name === "lead_created") capture("lead_created");
  };
  capture("$pageview");
  const workOrder = path === "/" && doc.querySelector("#request-form");
  if (workOrder?.addEventListener) {
    // Count the handoff to X once per page. No form fields or intent URLs.
    workOrder.addEventListener("input", () => capture("work_order_started"), { once: true });
    workOrder.addEventListener("work-order-ready", () => capture("x_draft_requested"), { once: true });
  }
  const paidForm = doc.querySelector('form[action="/guild/onboarding/paid/join"]');
  if (paidForm?.addEventListener && allowsConversionTracking(win)) {
    // Anonymous page events only. Never read the email, challenge response or form data.
    const once = { once: true, capture: true };
    paidForm.addEventListener("focusin", () => capture("guild_signup_focus"), once);
    paidForm.addEventListener("invalid", () => capture("guild_signup_invalid"), once);
    paidForm.addEventListener("submit", () => capture("guild_signup_submit"), once);
    paidForm.addEventListener("click", event => {
      if (event.target.closest?.('button[type="submit"]')) capture("guild_signup_cta");
    });
    doc.addEventListener("guild-signin-error", () => capture("guild_signup_error"), once);
    doc.querySelector("#doctor-downloads")?.addEventListener("click", event => {
      if (event.target.closest?.("a")) capture("guild_signup_download");
    });
  }
  const optIn = doc.querySelector("#samples[data-first-sample-opt-in]");
  if (optIn) capture("guild_sample_limit_enabled", JSON.parse(optIn.dataset.firstSampleOptIn));
  const taskMarker = doc.querySelector("#claims[data-task-milestones]");
  if (taskMarker) {
    const { acquisition, events } = JSON.parse(taskMarker.dataset.taskMilestones);
    for (const milestone of events) capture(milestone.event, acquisition, milestone);
  }
  doc.addEventListener("guild-signin-link-sent", () => capture("guild_signin_link_sent"), { once: true });
  if (isJobsIndex(path)) {
    send("page_viewed", {
      type: "contents",
      contents: [{ id: "jobs", name: "Jobs", content_type: "page" }],
    });
    watchJobList(win, send);
  }
  const id = jobIdFromPath(path);
  if (id) measureJobOpen(send, id, labelOf(doc.querySelector("h1") && doc.querySelector("h1").textContent));
  // Public Guild offer only. Member milestones come from the server.
  if (isGuildConversionPage(path) && allowsConversionTracking(win) &&
      doc.querySelector('form[action="/guild/onboarding/paid/join"]')) {
    sendPixel("contents_viewed", {
      type: "contents", contents: [{ id: "guild", name: "Clanksmith Guild", content_type: "page" }],
    });
  }
  watchGuild(win, send);
  if (isGuildConversionPage(path)) watchGuildAgentAdded(win, sendPixel);
  doc.addEventListener("click", (event) => onClick(win, send, event), true);
}

if (typeof document !== "undefined") bind();
