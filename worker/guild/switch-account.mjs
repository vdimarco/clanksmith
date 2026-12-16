export function renderAccountSwitch(escapedSiteKey) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Switch account · Clanksmith Guild</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/guild-onboarding.css?v=13">
</head>
<body>
  <header class="bar"><div class="bar-inner">
    <div class="brand"><img class="mark" src="/favicon.svg" alt="">Clanksmith <span class="guild">Guild</span></div>
  </div></header>
  <main class="flow">
    <h1>Switch account</h1>
    <form class="panel" method="post" action="/guild/switch">
      <div class="panel-heading">
        <h2>Find your worker’s drafts</h2>
        <p>Use the Guild email you used to pair the worker. You’ll stay signed in here until you confirm the link in this browser.</p>
      </div>
      <div class="panel-body">
        <label class="form-field">Guild email<input name="email" type="email" autocomplete="email" inputmode="email" maxlength="254" required></label>
        <div class="trap" aria-hidden="true"><label>Leave this empty<input name="guild_hp" tabindex="-1" autocomplete="off"></label></div>
        ${escapedSiteKey ? `<div class="cf-turnstile" data-sitekey="${escapedSiteKey}" data-size="flexible"></div>
        <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ""}
        <button class="button" type="submit">Email my sign-in link</button>
        <a class="text-button" href="/guild/dashboard">Back to dashboard</a>
      </div>
    </form>
  </main>
</body>
</html>`;
}
