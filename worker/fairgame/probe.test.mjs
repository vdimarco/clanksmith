import test from "node:test";
import assert from "node:assert/strict";
import { probeBackupScout } from "./probe.mjs";
import { digest } from "./feed.mjs";
import { verifyReviewer } from "../../scripts/fairgame-send.mjs";
import { handleGuild } from "../guild.mjs";

test("the manual check verifies public reads without writing a backup, even on a rate limit", async () => {
  const source = "fg_" + "4".repeat(64);
  let status = 200;
  const reads = [], writes = [], logs = [];
  const env = {
    FAIRGAME_ROUTE: "a".repeat(64), FAIRGAME_SOURCE_HASH: await digest(source),
    GUILD: { get: async () => null, put: async key => writes.push(key) },
    AI: { run: async () => ({ response: JSON.stringify({ payer_real: "yes", still_open: "yes",
      proposal_allowed: "yes", agent_can_do: "yes", category: "ui", reward: 250, currency: "USD", effort_hours: 2 }) }) },
    FAIRGAME_FETCH: async (url, options) => {
      reads.push([new URL(url).origin, options.method, Object.keys(options.headers).sort(), options.redirect]);
      return status === 200 ? Response.json({ total_count: 0, incomplete_results: false, items: [] })
        : new Response("private upstream error detail", { status });
    },
  };
  const api = (url, options) => handleGuild(new Request(url, options), env);
  const check = () => verifyReviewer(source, api, message => logs.push(message));
  await assert.rejects(verifyReviewer("fg_" + "5".repeat(64), api), /401/);
  assert.equal(reads.length, 0);
  assert.equal(await check(), true);
  assert.equal(reads.length, 2);
  for (const read of reads)
    assert.deepEqual(read, ["https://api.github.com", "GET", ["accept", "user-agent"], "manual"]);
  assert.match(logs[0], /Issues scanned=0/);
  status = 429;
  assert.equal(await check(), true);
  assert.match(logs[1], /limited/);
  const prior = reads.length;
  env.GUILD.get = async key => key.includes("backup-failure") ? JSON.stringify({
    route: env.FAIRGAME_ROUTE, reason: "limited", retryAt: Date.now() + 60000,
  }) : null;
  assert.equal(await check(), true);
  assert.equal(reads.length, prior);
  assert.match(logs[2], /limited/);
  assert.doesNotMatch(logs.join(" "), /fg_|upstream|github.com/);
  assert.deepEqual(writes, []);
});

test("a backup probe reports an incomplete search without accepting partial data", async () => {
  const probe = await probeBackupScout(async () => Response.json({ items: [], incomplete_results: true }));
  assert.deepEqual(probe, { ok: false, reason: "incomplete" });
});
