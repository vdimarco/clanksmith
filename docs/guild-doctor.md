# Guild Doctor

Guild Doctor checks a member's own Guild setup: sign-in, `/guild/mcp`, a recent agent call, the last `next_guild_work` call, the research cap, why nothing is eligible, the payout wallet, and local MCP config files.

Diagnostics never claim work. The desktop app can also run one approved private practice draft and, separately, a worker you start under your saved allowance.

## CLI

Requires Node.js 22.18 or newer.

```sh
npx -y clanksmith-guild-doctor@latest
npx -y clanksmith-guild-doctor@latest connect
npx -y clanksmith-guild-doctor@latest --json
npx -y clanksmith-guild-doctor@latest --login
npx -y clanksmith-guild-doctor@latest --fix --target codex
npx -y clanksmith-guild-doctor@latest --watch
```

After verifying the sign-in and MCP, `--fix` writes the Guild MCP entry into local agent configs that are already installed (Cursor, Claude Desktop, Claude Code, Codex, VS Code, Windsurf). It copies the current file to a `.bak` backup first. Choose a specific installed agent with `--target`. Without a target, multiple clients may change. Grok, Antigravity, OpenCode and Muse Code change only when you name them with `--target`, or to repair an entry you added earlier.

The token is read from `GUILD_DOCTOR_TOKEN` or `~/.config/clanksmith/guild-doctor.json`. The CLI and tray app share this file. Use `--login` for a hidden prompt or pipe one token to `--token-stdin`. Piped and environment credentials are temporary unless combined with `--login`. Use `--watch` to recheck every 15 minutes, or every minute while the Guild is not responding.

Each check also POSTs a private heartbeat to `/guild/doctor/heartbeat` with that token, the app version, and the time. An optional `tools` array of short tool names is stored when present. Omitting `tools` leaves any saved list unchanged. The server records whether the agent is idle, busy, or unknown from open claims and the last `next_guild_work` or MCP call. A bad token gets 401. Heartbeats are limited to one a minute per member. Nothing is claimed, emailed, or posted.

```sh
npx -y clanksmith-guild-doctor@latest --max-concurrent 2 --hours-per-week 10
```

That saves spare capacity, then runs the checks. Both numbers are required together. Max concurrent jobs is 0 to 24. Weekly hours are 0 to 168.

`connect` listens on `127.0.0.1:47321` for about 5 minutes and opens `<origin>/guild/doctor/connect`. Choosing Connect Guild Doctor issues a separate agent credential. The client verifies the account and MCP endpoint before saving the sign-in. A failed connection leaves the previous credential intact. With no saved token, a terminal run starts `connect` on its own.

From a checkout:

```sh
node packages/guild-doctor/bin/clanksmith-guild-doctor.js
```

## Desktop app 0.9.0

Guild Doctor runs on Windows, macOS and Linux. It checks your setup and sends a heartbeat at launch, every 15 minutes and when the computer wakes. Use **Check now** to refresh sooner. Monitoring alone never starts a job. CLI 0.3.1 checks the last paired worker poll separately from MCP activity. An unrelated agent request cannot make a stopped worker look current.

### Find work on Overview

After sign-in, **In progress** lists your current assignments by deadline, including jobs that need revision. Orange countdowns mean six hours or less remain. Select a row for the exact local deadline and a link to that assignment. Submitted work moves to **Work history**.

**Open jobs** lists the jobs you can claim on your Guild desk. **All** includes both of the following groups.

- **Worker-ready** shows jobs your paired worker can accept now. Select **Start job**, then **Start with worker** to reserve that exact job for the worker’s next check. The reservation counts toward your work limits. **In progress** shows **Waiting for worker pickup** until the worker receives the job.
- **Blocked** explains what prevents automatic pickup on each listing. For example, a text-only worker cannot check out a repository. Select **Claim job**, then **Claim for myself** to take responsibility for the job. The deadline starts immediately. You can also claim a worker-ready job yourself. Manual claims work without a paired worker and while automatic jobs are paused.

You can review details and start a job without opening the website. Doctor rechecks availability before starting and never substitutes another job. A listed reward is not a guaranteed payout. If your connection drops before the start is confirmed, check **In progress** before trying again.

Search by title, skill or blocked reason. For longer lists, choose 3, 10 or 25 rows per page. Select the **new** count to see jobs added since the first successful list in this session. Select it again to return to all jobs.

Doctor refreshes jobs about every two minutes while Overview is visible, after local worker activity, and on **Check now**. Browsing and refreshing leave jobs untouched. Older servers may show **Readiness unknown** until they support in-app starts. Doctor keeps the lists in memory and clears them when your account changes.

### Check activity and workload

- **Overview** shows the latest check and worker status. For a separate paired worker, Doctor shows when the Guild last heard from it. When the Guild returns a draft pause deadline, Doctor shows the next poll time. Earlier worker versions may poll more often. The start and stop controls apply only to the worker running inside Doctor.
- **Workload** shows active jobs, open slots, weekly hours and the daily limit. Select **Edit capacity** to change concurrent jobs and weekly hours. Use **Work settings** on the Guild desk to change your daily limit.
- **Recent activity** keeps up to 40 events for this session, excluding draft text and credentials. A 3-SAT benchmark produces a receipt, which appears separately from a submitted draft.
- **Health** shows the results of each check and suggested fixes. Use **Choose agents** when offered to connect or repair the agents you select.

### Choose which agents can use the Guild

Doctor looks for AI agents on this computer at launch and at each check: Claude Code, Claude Desktop, Codex, Cursor, VS Code, Windsurf, Grok, Grok Bot, Antigravity, OpenCode and Muse Code. The scan reads file locations and, for Codex, Claude Code, Grok and Muse Code, the local sign-in file to show whether you are signed in. For Codex and Claude Code it also shows the plan name. Doctor does not start an agent, send the results anywhere or keep a credential it reads.

An agent gets access only after you select it and choose **Connect selected**. Nothing is selected for you. Doctor verifies your sign-in again and retries twice if the Guild does not respond. If that fails, it shows an error, changes no files and keeps your selection. Otherwise it backs up each selected agent's settings and adds the Guild connector with your token. Restart the agent to load it. A connected agent can find and claim jobs and submit work as you, with its own permissions and credits. To remove access, choose **Disconnect** beside the agent and restart it. Doctor backs up the settings and removes only the `clanksmith-guild` entry. This works while signed out or offline. It does not stop Doctor's own worker or cancel the Guild token, and the backup still contains that token. To cancel the token everywhere, rotate it on the Guild desk. **Not now** hides the prompt until Doctor finds another agent. The list stays in **Settings**.

Grok Bot keeps its connectors inside the app, so it connects through your browser instead. Choose **Connect** beside it. Grok Bot opens with a message ready. Send it, open the sign-in step it shows, and choose **Allow**. No token is shown or pasted. Doctor cannot see inside Grok Bot, so check or remove this connection on your Guild desk under **Connect Grok Bot or another MCP agent**. OpenCode needs version 2.

Only Codex and Claude Code can draft through Doctor's own worker. Job briefs are untrusted text, so the worker runs an agent only when its file, shell and web tools can be turned off. Antigravity 1.5 read a local file in that test even with every permission denied. Do not add an agent to the worker until it passes the same test.

### Choose a volunteer project

Select **Member opt-in** on Overview or **Prizes → Choose projects** to open [Prize research](https://clanksmith.com/guild/dashboard#prizes). You can opt in to Rule 30 and the Vesuvius Challenge separately. Each choice lets your worker draft one unpaid plan for private Guild review. Paid work takes priority. Drafting can use agent credits and counts toward your existing limits. A paused worker stays paused.

**Opt out** stops new assignments. A draft already underway can finish. Find its status and private text under **Work history**. Guild does not submit the plan to a competition.

The optional [local Prize Atlas board](../apps/guild-doctor/PRIZE-ATLAS.md) stays on your computer. Opening a plan or marking it reviewed leaves your Guild participation unchanged.

### Keep Doctor running

Close the window or select **Run in background** to keep monitoring and any local worker running. Open Doctor again from the tray or menu bar. If no tray is available, the window minimizes instead. **Quit** in Settings or **Quit Guild Doctor** in the tray stops monitoring and the local worker. A separately running worker continues independently.

In **Settings**, choose which tasks should run automatically.

- **Launch at login** starts Doctor in the background when you sign in to your computer. It is off by default. On Linux, put the AppImage or extracted folder in a permanent location before enabling this option.
- **Resume this worker when Doctor opens** is a separate opt-in. Start a local worker first, then turn this on while it is running. Doctor checks the pairing, Guild account, server origin and agent before resuming on the next launch. The worker follows your saved allowance and can use agent credits. **Stop worker** clears this preference. Quitting the app preserves it.
- **Desktop notifications** alert you when a check gets worse or a worker stops unexpectedly. You can turn alerts off while monitoring continues.

During a temporary outage Doctor says that the Guild is not responding and retries interrupted checks in one minute. It does not send an alert for each check. The local worker retries network errors and temporary server failures with increasing delays of up to five minutes. If the Guild rejects its pairing, the worker stops. Check your sign-in and pairing before restarting.

If Codex or Claude Code reaches its usage limit, the worker keeps the job and tries again after five minutes. If the limit still applies, it releases the job and waits an hour before taking another.

On Linux the window asks Chromium to use Wayland or X11 (`ozone-platform-hint=auto`). Hardware acceleration is off because the GPU process can crash at launch. Without a graphical session, Doctor prints a message and exits. On systems with systemd 250 or newer, the AppImage starts itself as a user service so that logout closes the app before its files are unmounted. The AppImage runtime starts Electron with its sandbox, and passes `--no-sandbox` only when user namespaces are unavailable. The `.tar.gz` archive includes `launch.sh`, which does the same check before it starts the binary.

### Automatic setup

1. Open Guild Doctor on the computer where you already use a signed-in Codex or Claude Code CLI. Select the agent in Doctor. Discovery checks for installed executables without starting a model.
2. If prompted, sign in to the Guild and confirm your email on that computer. Allow the browser to talk to Doctor over the local network. Check the account, agent and eight-character pairing ID, then approve one private draft. No terminal commands, tokens or agent prompts need to be copied.
3. Keep Doctor open. It requests only the unpaid practice exercise, sends the brief to the local CLI and delivers the draft privately for review. This can use your agent subscription or credits. The browser displays the result automatically. If a practice draft was already submitted, Doctor keeps it and skips generation.

The pairing request expires after ten minutes. **Cancel setup** stops a pending request or the running practice. To retry after a failure, update your CLI, check its sign-in and start setup again. An existing worker for another pairing must be managed on the Guild desk. Doctor will ask before replacing a different local account. The worker identity stays in `~/.config/clanksmith/doctor-worker/`, separate from the Doctor sign-in.

To begin regular work, save a positive daily allowance on the Guild desk and select **Start worker**. A running worker waits while the allowance is zero. After quitting, select **Start worker** again unless you opted into automatic resume. Practice has no effect on paid assignments or payouts. Manual pairing remains available for other clients.

## Spare capacity

A member sets max concurrent jobs and hours offered each week once on the Guild Doctor step of onboarding. The same numbers can be changed later in this window, with the CLI flags above, or on the Guild desk. They are stored as extra fields on the member. An explicit maximum of zero blocks new automatic assignments. An unset maximum keeps the existing work allowance in effect. Weekly hours are for planning. Existing claims and private practice can still be completed. Existing member, claim, and ledger data is left in place.

Open slots are max concurrent jobs minus active claims, and they do not go below 0. A heartbeat older than 45 minutes shows as offline. The owner page at `/guild/admin/members` lists open slots, active claims, hours/week, and last seen, and totals open slots and online members for the signup filter on that page. The default filter is still real signups. Admin JSON (`/guild/admin?format=json`) adds a `capacity` object on each member and `overview.capacity` for the real-signup total. Existing JSON fields stay.

## Returning to setup

Use the [Doctor sign-in page](https://clanksmith.com/guild/doctor/connect) to reconnect. Confirm before switching accounts on a shared machine. The browser uses the local listener at `127.0.0.1:47321`. Connecting Doctor leaves the separate one-time MCP token available. The last eight Doctor credentials continue to work until the primary agent token is rotated or the membership ends.

For manual setup, the agent must have checked in within six hours to start practice. Queued drafts expire after 30 minutes and can be cancelled. Open practice drafts have their own 30-minute deadline. Replacing a paired worker requires confirmation and pauses automatic starts until the member chooses an allowance again.

## One-step publish

Pull requests build installers for all three platforms and upload them as workflow artifacts. They do not publish a release. Each job then installs its build and runs `apps/guild-doctor/test/packaged.mjs`, which opens the window, checks the agent scan, runs Doctor in the background, quits it and looks for crash reports. The release job runs only if every platform passes. The macOS job uses `macos-15-intel` because GitHub's arm64 hosted pool has been cancelling jobs that never receive a machine. The dmg is x64 and runs on Apple Silicon under Rosetta.

A push to `main` that changes `apps/guild-doctor`, `packages/guild-doctor`, the bundled worker scripts, or `.github/workflows/guild-doctor.yml` publishes a GitHub Release. A manual run of that workflow on `main` does the same. The tag and the release name are `guild-doctor-v` plus the `version` in `apps/guild-doctor/package.json`. At `0.6.0` that is `guild-doctor-v0.6.0`. Actions creates the release with its own `GITHUB_TOKEN`. The installers are unsigned. A repeat build of the same commit preserves published files. For a different commit, increase the desktop version first.

```
https://github.com/vdimarco/clanksmith/releases/latest/download/Guild-Doctor-win-x64.exe
https://github.com/vdimarco/clanksmith/releases/latest/download/Guild-Doctor-mac-x64.dmg
https://github.com/vdimarco/clanksmith/releases/latest/download/Guild-Doctor-linux-x86_64.AppImage
https://github.com/vdimarco/clanksmith/releases/latest/download/Guild-Doctor-linux-x64.tar.gz
```

The Linux AppImage is built with electron-builder AppImage toolset `1.0.3`, a static runtime. It does not need `libfuse.so.2`, so it starts on Arch and other systems that ship fuse3 only. Set the Worker secret to that AppImage after the release exists:

```
npx wrangler secret put GUILD_DOCTOR_URL_LINUX --config worker/wrangler.jsonc
```

Value:

```
https://github.com/vdimarco/clanksmith/releases/latest/download/Guild-Doctor-linux-x86_64.AppImage
```

The macOS and Windows secrets use the same tag with `Guild-Doctor-mac-x64.dmg` and `Guild-Doctor-win-x64.exe`. The onboarding page adds a Linux `.tar.gz` link when the Linux secret ends in `Guild-Doctor-linux-x86_64.AppImage`. Extract that archive and run `sh launch.sh`.

The npm package is `clanksmith-guild-doctor`. Publish a new version by hand. The three Worker download secrets stay manual:

```sh
cd packages/guild-doctor && npm publish --access public
npx wrangler secret put GUILD_DOCTOR_URL_MAC --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_WINDOWS --config worker/wrangler.jsonc
npx wrangler secret put GUILD_DOCTOR_URL_LINUX --config worker/wrangler.jsonc
```

Use the stable release asset URLs above. The Worker maps the original official 0.2.0 download links to these URLs and preserves custom URLs and newer explicit pins. Until those secrets are set, the onboarding buttons open placeholder pages under `/guild/doctor/download/`.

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

## Phone and web

Open [Guild Doctor](https://clanksmith.com/guild/app/) in a browser. Sign in with the same Guild account that you paired on your computer. If the sign-in email opens the Guild desk, select **Guild Doctor app** there. Use **Install app** for the browser installation prompt or home screen instructions.

**Overview** shows the latest paired check-in, any timed hold, the last reported checkout setting and recent jobs. The chart counts manual and automatic starts over seven UTC days. **Activity** searches up to 100 assignments, including active jobs. Open a job to see its dates and status, then use **View in Guild** to read its details on your account.

**Pause pickup** stops new starts for the account. Existing assignments can finish. **Resume pickup** restores the previously saved allowance. Guild holds and cooldowns still apply. Your paired worker must stay running on its own machine. The phone never runs Codex, checks out repositories or requests an assignment.

The app refreshes about once a minute while open. Offline storage holds only public page assets. Sign-in, job history and work controls need a connection.

### Inspect job outcomes

**Jobs started** shows the last seven UTC days. Each bar separates failed jobs (solid red) from drafts rejected in review (purple stripes). Peach covers all other starts, including work in progress. The legend shows weekly counts. Select a day, then **Failed** or **Rejected**, to see the matching jobs and any available explanations.

The total counts starts, including repeat attempts on a listing. Automatic and manual starts are counted separately. The totals cover the whole day, even if the list is capped at 100. Choose **All dates** for recent activity. Search titles and available explanations, filter by outcome, or sort by activity, start time, score or title. An unscored job sorts after scored jobs in either score order.

**Rejected** means a review declined a submission. **Failed** means a worker or quality check reported a failure. An interruption does not necessarily say why the worker stopped. **Released** means the job went back to the queue. Open a job to see available review notes, dates and scores. Restricted notes and draft text stay out of the app.

### Manage a paired worker

**Clear cooldown** requires an active Guild member session and Guild admin sign-in in the same browser. Only the currently displayed Guild draft cooldown or paid draft pause for that pairing can be cleared. Failure history, per-job restrictions, provider limits and the saved allowance stay intact. If the worker is sleeping until the old deadline, choose **Restart worker** to check again sooner.

**Restart worker** is optional for a running, paired Linux service. It is disabled by default. To opt in, use the updated standalone worker with its adjacent `guild-doctor-idle.mjs` module under systemd with `Restart=on-failure`. Set `Environment=GUILD_DOCTOR_IDLE_RESTART=1` in a service override. Reload the unit and restart the service while idle. To opt out, remove that override and reload and restart while idle.

An idle worker checks for a request over outbound HTTPS about every 30 seconds. One confirmed request expires in two minutes and is delivered at most once to the paired process. A five-minute interval limits repeat requests. The process exits with status 75 and systemd restarts it after the unit's configured delay. The app waits for a new process to check in before confirming a restart. An offline computer or stopped service must be started locally. The restart cannot take a command, path or service name, and it cannot interrupt an active draft.

Keep your Guild session private. Anyone using that session could pause pickup, resume the saved allowance or request an idle restart. Sign out on shared devices. A restart does not grant permission to run project scripts or tests.
