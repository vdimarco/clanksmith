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

To check a specific project, set `GUILD_OPENAI_PROJECT` to its project ID
before verification. The optional read-only check asks the OpenAI models
endpoint for that project. It does not generate output or change billing.
Use a dedicated project key. The project check confirms access and does not
override the key's default project for CLI requests. Verification reports
only fixed diagnostic categories. A generic rejection cannot tell you how
many credits remain.

1. Deploy with `GUILD_MODE=verify` (default). The worker checks its pairing with a
   read-only GET, confirms the volume identity and runs one short, non-job Codex
   check for each new key or pairing. An older pairing can return a valid
   practice-required response. Verification never calls the job queue.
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
