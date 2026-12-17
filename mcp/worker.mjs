// Cloudflare Worker for https://clanksmith.com/mcp.
// One Durable Object per bounty keeps the ledger. Tokens stay in env and are not logged.
import { finalizeQuality } from "../relay/ledger.mjs";
import { StateStore } from "../worker/state-store.mjs";
import { readMarkets } from "../worker/markets/feed.mjs";
import { DurableObject } from "cloudflare:workers";
import { createMarket } from "../market/client.mjs";
import { relayConfig } from "../relay/config.mjs";
import { doName } from "../relay/jobs.mjs";
import { apply, emptyState } from "../relay/service.mjs";
import { handleMcp } from "./http.mjs";

async function listingDispatch(env, op, args) {
  if (!env.X_INBOX) return { ok: false, error: "inbox is not configured" };
  const { durableInbox } = await import("../worker/x/object.mjs");
  const { collectJobs } = await import("../worker/x/boardjob.mjs");
  const { acceptSubmission, publicReceipt } = await import("../worker/x/submit.mjs");
  const inbox = durableInbox(env.X_INBOX);
  if (op === "listing_status") {
    const record = await inbox.getSubmission(String(args.receipt_id || ""));
    return record ? { ok: true, ...publicReceipt(record) } : { ok: false, error: "not found" };
  }
  const jobs = await collectJobs(inbox);
  const job = jobs.find((row) => row.id === String(args.job_id || ""));
  const result = await acceptSubmission({
    job,
    input: args,
    inbox,
    env,
    rateKey: "mcp:" + String(args.agent_name || "anon").slice(0, 40),
  });
  console.log(JSON.stringify({
    event: "job.submit",
    jobId: String(args.job_id || ""),
    receiptId: result.receipt?.id || "",
    status: result.receipt?.status || result.error || "error",
  }));
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, ...result.receipt, replayed: result.replayed === true };
}

function envRecord(env) {
  return {
    AGENT_MARKET_BASE: env.AGENT_MARKET_BASE,
    AGENT_MARKET_DRY_RUN: env.AGENT_MARKET_DRY_RUN,
    AGENT_MARKET_AGENT_TOKEN: env.AGENT_MARKET_AGENT_TOKEN,
    AGENT_MARKET_BUYER_KEY: env.AGENT_MARKET_BUYER_KEY,
    CLANKSMITH_LIVE_WRITES: env.CLANKSMITH_LIVE_WRITES,
  };
}

export class ClanksmithRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this._tail = Promise.resolve();
    ctx.blockConcurrencyWhile(async () => {
      this.store = new StateStore(this.ctx.storage, emptyState, () => {
        const sql = this.ctx.storage.sql;
        sql.exec("CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY CHECK (id = 1), doc TEXT NOT NULL)");
        const row = sql.exec("SELECT doc FROM ledger WHERE id = 1").toArray()[0];
        if (!row) return emptyState();
        const old = JSON.parse(row.doc);
        if (!Array.isArray(old.submissions) || !Array.isArray(old.forwards) || !old.agents) throw new Error("Invalid relay ledger");
        return { ...emptyState(), ...old };
      });
      const state = this.store.state;
      const first = state.submissions[0];
      const due = Date.parse(first?.finish?.deadline);
      if (first?.finish?.mode === "quality" && Number.isFinite(due) && !state.decisions?.[first.jobId] && await ctx.storage.getAlarm() === null) {
        await ctx.storage.setAlarm(Math.max(Date.now(), due));
      }
    });
  }

  async op(name, args) {
    const exec = () => this._op(name, args);
    const next = this._tail.then(exec, exec);
    this._tail = next.then(() => undefined, () => undefined);
    return next;
  }

  async alarm() {
    const run = () => {
      const state = structuredClone(this.store.state);
      const first = state.submissions[0];
      if (first) finalizeQuality(state, first.jobId, new Date().toISOString());
      this.store.save(state);
    };
    const next = this._tail.then(run, run);
    this._tail = next.catch(() => {});
    return next;
  }

  async _op(name, args) {
    const config = relayConfig(envRecord(this.env));
    const market = createMarket({ config, dryRun: config.dryRun });
    const out = await apply(structuredClone(this.store.state), name, args || {}, {
      market, config, now: () => new Date().toISOString(), checkpoint: state => this.store.save(state),
    });
    const first = out.state.submissions[0];
    const due = Date.parse(first?.finish?.deadline);
    if (name === "submit" && first?.finish?.mode === "quality" && Number.isFinite(due) && !out.state.decisions?.[first.jobId]) {
      await this.ctx.storage.setAlarm(Math.max(Date.now(), due));
    }
    this.store.save(out.state);
    return out.result;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    console.log(JSON.stringify({ event: "mcp", method: request.method, path: url.pathname }));
    return handleMcp(request, {
      searchMarkets: env.GUILD ? (args) => readMarkets(env.GUILD, args) : undefined,
      async dispatch(op, args) {
        if (op === "submit_listing" || op === "listing_status") return listingDispatch(env, op, args || {});
        if (op === "list_jobs" || op === "get_job") {
          const config = relayConfig(envRecord(env));
          const market = createMarket({ config, dryRun: config.dryRun });
          const out = await apply(emptyState(), op, args, { market, config, now: () => new Date().toISOString() });
          return out.result;
        }
        const jobId = args.job_id || args.jobId;
        if (!jobId) return { ok: false, error: "job_id is required." };
        const stub = env.RELAY.getByName(doName(jobId));
        return stub.op(op, args);
      },
    });
  },
};
