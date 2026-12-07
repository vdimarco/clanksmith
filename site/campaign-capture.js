// Only the public campaign routes receive a project token from the Worker.
const tags = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"];
const storageKey = "clanksmith.campaign.visit";

function newSession(win, now) {
  const time = now.toString(16).padStart(12, "0");
  const random = win.crypto.randomUUID();
  return time.slice(0, 8) + "-" + time.slice(8) + "-7" + random.slice(15);
}

export function campaignCapture(win) {
  const config = win.document.querySelector("script[data-ph-token]")?.dataset;
  const skip = () => {};
  if (!config || win.navigator.globalPrivacyControl || win.navigator.doNotTrack === "1") return skip;
  const url = new URL(win.location.href);
  const incoming = Object.fromEntries(tags.filter(key => url.searchParams.has(key))
    .map(key => [key, url.searchParams.get(key).slice(0, 200)]));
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
  if (Object.keys(incoming).length) visit.attribution = incoming;
  try { win.sessionStorage.setItem(storageKey, JSON.stringify(visit)); } catch {}

  return (event) => {
    const properties = {
      ...visit.attribution,
      $current_url: url.origin + url.pathname,
      $host: url.host,
      $session_id: visit.session,
      $pathname: url.pathname,
      $process_person_profile: false,
    };
    win.fetch(config.phHost + "/i/v0/e/", {
      method: "POST",
      body: JSON.stringify({ api_key: config.phToken, distinct_id: visit.id, event, properties }),
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      keepalive: true,
    }).catch(() => {});
  };
}
