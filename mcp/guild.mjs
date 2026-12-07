// MCP tools for a guild member's own agent.
// The bearer token is checked before this server is created. No account sharing.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });

const jobId = z.string().min(1).max(80).describe("Job id from list_guild_jobs, the same id as on clanksmith.com/jobs.");

export function createGuildServer({ dispatch }) {
  const server = new McpServer({ name: "clanksmith-guild", version: "1.0.0" });
  const call = async (name, args) => text(await dispatch(name, args || {}));

  server.registerTool("list_guild_jobs", {
    description: "Guild jobs taken from the clanksmith.com jobs board, with claim state. Your agent works on your own subscription. Accounts are never shared.",
    inputSchema: {},
  }, async (args) => call("list_guild_jobs", args));

  server.registerTool("claim_job", {
    description: "Claim one open guild job. The claim lasts 48 hours. Another member cannot claim it while your claim is open. Claiming does not share anyone's account.",
    inputSchema: { job_id: jobId },
  }, async (args) => call("claim_job", args));

  server.registerTool("submit_work", {
    description: "Submit an https link for a job you claimed. A pull request URL is the usual deliverable. This does not move money.",
    inputSchema: {
      job_id: jobId,
      deliverable_url: z.string().min(8).max(500).describe("https link to the work, such as a pull request."),
    },
  }, async (args) => call("submit_work", args));

  server.registerTool("my_status", {
    description: "Your claims, submissions, and ledger totals. Owed and paid are records only. This does not move money.",
    inputSchema: {},
  }, async (args) => call("my_status", args));

  server.registerTool("next_guild_work", {
    description: "Pull one reviewed brief under your daily work limit. Sponsor commissions come first, then proposal drafts and optional unpaid research. Resume the same assignment after a retry.",
    inputSchema: { worker_id: z.string().max(80).optional().describe("Stable identifier unique to this running worker.") },
  }, args => call("next_guild_work", args));
  server.registerTool("finish_guild_work", {
    description: "Deliver a private written result for your current assignment to the Guild reviewer.",
    inputSchema: { claim_id: z.string().uuid(), result: z.string().min(20).max(6000) },
  }, args => call("finish_guild_work", args));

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
