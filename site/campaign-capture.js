// Only the public campaign routes receive a project token from the Worker.
const tags = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const storageKey = "clanksmith.campaign.visit";

function newSession(win, now) {
  const time = now.toString(16).padStart(12, "0");
  const random = win.crypto.randomUUID();
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + random.slice(15);
}

function sourceTags(saved) {
  return Object.fromEntries(tags.filter(key => saved[key.slice(4)])
    .map(key => [key, saved[key.slice(4)]]));
}

export function recentCampaignTags(win) {
  if (win.navigator.globalPrivacyControl || win.navigator.doNotTrack === "1") return {};
  try {
    const visit = JSON.parse(win.sessionStorage.getItem(storageKey));
    if (visit?.lastSeen >= Date.now() - 30 * 60 * 1000) return visit.attribution || {};
  } catch {}
  return {};
}

export function campaignCapture(win) {
  const config = win.document.querySelector("script[data-ph-token]")?.dataset;
  const skip = () => {};
  if (!config || win.navigator.globalPrivacyControl || win.navigator.doNotTrack === "1") return skip;
  const url = new URL(win.location.href);
  let incoming = Object.fromEntries(tags.filter(key => url.searchParams.has(key))
    .map(key => [key, url.searchParams.get(key).slice(0, 200)]));
  // The email link can open in another tab or on another device.
  const arm = win.document.querySelector("#onboarding[data-landing]")?.dataset?.landing;
  const candidate = win.document.querySelector('input[name="guild_visit_id"]')?.value;
  const guildVisit = /^gv1_[0-9a-f]{32}$/.test(candidate) ? candidate : "";
  const confirmed = win.document.querySelector("#guild-success[data-signup-attribution]")?.dataset.signupAttribution;
  if (confirmed) {
    const saved = JSON.parse(confirmed);
    incoming = sourceTags(saved);
  }
  let visit;
  try {
    visit = JSON.parse(win.sessionStorage.getItem(storageKey));
  } catch {}
  const now = Date.now();
  if (!visit?.id) visit = { id: win.crypto.randomUUID() };
  if (!visit.session || now - visit.lastSeen > 30 * 60 * 1000) {
    visit.session = newSession(win, now);
    visit.attribution = {};
  }
  visit.lastSeen = now;
  if (confirmed || Object.keys(incoming).length) visit.attribution = incoming;
  try { win.sessionStorage.setItem(storageKey, JSON.stringify(visit)); } catch {}

  const visitField = win.document.querySelector('input[name="measurement_visit"]');
  if (visitField) visitField.value = visit.id;

  return (event, acquisition, milestone) => {
    const properties = {
      ...(acquisition ? sourceTags(acquisition) : visit.attribution),
      $current_url: url.origin + url.pathname,
      $host: url.host,
      ...(["A", "B"].includes(arm) ? { guild_landing: arm } : {}),
      ...(guildVisit ? { guild_visit_id: guildVisit } : {}),
      $session_id: visit.session,
      $pathname: url.pathname,
      $process_person_profile: false,
      ...(milestone?.jobId ? { guild_job_id: milestone.jobId } : {}),
    };
    win.fetch(config.phHost + "/i/v0/e/", {
      method: "POST",
      body: JSON.stringify({ api_key: config.phToken, distinct_id: guildVisit || visit.id, event, properties, timestamp: milestone?.timestamp }),
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
    }).catch(() => {});
  };
}
