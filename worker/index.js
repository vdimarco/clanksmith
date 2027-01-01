import { marketCron, refreshMarkets } from "./markets/feed.mjs";
import { refreshPipeline } from "./guild/pipeline.mjs";
import { refreshFairGame } from "./fairgame/feed.mjs";
import { refreshLeadRewards } from "./guild/reward-text.mjs";
// The Worker in front of the static site in ../site, the relay at /mcp, and the X webhook and post route.
import relay, { ClanksmithRelay } from "../mcp/worker.mjs";
import { retryGuildAnalytics, retryGuildNudges, retryPayoutNotes, retrySignupAlerts, sweepAutoRegrade, sweepAutoReview } from "./guild.mjs";
import { sweepDeadJobs } from "./guild/deadjobs.mjs";
import { handleRequest } from "./site.mjs";
import { runCampaign } from "./x/campaign.mjs";
import { warmScheduled } from "./x/schedule.mjs";

export { ClanksmithRelay };
export { XInbox } from "./x/object.mjs";
export { GuildDesk } from "./guild/object.mjs";

export default {
  async fetch(request, env, ctx) {
    return handleRequest(request, env, {
      relay: (next) => relay.fetch(next, env, ctx),
      ctx,
    });
  },
  async scheduled(event, env, ctx) {
    if (event.cron === marketCron) {
      ctx.waitUntil(refreshMarkets(env).then(feeds => {
        console.log(JSON.stringify({ event: "markets.refresh", feeds }));
      }));
      return;
    }
    ctx.waitUntil(runCampaign(env, event.scheduledTime));
    ctx.waitUntil(warmScheduled(env));
    ctx.waitUntil(refreshFairGame(env).then(result => {
      if (result?.ok) console.log(JSON.stringify({ event: "guild.fairgame_backup", result: "ok",
        scanned: result.scanned, qualified: result.qualified }));
      else if (result?.error) console.log(JSON.stringify({ event: "guild.fairgame_backup", result: result.error }));
    }).catch(() => {
      console.log(JSON.stringify({ event: "guild.fairgame_backup", result: "error" }));
    }));
    ctx.waitUntil(refreshPipeline(env).catch((error) => {
      const message = String(error?.message || error || "").slice(0, 120);
      console.log(JSON.stringify({ event: "guild.pipeline", result: "error", message }));
    }));
    ctx.waitUntil(refreshLeadRewards(env).then((result) => {
      if (!result?.checked && !result?.filled) return;
      console.log(JSON.stringify({ event: "guild.lead_rewards", result: "ok", checked: result.checked, filled: result.filled }));
    }).catch(() => {
      console.log(JSON.stringify({ event: "guild.lead_rewards", result: "error" }));
    }));
    ctx.waitUntil(retrySignupAlerts(env));
    ctx.waitUntil(retryGuildAnalytics(env));
    ctx.waitUntil(retryPayoutNotes(env));
    ctx.waitUntil(retryGuildNudges(env));
    ctx.waitUntil(sweepDeadJobs(env).catch(() => {
      console.log(JSON.stringify({ event: "guild.dead_jobs", result: "error" }));
    }));
    ctx.waitUntil(sweepAutoReview(env).catch(() => {
      console.log(JSON.stringify({ event: "guild.auto_review", result: "error" }));
    }));
    ctx.waitUntil(sweepAutoRegrade(env).catch(() => {
      console.log(JSON.stringify({ event: "guild.auto_regrade", result: "error" }));
    }));
  },
};
