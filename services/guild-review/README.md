# Hourly private reviews

Run one Railway cron replica with this directory’s Dockerfile from the repository root. Pin the service to the tested commit. Use UTC minute 17 each hour, no restart on failure, no public domain and no volume. The process exits after one pass. The separate draft service keeps its own credentials, job limits and deployment.

Use a dedicated random review token with the prefix `ghr_` and 32 random bytes encoded as lowercase hex. Store it only in the review service as `GUILD_REVIEW_TOKEN`. Configure GitHub Actions variable `GUILD_HOURLY_HASH` with the SHA-256 hex digest of the entire token. Set `GUILD_HOURLY_HOLDS` to the nine comma-separated SHA-256 digests of the protected claim IDs. Missing configuration disables access. Deploy the site first. The reviewer cannot use the Guild owner or paired-worker APIs.

Reference the draft service’s existing `CODEX_API_KEY`, `GUILD_OPENAI_PROJECT` and `GUILD_CODEX_MODEL` in Railway. Start with `GUILD_REVIEW_MODE=verify`. Run the cron once and check the aggregate queue counts and model catalog access. This performs no reservation or generation. Set the mode to `active` only after verification. Pause any local reviewer at cutover. To stop taking claims, set the mode back to `verify` and redeploy.

Each invocation considers up to eight eligible private submissions across memberships, oldest first. Only a saved brief and the current revision qualify. The server enforces payout, specialist, pending review and owner exclusions before release and at commit. Hosted checks use the same pinned proof templates and bounded SAT batches as the offline verifier. The proof checker recognizes exact source previously checked with Lean 4.36.0. It never executes submitted source. Assignment conflicts require explicit scope and current public issue metadata. Credit covers triage alone.

A revision can use at most one tools-disabled Responses call, limited to 1,200 output tokens and 90 seconds. Calls may be billed. Existing grades provide context. The job never queues Nexus or transfers money. Expired served rework with a confirmed missing replacement can be rejected without a model call.

The desk saves a reservation before inference and rechecks the exact revision before writing. Review receipts include the saved note and status and confirm that the claim still has no ledger entry. If a commit times out, the reviewer reads its receipt. A missing receipt, failed provider or interrupted reservation leaves any undecided draft with the owner for manual follow-up. Never reset a reservation just to retry a model call.

Railway logs contain aggregate counts and failure categories only. Check **Guild → Review → Workers → Hourly review** for private decisions and linked claims. The nine protected holds stay in the existing review list.
