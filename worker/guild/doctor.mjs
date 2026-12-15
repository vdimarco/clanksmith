// Placeholder installer URLs. The owner replaces them with the published files.
// Until then the download buttons open a page that says publishing is not on.

const PLACEHOLDER = {
  mac: "https://clanksmith.com/guild/doctor/download/mac",
  windows: "https://clanksmith.com/guild/doctor/download/windows",
  linux: "https://clanksmith.com/guild/doctor/download/linux",
};

function cleanUrl(value, fallback) {
  const text = String(value || "").trim();
  if (!text) return fallback;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}

export function doctorDownloadUrls(env = {}) {
  return {
    mac: cleanUrl(env.GUILD_DOCTOR_URL_MAC, PLACEHOLDER.mac),
    windows: cleanUrl(env.GUILD_DOCTOR_URL_WINDOWS, PLACEHOLDER.windows),
    linux: cleanUrl(env.GUILD_DOCTOR_URL_LINUX, PLACEHOLDER.linux),
  };
}

function escape(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

const LABELS = { mac: "macOS", windows: "Windows", linux: "Linux" };

export function renderDoctorChooser(urls) {
  const links = Object.entries(LABELS).map(([key, label]) => `<li><a href="${escape(urls[key])}">Download for ${label}</a></li>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Download Guild Doctor</title>
</head>
<body>
  <main>
    <h1>Download Guild Doctor</h1>
    <ul>${links}</ul>
    <p>Or run <code>npx clanksmith-guild-doctor</code>.</p>
  </main>
</body>
</html>`;
}

export function renderDoctorHolding(os) {
  const label = LABELS[os] || "your computer";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Guild Doctor for ${escape(label)}</title>
</head>
<body>
  <main>
    <h1>Guild Doctor for ${escape(label)} is not published yet</h1>
    <p>The download button is wired. The owner has not turned on public installers. Until then, run this on the computer that will run your agent:</p>
    <pre>npx clanksmith-guild-doctor</pre>
    <p><a href="/guild/onboarding">Back to Guild setup</a></p>
  </main>
</body>
</html>`;
}
