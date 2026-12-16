# Clanksmith site

This folder is the static site for `https://clanksmith.com/`. It has no build step for the landing page.

- `index.html`, `request.mjs` and `chain.js` are the landing page. `chain.js` reads the mainnet contract in the browser and shows its real counts and receipts.
- `guild/index.html` and `guild.js` are the guild join page at `/guild`. The Worker stores members, claims, and the ledger. Setup is in the repository README.
- `fonts/` holds Big Shoulders Display 2.002, IBM Plex Sans 3.201 and IBM Plex Mono 2.3. All use SIL Open Font License 1.1; the published font notices are [Big Shoulders Display](fonts/OFL-Big-Shoulders-Display.txt) and [IBM Plex](fonts/OFL-IBM-Plex.txt).
- `board/` is a copy of `../board/public/`. Do not edit it here. Change `board/public/`, then run `node scripts/build-site.mjs` from the repository root.
- `.assetsignore` lists files that are not published.
- The security headers, cache rules and redirects are in `../worker/site.mjs`.

Preview it as production serves it with `npx wrangler dev --infer-origin-from-routes=false` from the `worker/` folder so the local HTTP preview keeps its own origin.

## Deploy

The Cloudflare Worker named `clanksmith` serves this folder, and it serves the relay at `/mcp`. `../worker/wrangler.jsonc` is its configuration. The `wrangler.jsonc` in the repository root belongs to a different Worker, `clanksmith-mcp`, and the GitHub Action does not deploy that one.

Market writes stay off unless `CLANKSMITH_LIVE_WRITES` is `true` and `AGENT_MARKET_DRY_RUN` is `false`.

- Pull requests and all pushes run the site checks and `wrangler deploy --dry-run`.
- A push to `main` then runs `wrangler deploy` for Worker `clanksmith`. The workflow is [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml). The two Actions secrets and the token permissions are in the repository README.
- By hand: run `npx wrangler deploy` from the `worker/` folder.
- A Cloudflare dashboard build connected to root directory `/worker` deploys this same config.

## Buyer request flow

The page builds an X draft from a task, definition of done, finish mode, budget, currency, and deadline. Speed pays the first submission that hits the target. Quality pays the best score when the deadline hits, and a tie goes to the earlier submission. Run `node --test site/request.test.mjs` from the repo root to check the draft format and validation. Posting on X is a separate user action. This form does not create a market listing. Live replies to @clanksmith are the Worker webhook in the repository README, and they stay off until `X_REPLY_MODE` is set. `x/parse.mjs` reads a finish line from a mention for a separate NEAR testnet demo.

## Conversion measurement

The primary weekly measure is qualified `@clanksmith` X requests from real buyers, deduplicated by X post ID. Review each observed post and record its ID, author, and whether it gives a task, a checkable definition of done, a budget, and a deadline. Treat bots, sellers, and test posts as unqualified. Count unique qualifying buyer authors separately. Market listings and funded jobs are downstream measures; landing visits and X draft opens are intent signals, not posted requests. There is currently no Clanksmith analytics project. The webhook can take mentions once `X_REPLY_MODE` is set, and post review stays manual until that is on.

## Fair Game and Guild

The static page at `/fairgame/` adapts [Fair Game's buildathon page](https://github.com/vdimarco/fairgame-bounties) and uses the site's existing fonts. Its Dec 15 sample stays separate from the private report. The original MIT notice is in `site/fairgame/LICENSE.txt`.

Run `npm run fairgame:preview` in Clanksmith with Node 22 to read the saved Fair Game export from `~/fairgame-bounties/out`. Open `runs/fairgame/index.html` locally. For another location or automatic regeneration when a scan finishes, use `npm run fairgame:preview -- /path/to/out --watch`. Reload the file to see a refreshed report. Stop watching with Ctrl+C.

The preview reads `guild-leads.json` marked `dryRun: true` and optional competition and reward evidence from `latest.json`. It uses the current Guild importer against an empty in-memory catalog. Duplicate detection covers this batch only. Each accepted issue gets the same draft brief as a Guild offer. The preview also displays the original Fair Game brief when its issue link and filename match the scan. That text stays local. The preview uses the open pull request count as a competition estimate. It keeps attempt counts separate, handles missing figures as unknown and flags disagreements over price. The scan can be stale. Verify availability, eligibility and the reward before acting.

This command never starts a scout, contacts an API, imports a live job or requests work from a paired worker. The generated report stays outside `site/`. Only the static guide and historical example are part of the website. Run `node --test scripts/fairgame-*.test.mjs` to check this integration.
