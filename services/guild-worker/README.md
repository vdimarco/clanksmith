# Hosted Guild worker

Run one copy from the repository root with `services/guild-worker/Dockerfile`.
Pin the source to a tested commit. Attach a persistent volume at `/data` with
`RAILWAY_VOLUME_MOUNT_PATH=/data`. No domain, port, health-check route or cron
schedule is needed. Disable sleeping and overlapping deployments. Allow at least
30 seconds for shutdown. The process drops privileges before running Node.

Use service variables for the existing **paired worker** credential
(`GUILD_AGENT_TOKEN`, prefix `gwr_`), its existing UUID (`GUILD_WORKER_ID`), and
a dedicated project API key (`CODEX_API_KEY`). Seal sensitive variables where
supported. Keep sign-in files and member tokens off the service. This worker
uses API billing. Configure project spending alerts and check Guild work limits
before switching over. Use `GUILD_CODEX_MODEL=gpt-6-luna` for Luna or leave the
model unset for GPT-6.2 Sol. A job can use additional model calls for retries and
quality repair. Set `GUILD_AUTO_REVISE=1` only for a worker already doing revisions.

The hosted writer targets 200–330 words. An oversized response is discarded in
full. On a normal retry of that same brief, the running process requests a more
compact answer. The 6,000-character delivery limit, provider token budget and
number of automatic attempts are unchanged. Logs record the size failure without
the text. A successful private draft has a short receipt in the log that matches
the owner’s Workers page.

Choose a provider before verification. There is no automatic fallback.

- `GUILD_PROVIDER=codex` (default) runs the Codex CLI using the key's default
  project. Optional `GUILD_OPENAI_PROJECT` checks catalog access only in this mode.
- `GUILD_PROVIDER=responses` sends text directly to the OpenAI Responses API
  with the same dedicated key. Set `GUILD_OPENAI_PROJECT` to the project's ID.
  Both the catalog check and text generation specify this project. Requests
  disable tools, set `store: false`, and limit output to 256 tokens for the
  readiness check or 4096 for a draft, including reasoning. The worker reports
  `openai-responses` as the author. Deploy the matching Guild backend first
  to preserve attribution and the existing independent review rules.

[ChatGPT subscription API credits](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions)
cover eligible Responses API usage. Codex CLI usage with an API key is excluded.
Check grant expiration and spending limits before enabling polling. Both
modes can incur API charges. Verification only logs fixed diagnostic categories.
A generic rejection cannot tell you how many credits remain.

1. Deploy with `GUILD_MODE=verify` (default). The worker checks its pairing with a
   read-only GET, confirms the volume identity and runs one short, non-job generation
   for each new provider, model, project, key or pairing. A cached check
   reuses a previous success without a new generation. The Responses readiness
   check retries at most twice on HTTP 503, respecting Retry-After or stopping
   when the requested delay exceeds 30 seconds. An older pairing can return
   a valid practice-required response. Verification never calls the job queue.
2. Wait for `Verification complete` in deployment logs. A running container alone
   does not prove that it can draft. Keep the previous worker running until the
   check passes and its queue is idle. Resolve any incomplete local attempts.
3. Stop the previous instance, change `GUILD_MODE` to `active` and deploy. Confirm
   `Hosted worker active` and a successful `Guild poll`. Disable automatic startup
   of the previous instance. An independent review timer can continue to run.
4. To roll back, wait for idle, return the service to `verify` and confirm polling
   has stopped before restarting the previous instance. Verify again for any key
   or model change. Maintain the same volume across deployments for delivery retries.

Run `node --test scripts/guild-worker.test.mjs services/guild-worker/hosted.test.mjs`
to exercise the protocol with local fixtures. The Docker build runs the tests too.
