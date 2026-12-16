// Placeholder installer URLs. The owner replaces them with the published files.
// Until then the download buttons open a page that says publishing is not on.

const PLACEHOLDER = {
  mac: "https://clanksmith.com/guild/doctor/download/mac",
  windows: "https://clanksmith.com/guild/doctor/download/windows",
  linux: "https://clanksmith.com/guild/doctor/download/linux",
};

const APPIMAGE_NAME = "Guild-Doctor-linux-x86_64.AppImage";
const ARCHIVE_NAME = "Guild-Doctor-linux-x64.tar.gz";

function cleanUrl(value, fallback) {
  const text = String(value || "").trim();
  if (!text) return fallback;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return fallback;
    // These original installer links are pinned in deployed Worker settings.
    // Follow stable releases while leaving custom hosts and newer pins alone.
    const legacy = "/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/";
    if (url.origin === "https://github.com" && url.pathname.startsWith(legacy) &&
        [APPIMAGE_NAME, "Guild-Doctor-win-x64.exe", "Guild-Doctor-mac-x64.dmg"].includes(url.pathname.slice(legacy.length))) {
      url.pathname = "/vdimarco/clanksmith/releases/latest/download/" + url.pathname.slice(legacy.length);
    }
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

// The Linux secret points at one file. When that file is the static AppImage,
// the .tar.gz published beside it is the archive choice. Other URLs stay as-is.
export function linuxArchiveUrl(linuxUrl) {
  const text = String(linuxUrl || "");
  if (!text.endsWith(APPIMAGE_NAME)) return "";
  return text.slice(0, -APPIMAGE_NAME.length) + ARCHIVE_NAME;
}

function escape(value = "") {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

const LABELS = { mac: "macOS", windows: "Windows", linux: "Linux" };
const FULL = { mac: "Download for macOS", windows: "Download for Windows", linux: "Download for Linux" };

export const DOCTOR_CLI = "npx -y clanksmith-guild-doctor@latest";
export const DOCTOR_CONNECT = DOCTOR_CLI + " connect";
export const LINUX_APPIMAGE_COMMAND = "chmod +x ~/Downloads/Guild-Doctor-linux-x86_64.AppImage && ~/Downloads/Guild-Doctor-linux-x86_64.AppImage";
export const DOCTOR_UNSIGNED = "Installers are unsigned. Windows SmartScreen and macOS Gatekeeper warn the first time you open the app. The macOS build is Intel and runs on Apple Silicon through Rosetta.";

export function linuxDownloadNote({ hidden = false } = {}) {
  return `<div class="linux-note" id="linux-appimage"${hidden ? " hidden" : ""}>
  <p class="feedback">On Linux, run <code>${escape(DOCTOR_CONNECT)}</code> first. AppImage fallback:</p>
  <code class="command linux-command">${escape(LINUX_APPIMAGE_COMMAND)}</code>
  <button class="text-button" type="button" data-copy-linux>Copy AppImage command</button>
  <p class="feedback" role="status" data-linux-copy></p>
</div>`;
}

export function doctorDownloadLinks(downloads = {}, { primaryClass = "button", secondaryClass = "text-button" } = {}) {
  return ["mac", "windows", "linux"].map((os, index) => {
    const className = index === 0 ? primaryClass : secondaryClass;
    const label = index === 0 ? FULL[os] : LABELS[os];
    return `<a class="${className}" data-os="${os}" href="${escape(downloads[os] || "")}">${label}</a>`;
  }).join("\n");
}

function shell(title, main) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#f4f1ea">
  <meta name="color-scheme" content="light">
  <title>${escape(title)}</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/guild-onboarding.css?v=11">
  <script type="module" src="/guild-copy.js?v=10"></script>
</head>
<body>
  <header class="bar">
    <div class="bar-inner">
      <div class="brand"><img class="mark" src="/favicon.svg" alt="">Clanksmith <span class="guild">Guild</span></div>
      <div class="bar-actions"><a class="text-button" href="/guild/doctor/connect">Guild setup</a></div>
    </div>
  </header>
  <main>
    <div class="flow">${main}</div>
  </main>
</body>
</html>`;
}

export function renderDoctorChooser(urls) {
  const archive = linuxArchiveUrl(urls.linux);
  const links = Object.entries(LABELS).map(([key, label]) => `<a class="button" data-os="${key}" href="${escape(urls[key])}">Download for ${label}</a>`).join("");
  const archiveLink = archive ? `<a class="text-button" href="${escape(archive)}">Linux .tar.gz</a>` : "";
  return shell("Download Guild Doctor", `<section class="panel">
  <header class="panel-heading"><h2>Download Guild Doctor</h2><p>Pick the computer that will run your agent.</p></header>
  <div class="panel-body">
    <div class="doctor-downloads">${links}${archiveLink}</div>
    ${linuxDownloadNote()}
    <p class="feedback">Or run <code>${DOCTOR_CLI}</code>.</p>
    <p class="feedback">The Linux AppImage runs without libfuse2. The .tar.gz is the same app in an archive.</p>
  </div>
</section>`);
}

export function renderDoctorHolding(os) {
  const label = LABELS[os] || "your computer";
  const linuxNote = os === "linux"
    ? linuxDownloadNote() + `<p class="feedback">When this link is live, it is an AppImage that runs without libfuse2. A .tar.gz archive is on the same release.</p>`
    : "";
  return shell("Guild Doctor for " + label, `<section class="panel">
  <header class="panel-heading"><h2>Download coming soon</h2><p>Guild Doctor for ${escape(label)} is not on this link yet. Run this on the computer that will run your agent.</p></header>
  <div class="panel-body">
    <code class="command">${os === "linux" ? DOCTOR_CONNECT : DOCTOR_CLI}</code>
    ${linuxNote}
    <p><a class="text-button" href="/guild/doctor/connect">Back to Guild setup</a></p>
  </div>
</section>`);
}
