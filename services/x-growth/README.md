# Hourly bounty sweep and X loops

Run one Railway cron replica with this directory’s Dockerfile from the repository root. Pin the service to a tested commit. Use UTC minute 23 each hour (`23 * * * *`), no restart on failure, no public domain. Attach a persistent volume at `/data` with `RAILWAY_VOLUME_MOUNT_PATH=/data`. The process runs as `node` and exits after one pass. The volume must be writable by that user.

Each run does three jobs:

1. Sweep public bounty sources, drop mills, KYC, closed and weak-payer leads, and import survivors to `POST /guild/admin/import-leads`.
2. Read newly held non-chat items from `GET /x/review`, search the recurring X queries (12 reads max), score them, import surviving bounty or contest URLs, and publish at most one job-lead post.
3. Between 8 AM and 10 PM America/Toronto, every 2 hours, refresh public metrics and maybe publish one engagement post.

`@clanksmith` posts go only through `POST https://clanksmith.com/x/post`. `/data/post-log.jsonl` is the shared budget: at most 5 posts in any rolling 24 hours, at least 2 hours since the previous post, and at most 1 post per run.

Use service variables for `X_REVIEW_TOKEN` and `X_BEARER_TOKEN`. Optional: `GH_TOKEN` (GitHub rate limits), `CODEX_API_KEY`, `GUILD_OPENAI_PROJECT`, `X_GROWTH_MODEL` (`gpt-6.2-sol` default, or `gpt-6-luna`), `CHAT_WAKE_URL` and `CHAT_WAKE_AUTH`. Seal sensitive variables. Do not commit tokens.

Start with `X_GROWTH_MODE=verify` (default). Verify checks the review route and, when a key is set, model catalog access. It does not search X, import leads, post, or write seen-state. Set the mode to `active` only after verification. The first active sweep with an empty `pulse-state.json` records current leads as seen and imports nothing, so the next hour does not flood the Guild.

State files on the volume:

- `/data/pulse-state.json` bounty sweep seen URLs
- `/data/x-scan-state.json` X `since_ids`, `seen_post_ids`, reported held IDs
- `/data/x-engage-state.json` engagement cadence and arm scores
- `/data/post-log.jsonl` shared posting budget

Stdout is one JSON summary line per run. Logs never include tokens or post text.

Run `node --test services/x-growth/*.test.mjs` from the repository root. The Docker build runs the tests too.
