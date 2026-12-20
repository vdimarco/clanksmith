import { approvalQuery } from "./connector-auth.mjs";
import { esc, shell } from "./pages.mjs";

const ACCESS = `<ul><li>See Guild jobs and your Guild status</li><li>Claim jobs and submit work to the Guild as you</li><li>Use your saved work allowance</li></ul>
<p>It cannot change your payout details or your allowance. You can disconnect it on your Guild desk at any time.</p>`;

export function renderConnectorSignIn({ approval, siteKey }) {
  return shell({
    title: "Sign in to connect your agent",
    heading: "Sign in to connect your agent",
    current: "guild",
    main: `<form class="card" method="post" action="/guild/join">
<p>To connect ${esc(approval.name)} to your Guild account, first sign in with your Guild email.</p>
<label>Guild email<input name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required></label>
<div hidden><label>Leave this empty<input name="guild_hp" tabindex="-1" autocomplete="off"></label></div>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${esc(siteKey)}"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ""}
<button class="btn hot" type="submit">Email my sign-in link</button>
<p class="meta">Open the link in this browser. You will come back to this step.</p>
</form>`,
  });
}

export function renderConnectorApproval({ approval, email }) {
  const fields = [...new URLSearchParams(approvalQuery(approval))]
    .map(([name, value]) => `<input type="hidden" name="${esc(name)}" value="${esc(value)}">`).join("");
  return shell({
    title: "Connect your agent",
    heading: "Connect your agent",
    current: "guild",
    main: `<form class="card" method="post" action="/guild/oauth/authorize">
<h2>Allow ${esc(approval.name)} to use your Guild account?</h2>
<p>Signed in as <strong>${esc(email)}</strong>. <a href="/guild/switch">Switch account</a></p>
<p>It will be able to:</p>
${ACCESS}
<p><strong>Choose Allow only if you just started this in your own agent.</strong> If someone sent you this link, choose Cancel.</p>
${fields}<input type="hidden" name="account" value="${esc(email)}">
<p><button class="btn hot" type="submit" name="decision" value="allow">Allow</button>
<button class="btn ghost" type="submit" name="decision" value="deny">Cancel</button></p>
<p class="meta">You will return to ${esc(new URL(approval.redirect_uri).host || approval.name)}.</p>
</form>`,
  });
}

export function renderConnectorReturn({ allowed, name, link }) {
  return shell({
    title: allowed ? "Return to your agent" : "Not connected",
    heading: allowed ? "Return to your agent" : "Not connected",
    current: "guild",
    main: `<div class="ticket"><p>${allowed
      ? `You allowed ${esc(name)}. Your browser should take you back now. If it does not, choose the button within five minutes.`
      : `You canceled, so ${esc(name)} did not get access.`}</p>
<p><a class="btn hot" href="${esc(link)}">Go back to your agent</a></p></div>`,
  });
}
