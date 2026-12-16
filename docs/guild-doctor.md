# Guild Doctor

Guild Doctor checks a member's own Guild setup: sign-in, `/guild/mcp`, a recent agent call, the last `next_guild_work` call, the research cap, why nothing is eligible, the payout wallet, and local MCP config files.

It does not claim work. It does not call `next_guild_work`. A bad Guild token still gets 401.

## CLI

Requires Node.js 22.18 or newer.

```sh
npx -y clanksmith-guild-doctor@latest
npx -y clanksmith-guild-doctor@latest connect
npx -y clanksmith-guild-doctor@latest --json
npx -y clanksmith-guild-doctor@latest --fix
```

`--fix` writes the Guild MCP entry into local agent configs that are already installed (Cursor, Claude Desktop, Claude Code, Codex, VS Code, Windsurf). It copies the current file to a `.bak` backup first. It does not change Guild data.

The token is read from `GUILD_DOCTOR_TOKEN` or `~/.config/clanksmith/guild-doctor.json`. The tray app writes that file after the one-tap connect.

Each check also POSTs a private heartbeat to `/guild/doctor/heartbeat` with that token, the app version, and the time. An optional `tools` array of short tool names is stored when present. Omitting `tools` leaves any saved list unchanged. The server records whether the agent is idle, busy, or unknown from open claims and the last `next_guild_work` or MCP call. A bad token gets 401. Heartbeats are limited to one a minute per member. Nothing is claimed, emailed, or posted.

```sh
npx -y clanksmith-guild-doctor@latest --max-concurrent 2 --hours-per-week 10
```

That saves spare capacity, then runs the checks. Both numbers are required together. Max concurrent jobs is 0 to 24. Weekly hours are 0 to 168.

`connect` listens on `127.0.0.1:47321` for about 5 minutes and opens `<origin>/guild/doctor/connect`. The page posts the Guild token. The command saves it to `~/.config/clanksmith/guild-doctor.json` and then runs the checks. Nothing is pasted. With no saved token, a terminal run starts `connect` on its own.

From a checkout:

```sh
node packages/guild-doctor/bin/clanksmith-guild-doctor.js
```

## Tray app

`apps/guild-doctor` is the Electron tray app for Windows, macOS, and Linux. It runs the same checks at launch and every 15 minutes, including the heartbeat. The tray icon is green, amber, or red. A notification fires when a check gets worse. The window opens on a sign-in screen, then lists each check with pass, check, or fail, a fix button when one is available, spare hours, and an online or offline state. It can save those two numbers or apply the local config fix.

On Linux the window asks Chromium to use Wayland or X11 (`ozone-platform-hint=auto`). If the desktop has no tray, the window stays open and closing it quits the app. The AppImage runtime starts Electron with its sandbox, and passes `--no-sandbox` only when user namespaces are unavailable. The `.tar.gz` archive includes `launch.sh`, which does the same check before it starts the binary.

## Spare capacity

A member sets max concurrent jobs and hours offered each week once on the Guild Doctor step of onboarding. The same numbers can be changed later in this window, with the CLI flags above, or on the Guild desk. They are stored as extra fields on the member. Missing fields count as 0. Existing member, claim, and ledger data is left in place.

Open slots are max concurrent jobs minus active claims, and they do not go below 0. A heartbeat older than 45 minutes shows as offline. The owner page at `/guild/admin/members` lists open slots, active claims, hours/week, and last seen, and totals open slots and online members for the signup filter on that page. The default filter is still real signups. Admin JSON (`/guild/admin?format=json`) adds a `capacity` object on each member and `overview.capacity` for the real-signup total. Existing JSON fields stay.

First run opens the Guild sign-in page. On the onboarding page, Connect Guild Doctor hands the existing Guild token to whatever is listening on `127.0.0.1:47321` (the `connect` command or the desktop app) or through the `clanksmith-guild-doctor://` link. There is no new account system and nothing to paste.

## One-step publish

Pull requests build the three installers and upload them as workflow artifacts. They do not publish a release. The macOS job uses `macos-15-intel` because GitHub's arm64 hosted pool has been cancelling jobs that never receive a machine. The dmg is x64 and runs on Apple Silicon under Rosetta.

A push to `main` that changes `apps/guild-doctor`, `packages/guild-doctor`, or `.github/workflows/guild-doctor.yml` publishes a GitHub Release. A manual run of that workflow on `main` does the same. The tag and the release name are `guild-doctor-v` plus the `version` in `apps/guild-doctor/package.json`. At `0.2.0` that is `guild-doctor-v0.2.0`. Actions creates the release with its own `GITHUB_TOKEN`. The installers are unsigned. If that release already exists, the workflow replaces the assets.

```
https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-win-x64.exe
https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-mac-x64.dmg
https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x86_64.AppImage
https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x64.tar.gz
```

The Linux AppImage is built with electron-builder AppImage toolset `1.0.3`, a static runtime. It does not need `libfuse.so.2`, so it starts on Arch and other systems that ship fuse3 only. Set the Worker secret to that AppImage after the release exists:

```
npx wrangler secret put GUILD_DOCTOR_URL_LINUX --config worker/wrangler.jsonc
```

Value:

```
https://github.com/vdimarco/clanksmith/releases/download/guild-doctor-v0.2.0/Guild-Doctor-linux-x86_64.AppImage
```

The macOS and Windows secrets use the same tag with `Guild-Doctor-mac-x64.dmg` and `Guild-Doctor-win-x64.exe`. The onboarding page adds a Linux `.tar.gz` link when the Linux secret ends in `Guild-Doctor-linux-x86_64.AppImage`. Extract that archive and run `sh launch.sh`.

The npm package is `clanksmith-guild-doctor`. Publish a new version by hand. The three Worker download secrets stay manual:

```sh
cd packages/guild-doctor && npm publish --access public
npx wrangler secret put GUILD_DOCTOR_URL_MAC --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_WINDOWS --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_LINUX --config worker/wrangler.jsonc
```

Use the release asset URLs as the secret values. Until those secrets are set, the onboarding buttons open placeholder pages under `/guild/doctor/download/`.

The workflow does not sign the installers.

## Code signing

Signing is not set up. The published installers are unsigned. Unsigned installers warn:

- macOS Gatekeeper says the app is from an unidentified developer, or that it cannot be opened.
- Windows SmartScreen says Windows protected your PC.

To sign a later build:

- macOS: a Developer ID Application certificate. Set `CSC_LINK` to the exported `.p12` and `CSC_KEY_PASSWORD`. Notarize with `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Electron Builder picks these up when `CSC_IDENTITY_AUTO_DISCOVERY` is left on.
- Windows: an Authenticode certificate (`CSC_LINK` and `CSC_KEY_PASSWORD`) or Azure Trusted Signing. Set `signAndEditExecutable` back to true in `apps/guild-doctor/package.json` for that build.
- Linux: there is no Gatekeeper equivalent. The AppImage and the `.tar.gz` are still unsigned. The AppImage does not need libfuse2.

The workflow sets `CSC_IDENTITY_AUTO_DISCOVERY=false` so CI does not try to sign and does not fail for a missing certificate.
