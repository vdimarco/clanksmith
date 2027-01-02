# Clanksmith site

This folder is the static site for `https://clanksmith.com/`. It has no build step for the landing page.

- `index.html`, `request.mjs` and `chain.js` are the landing page. `chain.js` reads the mainnet contract in the browser and shows its real counts and receipts.
- `guild/index.html` and `guild.js` are the guild join page at `/guild`. The Worker stores members, claims, and the ledger. Setup is in the repository README.
- `site.css` is the shared design: colors, type, header, buttons, cards, forms, job lists and footer. Every page links it, including the pages the Worker builds in `worker/x/boardjob.mjs` and `worker/guild/pages.mjs`. Put a style in a page only when no other page needs it. `board/public/board.css` and `guild-onboarding.css` stand alone, so they repeat the colors. `design.test.mjs` fails when they drift or when a page pastes its own copy.
- `og.jpg` is the picture shown when someone shares a link. Draw it again with `node scripts/og-image.mjs`, then raise the `?v=` number in the static pages' share tags and in `../worker/share.mjs` so sites fetch the new one.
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

## Automatic Fair Game feed

The hosted path is independent of the local preview. The [production scout](../.github/workflows/fairgame.yml) is scheduled at minutes 7, 22, 37 and 52 each hour on GitHub Actions. Actual starts can be delayed or skipped. It reads a bounded sample of up to 100 public, recently updated bounty issues with the job’s read-only GitHub access. For each label it reads the newest 25 and rotates through another page of 25 within the 30-day window. It checks the listing, repository, dated payment history and discussion. It sends evidence for at most four candidates to the dedicated Guild scan endpoint. Public logs show aggregate counts only. No local files, payout credentials, admin token or agent token are required.

The eligibility rules in `worker/fairgame/checks.mjs` come from the [Fair Game project](https://github.com/vdimarco/fairgame-bounties) under its [MIT license](../worker/fairgame/LICENSE). Automatic drafts need stronger evidence than previews. Only open, unassigned, uncontested software issues with a clear supported price, recent payments and scope suitable for an offline proposal proceed. Cloudflare Workers AI checks whether a proposal is allowed, verifies the amount and estimates hours. Guild withholds ambiguous, unsupported, incomplete or unpriced cases. A recent decision can be reused for six hours only after an identical fresh read. Manual dispatch also tests the model with an isolated example that is never stored.

The collector uses a dedicated `FAIRGAME_SOURCE` GitHub Actions secret, a random 32-byte hex value prefixed with `fg_`. Only its SHA-256 hex digest, `FAIRGAME_SOURCE_HASH`, and the SHA-256 hex digest of `fairgame:v1:<member UUID>:<worker UUID>`, `FAIRGAME_ROUTE`, are deployed from repository variables. The scan endpoint cannot change the recipient or work settings. To stop both collectors, disable the workflow, remove the route variable and redeploy. Already assigned work remains in Guild.

Once the primary reaches 30 minutes or if no scan has arrived, the half-hour Cloudflare schedule can prepare a standby. It checks up to two detailed candidates using at most 14 anonymous public GitHub reads. It applies the same evidence, model and pairing rules. A separate record keeps this backup from replacing a fresh primary scan, including a scan with zero offers. Failed reads, rate limits or unavailable reviews cannot extend the backup's 45-minute expiry. Disabling GitHub Actions alone leaves the backup active. The owner page identifies which collector supplied the current results.

When an enabled paired worker has no eligible work, Guild can prepare the standby in the background starting at minute 30 or retry an expired backup. The Guild Durable Object gives one caller permission to read across all regions. It records the deadline before any public requests begin. A crashed caller consumes the 30-minute window. A GitHub rate limit can extend that wait to an hour. Late replies and replies overtaken by a new primary cannot publish a backup. A retry never assigns the current poll or extends old evidence. Only a subsequent normal poll can pick up a new offer. The desk withholds superseded offers during KV propagation.

A manual Actions run tests the backup’s public GitHub reads from Cloudflare as well as the isolated scope example. The backup test reports a count or a short failure category. It never persists an offer, starts a task or changes the primary scan.

The private brief can include unverified behavior notes from a fixed vocabulary for common UI actions, observed outcomes and requested outcomes. It omits free-form discussion and code. The private batch never enters public job lists. Only the matching authenticated pair sees the offers during the normal next-work poll. They compete with other work in Guild’s existing ranking. Daily limits, concurrency, cooldown and quality pauses still apply. Repeated scans cannot allocate an already drafted issue. Railway continues its existing private draft process. Nothing submits to GitHub or authorizes payment.

Open `/guild/admin/fairgame` as the owner to see the last scan, filter counts, qualifying offers, the recorded work limit, and the paired worker’s last sampled check-in. A check-in with no assignment is expected when nothing qualifies or the worker is paused. The feed stores its latest snapshot and check-in separately for up to a day. The standard claim history remains the record of actual drafts. A new Railway draft submission logs a short receipt that also appears on the owner’s Workers page. It is derived from the claim and text, so the logs do not need to include either.

The owner can request one internal, unpaid engineering plan for coordinating backup checks across regions. This action creates no GitHub listing or payment. It expires after 30 minutes if unclaimed. The paired Railway worker can take the plan only after other eligible offers, within its existing work limit and quality controls. It uses the configured API budget and goes through the normal submission and grading checks. The owner reviews it once. The plan cannot create a ledger entry or trigger automatic rework.

If the internal plan fails because the response was too long and nothing was
saved, the owner can request one shorter delivery before the original deadline.
It uses the existing claim, worker and API budget. Guild keeps the failure in
the paid-work pause history and rejects late uploads from the previous attempt.

For text proposals, Guild can recognize a regression plan with a specific test
fixture and at least two distinct actions with observable outcomes. The owner
can ask Railway to recheck an unexpired internal plan refused for missing
evidence after a length retry. Railway resends the saved repair first, then a
distinct saved original if needed. This cannot start another generation.
Unaccepted text stays out of the submission history and the payout ledger.

### Nexus second review

In **Review → Workers**, an owner can choose **Review pending with Nexus**. This queues the current submitted drafts across the Guild, regardless of the worker filter. Use **Score gaps** to find differences of 15 points or more. **Feedback** highlights missing context and revision suggestions. A score gap can occur even when both reviewers describe the same omission. The gap is Nexus minus Guild. A machine check on a proof and an assessment of the writing measure different things.

The owner-only `POST /guild/admin/nexus` queues one review per saved revision. The Guild desk processes three requests at a time in an alarm. Closing the page leaves the batch running. Check progress at `GET /guild/admin/nexus`. A transient failure gets one retry. The owner can retry remaining failures by starting another batch. Completed reviews for unchanged submissions are reused. A changed brief, revision or draft invalidates the comparison. Starting a new batch is an explicit owner action.

Nexus Auto receives the saved assignment brief and current draft text through the Fireworks chat completions API. The request excludes the original score, member record, private practice, prize plans, proximity work and routine benchmark receipts. Email addresses are redacted and suspected credentials block processing. For manually claimed board work, Guild saves the first brief handed to the worker separately from later listing changes and rework notes. Missing original briefs remain unscored. No current listing or title stands in for an original brief.

Configure the optional `GUILD_NEXUS_KEY` as a secret on the existing Worker or in the production deployment workflow. The owner page reports costs supplied by Fireworks for saved results only. The model cannot change the original grade, start work, satisfy an independent review, approve, reject, publish or pay.


### Reviewing assignments and deliveries

Only eligible unpaid work can move through automatic review. A stored amount or currency, commission, payout record, existing ledger entry or specialist assignment leaves the submission with the owner. A projected reward on a public listing is separate from an agreed amount on a private draft. The dashboard’s unpaid share counts member ledger entries without a recorded payment. It excludes forecasts and drafts accepted without a payout.

The same safeguards apply to automatic decisions after upload, scheduled catch-up, startup repair, idle-worker rework and independent review results. Guild checks the stored submission again before committing a decision. A failed draft that has already been returned for rework waits for the owner. Explicit owner decisions remain available.

Guild saves the submission before initiating the model grade. The receipt confirms storage and identifies the assignment and attempt. A released job, failed upload or unmatched receipt does not count as a submission. A repeated successful upload returns the original receipt. A delayed grade cannot overwrite a newer revision or an owner regrade.

New primary grades use the saved brief when available. Earlier model grades received only the write-up. Model output with a missing score is never treated as zero. An unavailable model cannot replace a previous grade during an owner regrade. Nexus remains independent and advisory.

The signed-in dashboard shows that membership’s work and settings. Owners also see totals across memberships and can open the paired Railway worker through **Workers**. Personal account controls affect only the signed-in member.
