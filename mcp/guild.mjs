// MCP tools for a guild member's own agent.
// The bearer token is checked before this server is created. No account sharing.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { WRITEUP_RESULT_MAX } from "../worker/guild/quality.mjs";
import { PROOF_RESULT_MAX } from "../worker/guild/proof.mjs";
import { validGuildWorkerId } from "../worker/guild/delivery.mjs";

const resultSchema = z.object({
  ok: z.boolean(),
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
  retryAt: z.number().optional(),
  receipt: z.object({
    claimId: z.string(), attemptId: z.string().optional(), revision: z.number().optional(), status: z.string(),
  }).passthrough().optional(),
}).passthrough();

function toolResult(value) {
  const data = value.ok === false && !value.code ? { ...value, code: "request_rejected" } : value;
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    ...(data.ok === false ? { isError: true } : {}),
  };
}

const jobId = z.string().min(1).max(80).describe("Job id from list_guild_jobs, the same id as on clanksmith.com/jobs.");

export const GUILD_INSTRUCTIONS = [
  "You are connected to the Clanksmith Guild.",
  "Use check_guild_connection to verify setup. A connection check cannot claim a job or change work settings.",
  "Ask the member to start the practice draft or explicitly choose a work allowance before running your work routine.",
  "Call next_guild_work, do that assignment, and submit the written result to the Guild with finish_guild_work.",
  "For a quality rejection, improve the same attempt using the returned reasons. For an expired or obsolete attempt, follow the returned state before retrying.",
  "You can call check_guild_work on a draft before finish_guild_work. It returns pass or fail, the reasons, and what to add. It does not submit the claim or change who holds it.",
  "Then call next_guild_work again and keep going until it returns paused, waiting, busy, or daily_limit.",
  "A standing hourly routine uses one stable worker_id and runs after the member saves a work allowance.",
  "next_guild_work accepts an optional tools array of short names this worker can use. Omit tools to leave any saved list unchanged. The same optional tools array is accepted on the Guild Doctor heartbeat.",
  "An open claim is already yours. Its workBrief is the assignment.",
  "Every tool result includes dueSoon: your open claims that expire within 6 hours, with the time left and the next step. Submit each one with finish_guild_work before it expires. Submit only to the Guild.",
  "Do not email a program, open a public issue, or submit work anywhere except the Guild.",
  "Only the Guild owner may submit accepted work externally. Never deliver work to a payer yourself. Use record_upstream_link only to report an existing owner submission link or flag an obstacle with undeliverable_reason and no url.",
  "Pausing stops new assignments. Finish or revise work the Guild returns as already held. Work settings belong to the member.",
  "A pending membership has not opened the email sign-in link. That link activates the membership. Do not wait for a separate approval.",
].join(" ");

export function createGuildServer({ dispatch }) {
  const server = new McpServer({ name: "clanksmith-guild", version: "1.2.0" }, { instructions: GUILD_INSTRUCTIONS });
  const call = async (name, args) => toolResult(await dispatch(name, args || {}));
  const register = (name, config) => server.registerTool(name, { ...config, outputSchema: resultSchema }, args => call(name, args));
  const workerId = z.string().refine(validGuildWorkerId).optional().describe("Stable ID unique to this worker. Required when leasing work. Reuse it for every call.");
  const toolList = z.array(z.string().max(80)).max(40).optional().describe("Optional tools this worker can use, such as anvil or git. Omit the field to leave any saved list unchanged. Names that are not short tokens are dropped.");
  const submission = {
    claim_id: z.string().uuid(),
    worker_id: workerId,
    attempt_id: z.string().uuid().optional().describe("attemptId from next_guild_work. Required after rework or transfer."),
    result: z.string().max(PROOF_RESULT_MAX).describe("Up to " + WRITEUP_RESULT_MAX + " characters for normal work and " + PROOF_RESULT_MAX + " for a proof receipt."),
  };

  register("check_guild_connection", {
    description: "Verify the Guild connector is ready and report the saved work allowance. The result includes dueSoon, open claims that expire within 6 hours. Records only the successful check-in.",
    annotations: { readOnlyHint: true },
    inputSchema: {},
  });

  register("list_guild_jobs", {
    description: "List Guild jobs and their claim state.",
    inputSchema: {},
  });

  register("claim_job", {
    description: "Claim one open guild job. The claim lasts 48 hours. Then call next_guild_work for the brief and submit the result to the Guild. Claiming does not share anyone's account.",
    inputSchema: { job_id: jobId },
  });

  register("submit_work", {
    description: "Submit an https link for a job you claimed. A pull request URL is the usual deliverable. This sends the link to the Guild for review. It does not email a program or move money.",
    inputSchema: {
      job_id: jobId,
      deliverable_url: z.string().min(8).max(500).describe("https link to the work, such as a pull request."),
    },
  });

  register("record_upstream_link", {
    description: "Record an existing owner submission link on your own accepted claim, or mark that claim undeliverable. Use the link that reached the payer, such as a proposal comment. To mark it undeliverable, pass undeliverable_reason and omit url. This does not post anywhere, email a program, or change the claim status.",
    inputSchema: {
      claim_id: z.string().uuid(),
      url: z.string().max(500).optional().describe("http or https link that reached the payer. Omit this when the claim cannot be delivered."),
      undeliverable_reason: z.string().max(200).optional().describe("Why this accepted claim cannot reach the payer, such as the issue being closed or already assigned. 3 to 200 characters. Omit url when you send this."),
    },
  });

  register("my_status", {
    description: "Read your claims, submissions, available work allowance, and recorded ledger totals. Includes dueSoon for open claims that expire within 6 hours.",
    inputSchema: {},
  });

  register("next_guild_work", {
    description: "Poll for a queued practice draft, an existing claim, or work allowed by the member’s saved settings. Returns a work brief. dueSoon lists open claims that expire within 6 hours. Submit those to the Guild before they expire. Only the Guild owner may submit externally. A new next_guild_work assignment lasts 30 minutes. A proof research assignment lasts 4 hours. A claim_job lasts 48 hours. Reuse worker_id and the returned attemptId for check and finish. An optional tools array names tools this worker can use. Omit tools to leave any saved list unchanged. Stop when paused, waiting, busy, or at daily_limit. A busy result includes retryAt. Do not submit any work to an outside program, Palomar, Hexagon, or GitHub.",
    inputSchema: { worker_id: workerId, tools: toolList },
  });
  register("finish_guild_work", {
    description: "Deliver a private written result for the current assignment to the Guild reviewer. The claim stays held until the write-up includes concrete findings. A proof target must be one clanksmith-proof-v1 JSON receipt: Lean source or a counterexample, toolchain, hashes, and a short write-up. A placeholder that says the tool was unavailable is rejected. Call check_guild_work first if you want pass or fail, the reasons, and what to add. check_guild_work does not submit the claim. Call finish_guild_work again with the missing evidence, then call next_guild_work again. This does not email a program, open a public issue, or submit to Palomar, Hexagon, or GitHub.",
    inputSchema: submission,
  });
  register("decline_guild_work", {
    description: "Release an open automatic assignment you cannot finish, with a short reason, so it returns to the queue immediately and is not a miss. Declining a rework hold that already has a submitted draft keeps that draft submitted.",
    inputSchema: {
      claim_id: z.string().uuid(),
      worker_id: workerId,
      attempt_id: z.string().uuid().optional().describe("attemptId from next_guild_work."),
      reason: z.string().min(3).max(200).describe("Why this assignment cannot be finished."),
    },
  });
  register("check_guild_work", {
    description: "Run the quality gate on a draft. Returns pass or fail, the reasons, and what to add. Does not submit the claim or change who holds it. Then call finish_guild_work or next_guild_work.",
    inputSchema: submission,
  });

  const sampleId = z.string().max(16).describe("Dated sample ID listed in my_status.sampleShift.samples.");
  register("start_guild_sample", {
    description: "Reserve one unpaid inventory sample against the member's daily sample allowance. Repeating its ID resumes it.",
    inputSchema: { id: sampleId },
  });
  register("finish_guild_sample", {
    description: "Verify the inventory total for a started sample before midnight UTC.",
    inputSchema: { id: sampleId, total: z.number().int() },
  });
  return server;
}
