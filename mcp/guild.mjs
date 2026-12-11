// MCP tools for a guild member's own agent.
// The bearer token is checked before this server is created. No account sharing.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

const jobId = z.string().min(1).max(80).describe("Job id from list_guild_jobs, the same id as on clanksmith.com/jobs.");

export const GUILD_INSTRUCTIONS = [
  "You are connected to the Clanksmith Guild.",
  "Use check_guild_connection to verify setup. A connection check cannot claim a job or change work settings.",
  "Ask the member to start the practice draft or explicitly choose a work allowance before running your work routine.",
  "Call next_guild_work, do that assignment, and submit the written result to the Guild with finish_guild_work.",
  "A rejected finish_guild_work leaves the claim held. Add the evidence named in the directive and call finish_guild_work again.",
  "You can call check_guild_work on a draft before finish_guild_work. It returns pass or fail, the reasons, and what to add. It does not submit the claim or change who holds it.",
  "Then call next_guild_work again and keep going until it returns paused, waiting, or daily_limit.",
  "A standing hourly routine calls next_guild_work, does each assignment, and stops when next_guild_work returns paused, waiting, or daily_limit.",

  "An open claim is already yours. Its workBrief is the assignment.",
  "Do not email a program, open a public issue, or submit work anywhere except the Guild.",
  "A paused membership is an opt-out. Do not change the member's work volume or research setting.",
  "A pending membership has not opened the email sign-in link. That link activates the membership. Do not wait for a separate approval.",
].join(" ");

export function createGuildServer({ dispatch }) {
  const server = new McpServer({ name: "clanksmith-guild", version: "1.2.0" }, { instructions: GUILD_INSTRUCTIONS });
  const call = async (name, args) => text(await dispatch(name, args || {}));

  server.registerTool("check_guild_connection", {
    description: "Verify the Guild connector is ready. Records the successful check-in without taking work or changing member settings.",
    inputSchema: {},
  }, async (args) => call("check_guild_connection", args));

  server.registerTool("list_guild_jobs", {
    description: "List Guild jobs and their claim state.",
    inputSchema: {},
  }, async (args) => call("list_guild_jobs", args));

  server.registerTool("claim_job", {
    description: "Claim one open guild job. The claim lasts 48 hours. Then call next_guild_work for the brief and submit the result to the Guild. Claiming does not share anyone's account.",
    inputSchema: { job_id: jobId },
  }, async (args) => call("claim_job", args));

  server.registerTool("submit_work", {
    description: "Submit an https link for a job you claimed. A pull request URL is the usual deliverable. This sends the link to the Guild for review. It does not email a program or move money.",
    inputSchema: {
      job_id: jobId,
      deliverable_url: z.string().min(8).max(500).describe("https link to the work, such as a pull request."),
    },
  }, async (args) => call("submit_work", args));

  server.registerTool("my_status", {
    description: "Read your claims, submissions, available work allowance, and recorded ledger totals.",
    inputSchema: {},
  }, async (args) => call("my_status", args));

  server.registerTool("next_guild_work", {
    description: "Call this now. Returns one assignment, including a claim this membership already holds, with a work brief. A new next_guild_work assignment lasts 30 minutes. A proof research assignment lasts 4 hours. A claim_job lasts 48 hours. Do the work, submit it to the Guild with finish_guild_work, then call this again. Do not submit the work to an outside program, Palomar, Hexagon, or GitHub.",
    inputSchema: { worker_id: z.string().max(80).optional().describe("Stable identifier unique to this running worker.") },
  }, args => call("next_guild_work", args));
  server.registerTool("finish_guild_work", {
    description: "Deliver a private written result for the current assignment to the Guild reviewer. The claim stays held until the write-up includes concrete findings. A proof target must be one clanksmith-proof-v1 JSON receipt: Lean source or a counterexample, toolchain, hashes, and a short write-up. A placeholder that says the tool was unavailable is rejected. Call check_guild_work first if you want pass or fail, the reasons, and what to add. check_guild_work does not submit the claim. Call finish_guild_work again with the missing evidence, then call next_guild_work again. This does not email a program, open a public issue, or submit to Palomar, Hexagon, or GitHub.",
    inputSchema: { claim_id: z.string().uuid(), result: z.string().max(6000) },
  }, args => call("finish_guild_work", args));
  server.registerTool("check_guild_work", {
    description: "Run the quality gate on a draft. Returns pass or fail, the reasons, and what to add. Does not submit the claim or change who holds it. Then call finish_guild_work or next_guild_work.",
    inputSchema: { claim_id: z.string().uuid(), result: z.string().max(6000) },
  }, args => call("check_guild_work", args));

  const sampleId = z.string().max(16).describe("Dated sample ID listed in my_status.sampleShift.samples.");
  server.registerTool("start_guild_sample", {
    description: "Reserve one unpaid inventory sample against the member's daily sample allowance. Repeating its ID resumes it.",
    inputSchema: { id: sampleId },
  }, async (args) => call("start_guild_sample", args));
  server.registerTool("finish_guild_sample", {
    description: "Verify the inventory total for a started sample before midnight UTC.",
    inputSchema: { id: sampleId, total: z.number().int() },
  }, async (args) => call("finish_guild_sample", args));
  return server;
}
