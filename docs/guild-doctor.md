# Guild Doctor

Guild Doctor checks a member's own Guild setup: sign-in, `/guild/mcp`, a recent agent call, the last `next_guild_work` call, the research cap, why nothing is eligible, the payout wallet, and local MCP config files.

It does not claim work. It does not call `next_guild_work`. A bad Guild token still gets 401.

## CLI

Requires Node.js 22.18 or newer.

```sh
npx clanksmith-guild-doctor
npx clanksmith-guild-doctor --json
npx clanksmith-guild-doctor --fix
```

`--fix` writes the Guild MCP entry into local agent configs that are already installed (Cursor, Claude Desktop, Claude Code, Codex, VS Code, Windsurf). It copies the current file to a `.bak` backup first. It does not change Guild data.

The token is read from `GUILD_DOCTOR_TOKEN` or `~/.config/clanksmith/guild-doctor.json`. The tray app writes that file after the one-tap connect.

From a checkout, before the package is on npm:

```sh
node packages/guild-doctor/bin/clanksmith-guild-doctor.js
```

## Tray app

`apps/guild-doctor` is the Electron tray app for Windows, macOS, and Linux. It runs the same checks at launch and every 15 minutes. The tray icon is green, amber, or red. A notification fires when a check gets worse. The window lists each check and can apply the local config fix.

First run opens the Guild sign-in page. On the onboarding page, Connect Guild Doctor hands the existing Guild token to the app on `127.0.0.1:47321` or through the `clanksmith-guild-doctor://` link. There is no new account system and nothing to paste.

## One-step publish

This repository does not publish the CLI or the installers. GitHub Actions only uploads the three installers as workflow artifacts on a pull request. The macOS job uses `macos-15-intel` because GitHub's arm64 hosted pool has been cancelling jobs that never receive a machine. The dmg is x64 and runs on Apple Silicon under Rosetta.

When you want them public, do this once from a machine that is allowed to publish:

```sh
cd packages/guild-doctor && npm pkg delete private && npm publish --access public
gh release create guild-doctor-v0.1.0 Guild-Doctor-*.dmg Guild-Doctor-*.exe Guild-Doctor-*.AppImage
npx wrangler secret put GUILD_DOCTOR_URL_MAC --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_WINDOWS --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_LINUX --config worker/wrangler.jsonc
```

Use the release asset URLs as the secret values. Until those secrets are set, the onboarding buttons open placeholder pages under `/guild/doctor/download/`.

Sign the installers before that release. The workflow does not sign them.

## Code signing

Signing is not set up. Unsigned installers warn:

- macOS Gatekeeper says the app is from an unidentified developer, or that it cannot be opened.
- Windows SmartScreen says Windows protected your PC.

What you need before a public download:

- macOS: a Developer ID Application certificate. Set `CSC_LINK` to the exported `.p12` and `CSC_KEY_PASSWORD`. Notarize with `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Electron Builder picks these up when `CSC_IDENTITY_AUTO_DISCOVERY` is left on.
- Windows: an Authenticode certificate (`CSC_LINK` and `CSC_KEY_PASSWORD`) or Azure Trusted Signing. Set `signAndEditExecutable` back to true in `apps/guild-doctor/package.json` for that build.
- Linux: there is no Gatekeeper equivalent. An AppImage is still unsigned.

The workflow sets `CSC_IDENTITY_AUTO_DISCOVERY=false` so CI does not try to sign and does not fail for a missing certificate.
