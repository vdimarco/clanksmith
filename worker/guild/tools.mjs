// Guild tools shared by the member page and the guild MCP endpoint.
// Pool work, never accounts. These tools do not move money.
// Write-up quality is enforced in finishWork, which finish_guild_work and POST /guild/work/finish both call.
// submit_work only accepts an https link. It does not file a write-up.

import { validGuildWorkerId } from "./delivery.mjs";
import { ensureDirective } from "./book.mjs";
import { quotedBounty } from "./bounty.mjs";
import { attachDueSoon } from "./due-soon.mjs";

export function asGuildJob(job) {
  const price = quotedBounty(job);
  const pay = [price.amount, price.currency].filter(Boolean).join(" ");
  return {
    id: String(job?.id || ""),
    title: String(job?.title || job?.id || "Job").slice(0, 160),
    url: "/jobs/" + String(job?.id || ""),
    payLine: String(job?.payLine || pay).slice(0, 120),
    amount: price.amount,
    currency: price.currency,
    payer: price.payer,
  };
}

export async function performGuildTool({ desk, member, jobs, name, args = {}, now = Date.now() }) {
  if (!member?.id) {
    if ((name === "next_guild_work" || name === "claim_job") && typeof desk?.noteServe === "function") {
      await desk.noteServe({ kind: name === "claim_job" ? "claim" : "next", outcome: "auth", reason: "token", now });
    }
    return ensureDirective({ ok: false, error: "Connect with your guild agent token." });
  }
  const result = await dispatchGuildTool({ desk, member, jobs, name, args, now });
  return attachMemberDueSoon(desk, member, ensureDirective(result), now);
}

async function attachMemberDueSoon(desk, member, result, now) {
  if (!member?.id || !result || typeof result !== "object" || Array.isArray(result)) return result;
  if (typeof desk?.dueSoon !== "function") return result;
  try {
    const listed = await desk.dueSoon({ memberId: member.id, now });
    if (!listed?.ok || !Array.isArray(listed.dueSoon)) return result;
    return attachDueSoon(result, listed.dueSoon);
  } catch {
    return result;
  }
}

async function dispatchGuildTool({ desk, member, jobs, name, args, now }) {
  const workerId = validGuildWorkerId(args.worker_id) ? args.worker_id : undefined;
  const delivery = { memberId: member.id, claimId: args.claim_id, result: args.result, now,
    workerId, attemptId: args.attempt_id, requireIdentity: true };
  if (name === "next_guild_work") return desk.nextWork({
    memberId: member.id, jobs, now, workerId, requireWorkerId: true, catalogAvailable: jobs !== null, fromConnector: true,
    ...(Array.isArray(args.tools) ? { tools: args.tools } : {}),
  });
  if (name === "finish_guild_work") return desk.finishWork(delivery);
  if (name === "decline_guild_work") return desk.declineWork({ ...delivery, reason: args.reason });
  if (name === "check_guild_work") return desk.checkWork(delivery);
  if (name === "list_guild_jobs") {
    const view = await desk.agentView({ memberId: member.id, jobs, now });
    if (!view.ok) return view;
    return { ok: true, jobs: view.jobs };
  }
  if (name === "claim_job") {
    const job = (jobs || []).find((row) => !row.research && row.id === String(args.job_id || ""));
    if (!job) {
      if (typeof desk.noteServe === "function") {
        await desk.noteServe({
          kind: "claim", memberId: member.id, now, outcome: "error",
          reason: jobs == null ? "catalog_unavailable" : "not_found", jobId: String(args.job_id || ""),
        });
      }
      return { ok: false, error: "That job was not found." };
    }
    return desk.claim({ memberId: member.id, job, now });
  }
  if (name === "submit_work") {
    return desk.submit({
      memberId: member.id,
      jobId: String(args.job_id || ""),
      url: args.deliverable_url || args.url || "",
      now,
    });
  }
  if (name === "record_upstream_link") {
    return desk.recordUpstreamLink({
      memberId: member.id,
      claimId: String(args.claim_id || args.claimId || ""),
      url: args.url || args.deliverable_url || "",
      undeliverableReason: args.undeliverable_reason || "",
      now,
    });
  }
  if (name === "start_guild_sample" || name === "finish_guild_sample") {
    return desk.sampleJob({ memberId: member.id, id: args.id,
      finish: name === "finish_guild_sample", total: args.total });
  }
  if (name === "my_status") return desk.agentView({ memberId: member.id, jobs, now });
  return { ok: false, error: "Unknown tool." };
}
