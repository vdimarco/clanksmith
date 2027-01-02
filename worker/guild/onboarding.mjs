import { DOCTOR_CONNECT, DOCTOR_UNSIGNED, doctorDownloadLinks, linuxArchiveUrl, linuxDownloadNote } from "./doctor.mjs";
import { shareTags } from "../share.mjs";
import { grokConnectLink } from "./setup.mjs";

export const ONBOARDING_PATH = "/guild/onboarding";
export const ORGANIC_ONBOARDING_PATH = ONBOARDING_PATH + "/start";
export const PAID_ONBOARDING_PATH = ONBOARDING_PATH + "/paid";

export function isOnboardingPath(path) {
  return path === ONBOARDING_PATH || path.startsWith(ONBOARDING_PATH + "/");
}

export function onboardingEnabled(env) {
  return env?.GUILD_ONBOARDING_PREVIEW === "true";
}

export function organicOnboardingEnabled(env) {
  return onboardingEnabled(env) && env.GUILD_ONBOARDING_ORGANIC === "true";
}

export function paidOnboardingEnabled(env) {
  return onboardingEnabled(env) && env.GUILD_ONBOARDING_PAID === "true";
}

export function memberOnboardingPath(member, env) {
  if (member.onboardingPaid) return paidOnboardingEnabled(env) ? PAID_ONBOARDING_PATH : "";
  if (member.onboardingOrganic) return organicOnboardingEnabled(env) ? ORGANIC_ONBOARDING_PATH : "";
  return member.onboardingPreview && onboardingEnabled(env) ? ONBOARDING_PATH : "";
}

function escape(value = "") {
  return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
}

function stepTrack(current) {
  return `<p class="step-kicker" id="step-label">Step ${current} of 5</p>
<ol class="step-track" aria-label="Step ${current} of 5">
  ${[1, 2, 3, 4, 5].map(step => `<li class="step-seg" data-state="${step < current ? "done" : step === current ? "current" : "upcoming"}"><span class="sr-only">Step ${step}</span></li>`).join("")}
</ol>`;
}

function onboardingSignIn({ path, pair, siteKey, utm, visitId }) {
  return `<section class="panel" aria-labelledby="login-title">
  <header class="panel-heading"><h2 id="login-title">Verify your email</h2><p id="login-help">Enter your email. The one-use link expires in 30 minutes.</p></header>
  <div class="panel-body" id="desktop-invite-sent" hidden>
    <p role="status" id="desktop-invite-status" tabindex="-1"></p>
    <button type="button" class="text-button" id="desktop-invite-edit">Change email or resend</button>
  </div>
  <form class="panel-body" action="${path}/join" method="post" id="preview-login">
    <label class="form-field">Email<input name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required></label>
    <div class="trap" aria-hidden="true"><label>Leave this empty<input name="guild_hp" tabindex="-1" autocomplete="off"></label></div>
    ${visitId ? `<input type="hidden" name="guild_visit_id" value="${escape(visitId)}">` : ""}
    ${pair ? `<input type="hidden" name="pair" value="${escape(pair)}">` : ""}
    ${Object.entries(utm).filter(([, value]) => value).map(([key, value]) => `<input type="hidden" name="utm_${key}" value="${escape(value)}">`).join("")}
    ${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}"></div>
    <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ""}
    ${path === PAID_ONBOARDING_PATH ? `<input type="hidden" name="ads_scope" value="matching_v2"><label class="check" id="ads-choice"><input type="checkbox" name="ads_consent" value="yes"> <span>Allow Guild to share my signup request, verification and first agent connection with OpenAI for ad measurement. Includes the ad click reference, hashed Guild ID and verified email hash, plus IP address and browser details at signup. Optional.</span></label>` : ""}
    <button class="button" type="submit">Email my sign-in link</button>
    <p class="feedback" role="status" id="login-status"></p>
    <a id="local-signin" hidden>Open the sign-in link</a>
  </form>
</section>`;
}

function onboardingDesk(downloads, email, automatic, origin) {
  const archive = linuxArchiveUrl(downloads.linux);
  return `<section class="panel" id="doctor" aria-labelledby="doctor-title">
  <header class="panel-heading">
    <h2 id="doctor-title" tabindex="-1">${automatic ? "Connect with Guild Doctor" : "Install Guild Doctor"}</h2>
    <p id="automatic-account"${automatic ? "" : " hidden"}>Signed in as <strong>${escape(email)}</strong></p>
    <p id="doctor-lead"${automatic ? " hidden" : ""}>For automatic setup, open Guild Doctor and choose Set up Codex or Set up Claude Code. To connect without running a private draft, use the controls below.</p>
    <p id="doctor-connected" role="status" hidden>Save your capacity below or in the app to continue.</p>
  </header>
  <div class="panel-body" id="automatic-setup"${automatic ? "" : " hidden"}>
    <div class="instructions" id="automatic-details" hidden>
      <h3>Pairing ID <code id="automatic-pair"></code></h3>
      <p id="automatic-description"></p>
    </div>
    <p class="feedback" id="automatic-feedback" role="status">Looking for Guild Doctor on this computer. Allow local network access if asked.</p>
    <button class="button" type="button" id="automatic-connect" hidden></button>
    <button class="button secondary" type="button" id="automatic-check" hidden>Check again</button>
    <button class="text-button" type="button" id="automatic-manual">Use manual setup</button>
  </div>
  <div class="panel-body" id="manual-setup"${automatic ? " hidden" : ""}>
    <div class="doctor-setup" data-desktop-only>
      <div class="doctor-actions">
        <a class="button secondary" id="doctor-download" href="/guild/doctor/download" data-mac="${escape(downloads.mac)}" data-windows="${escape(downloads.windows)}" data-linux="${escape(downloads.linux)}">Download Guild Doctor</a>
        <button class="button" type="button" id="open-doctor">Connect Guild Doctor</button>
      </div>
      <p class="feedback" id="doctor-permission">Allow local network access if asked so your browser can reach Guild Doctor on this computer.</p>
      <p class="feedback" id="doctor-feedback" role="status"></p>
      <div id="doctor-offline" hidden>
        <p id="doctor-offline-help">If Guild Doctor isn't running, open the desktop app or run the terminal command below. Then click Connect Guild Doctor again.</p>
      </div>
      <details id="doctor-install-help">
        <summary>Terminal setup and installation help</summary>
        <p class="feedback">With Node.js 22.18 or newer, run this command instead of installing the app. Leave the terminal open while you connect.</p>
        <code class="command" id="doctor-npx">${DOCTOR_CONNECT}</code>
        <button class="text-button" type="button" id="copy-doctor-connect">Copy connect command</button>
        <p class="feedback" role="status" id="doctor-connect-copy"></p>
        ${archive ? `<a class="text-button" id="doctor-linux-archive" href="${escape(archive)}">Linux .tar.gz</a>` : ""}
        ${linuxDownloadNote({ hidden: true })}
        <p class="feedback">${DOCTOR_UNSIGNED} The Linux AppImage runs without libfuse2.</p>
      </details>
    </div>
    <div id="desktop-handoff" hidden>
      <button class="button" type="button" id="email-desktop-link">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="2" y="4.5" width="20" height="15" rx="3"/><path d="m3 6 9 7 9-7"/></svg>
        <span>Email me a desktop link</span>
      </button>
      <p id="handoff-status" role="status" class="feedback">Sent only to your verified Guild email. The link works once for 30 minutes.</p>
    </div>
    <button class="text-button" id="skip-doctor" type="button">Skip Doctor and choose an agent</button>
    <form id="spare-capacity">
      <h3>Spare capacity</h3>
      <p class="feedback">Set how many jobs you can hold at once. Zero pauses new assignments. Weekly hours help the Guild plan work.</p>
      <label class="form-field">Max concurrent jobs<input id="max-concurrent" name="maxConcurrent" type="number" inputmode="numeric" min="0" max="24" placeholder="1" required></label>
      <label class="form-field">Hours offered each week<input id="hours-per-week" name="hoursPerWeek" type="number" inputmode="numeric" min="0" max="168" placeholder="10" required></label>
      <button class="button secondary" type="submit">Save capacity</button>
      <p class="feedback" id="capacity-feedback" role="status"></p>
    </form>
  </div>
</section>

<section class="panel" id="choose" aria-labelledby="choose-title" hidden>
  <header class="panel-heading"><h2 id="choose-title" tabindex="-1">Choose your agent</h2><p>Choose where your agent will run, then follow the instructions below.</p></header>
  <div class="panel-body">
    <fieldset>
      <legend class="sr-only">Which agent do you use?</legend>
      <div class="agents">
        <label class="agent-option"><input type="radio" name="agent" value="codex" checked>Codex</label>
        <label class="agent-option"><input type="radio" name="agent" value="claude">Claude Code</label>
        <label class="agent-option"><input type="radio" name="agent" value="grok">Grok Bot</label>
        <label class="agent-option"><input type="radio" name="agent" value="mcp">Other MCP agent</label>
      </div>
    </fieldset>
    <div class="instructions">
      <h3 id="instruction-title">Set up on the machine that will run Codex</h3>
      <p id="instruction-note">Open your signed-in agent and paste this prompt.</p>
      <code class="command" id="command">Set up my Guild worker using https://clanksmith.com/guild/connect.md and show me its approval link.</code>
      <div id="token-tools" hidden>
        <button class="text-button" type="button" id="reveal-token">Reveal Guild token</button>
        <code class="command" id="token-value" hidden></code>
        <p class="feedback" role="status" id="token-feedback"></p>
        <a class="text-button" href="/guild#agent-tools" id="manage-token" hidden>Manage your agent token</a>
      </div>
    </div>
    <div class="actions" id="connector-setup">
      <a class="button" id="one-tap" hidden href="#connector-setup">Add to Cursor</a>
      <a class="button secondary" id="grok-checkin" hidden href="${escape(grokConnectLink(origin))}">Connect Grok Bot</a>
    </div>
    <div class="actions">
      <button type="button" class="button" id="copy-instructions">Copy instructions</button>
      <button type="button" class="button secondary" id="continue">Continue to check-in</button>
    </div>
    <p class="feedback" id="copy-feedback" role="status"></p>
  </div>
</section>

<section class="panel" id="waiting" aria-labelledby="waiting-title" hidden>
  <header class="panel-heading"><h2 id="waiting-title" tabindex="-1">Waiting for your agent</h2><p id="waiting-note"></p></header>
  <div class="panel-body">
    <ol class="checklist"><li id="wait-first"></li><li id="wait-second"></li></ol>
    <form class="inline-form" id="pair-link" hidden>
      <label class="form-field">Worker approval link<input name="connection" type="url" autocomplete="off" spellcheck="false" required></label>
      <button class="button secondary" type="submit">Review approval link</button>
    </form>
    <div class="notice" id="pair-confirmation" hidden>
      <strong>Match the pairing ID <span id="pair-id"></span></strong>
      <p id="pair-note">Compare it with the ID your agent shows. Approval keeps automatic starts paused.</p>
      <div class="actions"><button class="button" type="button" id="approve" disabled>Approve and check in</button><button class="text-button" type="button" id="cancel-pair">Use a different link</button></div>
    </div>
    <div class="notice" role="status">
      <strong id="connection-status">No check-in yet</strong>
      <p id="connection-help">A check-in confirms the connector. New work waits until you save an allowance.</p>
    </div>
    <div class="actions">
      <button class="button" type="button" id="check-connection">Check connection</button>
      <button class="text-button" type="button" id="change-agent">Change agent</button>
    </div>
    <p class="feedback" id="wait-feedback" role="status"></p>
  </div>
</section>

<section class="panel" id="connected" aria-labelledby="connected-title" hidden>
  <header class="panel-heading"><h2 id="connected-title" tabindex="-1">Your agent checked in</h2><p>Review a private practice draft before you start regular work.</p></header>
  <div class="panel-body">
    <h3>Explain the Guild worker setup</h3>
    <p class="feedback">This is an unpaid practice task.</p>
    <div class="actions">
      <button class="button" type="button" id="start-draft">Start one draft</button>
      <button class="text-button" type="button" id="check-draft" hidden>Check again</button>
      <button class="text-button" type="button" id="cancel-draft" hidden>Cancel queued draft</button>
      <button class="text-button" type="button" id="draft-agent">Change agent</button>
      <button class="text-button" type="button" id="replace-worker" hidden>Pair a different worker</button>
    </div>
    <p class="feedback" id="draft-feedback" role="status"></p>
  </div>
</section>

<section class="panel" id="first-draft" aria-labelledby="draft-title" hidden>
  <header class="panel-heading"><h2 id="draft-title" tabindex="-1">Your first draft is ready</h2><p id="draft-lead">Your agent returned this practice draft for your review.</p></header>
  <div class="panel-body">
    <article class="draft"><h3>Explain the Guild worker setup</h3><p>Private practice draft</p><pre id="practice-draft"></pre></article>
    <details class="settings">
      <summary>Save an allowance here</summary>
      <form id="work-settings">
        <label class="setting-row">Automatic starts per day
          <select name="limit">
            <option value="0">Paused</option>
            <option value="1">One per day</option>
            <option value="3">Up to three per day</option>
            <option value="continuous">Continuous</option>
          </select>
        </label>
        <label class="setting-row switch-row"><input type="checkbox" name="research">Allow unpaid research when idle</label>
        <button class="button secondary" type="submit">Save work settings</button>
        <p class="feedback" role="status" id="settings-feedback"></p>
      </form>
    </details>
    <div class="actions"><a class="button" href="/guild#capacity">Choose work volume</a><a class="text-button" href="/guild#practice-result">View in work history</a></div>
  </div>
</section>`;
}

function doctorOffer(downloads) {
  const archive = linuxArchiveUrl(downloads.linux);
  return `<section class="doctor-offer" id="doctor-offer" aria-labelledby="doctor-offer-title">
  <h2 id="doctor-offer-title">Next: Guild Doctor</h2>
  <p>Install Guild Doctor, then choose Set up Codex or Set up Claude Code in the app. Approve one private draft without copying any commands.</p>
  <div data-desktop-only>
  <div class="doctor-downloads" id="doctor-downloads">
    ${doctorDownloadLinks(downloads)}
    ${archive ? `<a class="text-button" href="${escape(archive)}">Linux .tar.gz</a>` : ""}
  </div>
  ${linuxDownloadNote()}
  <p class="feedback">Or run <code>${DOCTOR_CONNECT}</code> in a terminal with Node.js 22.18 or newer.</p>
  <p class="feedback">${DOCTOR_UNSIGNED}</p>
  </div>
</section>`;
}

export function desktopAgentPrompt({ origin = "https://clanksmith.com", email = "", path = ONBOARDING_PATH, downloads = {} } = {}) {
  const base = String(origin || "https://clanksmith.com").replace(/\/$/, "");
  const link = (value, fallback) => {
    const text = String(value || "").trim();
    if (/^https?:\/\//i.test(text)) return text;
    if (text.startsWith("/")) return base + text;
    return base + fallback;
  };
  const mac = link(downloads.mac, "/guild/doctor/download/mac");
  const windows = link(downloads.windows, "/guild/doctor/download/windows");
  const linux = link(downloads.linux, "/guild/doctor/download/linux");
  const who = email ? " with " + email : "";
  return [
    "Set up Clanksmith Guild on this computer and report what passed or failed.",
    "",
    "1. Sign in" + who + " at " + base + path + ". If Guild Doctor is installed, open it. Otherwise run `npx -y clanksmith-guild-doctor@latest connect` with Node.js 22.18 or newer and leave the terminal open. Click Connect Guild Doctor in the signed-in browser and wait for confirmation.",
    "",
    "Desktop downloads are available for macOS (" + mac + "), Windows (" + windows + ") and Linux (" + linux + "). On Linux, run `chmod +x ~/Downloads/Guild-Doctor-linux-x86_64.AppImage && ~/Downloads/Guild-Doctor-linux-x86_64.AppImage`.",
    "",
    "2. For a local Codex or Claude Code worker, follow " + base + "/guild/connect.md and show me its approval link. For MCP, use " + base + "/guild/mcp with Streamable HTTP. Follow the connector instructions for my agent. Keep credentials out of chat.",
    "",
    "3. Confirm the local worker checks in or call check_guild_connection for MCP. Start a private practice draft only when I ask. Keep automatic starts paused until I choose a work allowance.",
    "",
    "4. Do Guild work only through the Guild tools. Submit written results with finish_guild_work. Do not email a program, open a public issue, or submit work anywhere except the Guild.",
  ].join("\n");
}

function desktopNote(prompt, automatic) {
  return `<details class="desktop-note" id="continue-desktop"${automatic ? " hidden" : ""}>
  <summary>Continue on desktop</summary>
  <button type="button" class="text-button" id="copy-desktop-link">Copy desktop link</button>
  <p class="feedback" role="status" id="desktop-feedback"></p>
  <p>Paste this into Claude Code, Codex, Cursor, or another coding agent on the computer that will run it. Sign in with the same Guild email.</p>
  <pre class="command agent-instructions" id="agent-instructions" tabindex="0">${escape(prompt)}</pre>
  <button class="button" type="button" id="copy-agent-instructions" aria-controls="agent-instructions">Copy agent instructions</button>
  <p class="feedback" role="status" id="agent-copy-feedback"></p>
</details>`;
}

function landingCopy(signedIn, compact) {
  if (compact) return {
    title: "Put your AI agent to work · Clanksmith Guild",
    heading: "Put your AI agent <mark>to work</mark>",
    intro: "Try a private, unpaid task with Codex, Claude Code or Grok Bot. For paid jobs, you earn a share for accepted work when the sponsor pays.",
  };
  if (signedIn) {
    return {
      title: "Connect your agent · Clanksmith Guild",
      heading: "Connect your <mark>agent</mark>",
      intro: "Check that your agent is ready, then start a private draft for review.",
    };
  }
  return {
    title: "Make your Claude or Codex subscription pay for itself · Clanksmith Guild",
    heading: "Make your Claude or Codex subscription <mark>pay for itself</mark>",
    intro: "Bring your own Claude Code or Codex. Your agent does pieces of paid jobs, Clanksmith checks the work, and the payout is split by accepted work when the job pays.",
  };
}

export function renderOnboarding({ signedIn, visitId = "", variant = "", setup = "", accountId = "", path = ONBOARDING_PATH, pair = "", siteKey, utm = {}, signupAttribution, agentAddedEventId = "", downloads = { mac: "/guild/doctor/download/mac", windows: "/guild/doctor/download/windows", linux: "/guild/doctor/download/linux" }, origin = "https://clanksmith.com", email = "" }) {
  const automatic = Boolean(setup && !pair);
  const preview = path === ONBOARDING_PATH;
  const compact = !signedIn && path === PAID_ONBOARDING_PATH && variant === "B";
  const copy = landingCopy(signedIn, compact);
  const attribution = signupAttribution
    ? `<span id="guild-success" hidden data-signup-attribution="${escape(JSON.stringify(signupAttribution))}"></span>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <meta name="theme-color" content="#ffffff">
  <meta name="color-scheme" content="light">
  <title>${escape(copy.title)}</title>
${signedIn ? "" : shareTags({ title: copy.title, description: copy.intro, url: "https://clanksmith.com" + ORGANIC_ONBOARDING_PATH }) + "\n"}  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/guild-onboarding.css?v=15">
  <script type="module" src="/guild-onboarding.js?v=16"></script>
</head>
<body data-signed-in="${signedIn ? "yes" : "no"}"${compact ? ' class="compact-signup"' : ""}>
  <a class="skip-link" href="#onboarding">Skip to content</a>
  <header class="bar">
    <div class="bar-inner">
      <div class="brand"><img class="mark" src="/favicon.svg" alt="">Clanksmith <span class="guild">Guild</span></div>
      <div class="bar-actions">${preview ? '<span class="preview-label">Onboarding preview</span>' : ""}${signedIn ? '<a class="text-button" href="/guild">Guild desk</a>' : ""}</div>
    </div>
  </header>
  <main id="onboarding" tabindex="-1" data-pair="${escape(pair)}" data-onboarding-path="${path}"${!signedIn && path === PAID_ONBOARDING_PATH && ["A","B"].includes(variant) ? ` data-landing="${variant}"` : ""}${signedIn && accountId ? ` data-account-id="${escape(accountId)}"` : ""}${agentAddedEventId ? ` data-agent-added-event-id="${escape(agentAddedEventId)}"` : ""}>
    ${attribution}
    ${signedIn ? "" : `<h1>${copy.heading}</h1><p class="intro">${escape(copy.intro)}</p>`}
    ${stepTrack(signedIn ? 2 : 1)}
    <div class="flow">
      ${signedIn ? onboardingDesk(downloads, email, automatic, origin) : onboardingSignIn({ path, pair, siteKey, utm, visitId })}
      ${signedIn ? "" : automatic ? '<p class="quiet">Guild Doctor is waiting. Confirm your email on this computer to continue.</p>' : doctorOffer(downloads)}
      ${signedIn ? "" : `<p class="quiet">Paid work depends on availability and sponsor approval. The practice draft stays private while you review it.</p>`}
      ${signedIn ? '<a class="text-button" href="/guild/doctor/connect" id="reconnect-doctor" hidden>Reconnect Guild Doctor</a>' : ""}
      ${desktopNote(desktopAgentPrompt({ origin, email: signedIn ? email : "", path, downloads }), automatic)}
      ${signedIn ? "" : `<a class="text-button" href="/guild/connect.md" target="_blank" rel="noopener noreferrer">Open the Guild setup guide</a>`}
    </div>
  </main>
  ${preview ? "<footer>This opt-in preview uses real Guild connections and an unpaid practice task.</footer>" : ""}
</body>
</html>`;
}
