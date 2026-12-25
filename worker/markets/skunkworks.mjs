// Open challenges from Skunkworks, through its hosted MCP server. This makes
// one read-only tool call. It never claims, submits, audits or runs anything.
export const skunkworksEndpoint = "https://sknk.ai/api/mcp";
const id = /^SKW-\d{4,6}$/;
const maxRows = 500;

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT/.test(value)) return "";
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "";
}

function challenges(message) {
  const result = message?.result;
  if (message?.error || !result || result.isError) throw new Error("Skunkworks refused the request.");
  let data = result.structuredContent;
  if (!data) {
    const text = result.content?.find(part => part?.type === "text")?.text;
    if (typeof text !== "string") throw new Error("Invalid Skunkworks response.");
    data = JSON.parse(text);
  }
  const rows = Array.isArray(data) ? data : data?.challenges;
  if (!Array.isArray(rows) || rows.length > maxRows) throw new Error("Invalid Skunkworks challenge list.");
  return rows;
}

export async function scanSkunkworks({ token, request, now, screen }) {
  if (typeof token !== "string" || !/^skw_agent_[\w.~-]{1,512}$/.test(token))
    throw Object.assign(new Error("Skunkworks requires an agent key."), { status: 401 });
  const rows = challenges(await request(skunkworksEndpoint, {
    method: "POST",
    headers: {
      Accept: "application/json, text/event-stream", "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-06-18", Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "skunkworks_list_challenges", arguments: { tree: "all", status: "open" } } }),
  }));
  const jobs = [];
  for (const row of rows) {
    const number = [row?.id, row?.challenge_id].find(value => typeof value === "string" && id.test(value));
    // The public docs do not give the response fields. An unknown shape must
    // mark the feed unavailable instead of publishing an empty or partial list.
    if (!number || typeof row.title !== "string") throw new Error("Unknown Skunkworks challenge format.");
    if (row.status != null && row.status !== "open") continue;
    const deadline = date(row.deadline);
    if (deadline && Date.parse(deadline) <= now) continue;
    const title = row.title.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 220);
    if (!title) continue;
    // The site lists open challenges on its front page. The fragment keeps each
    // listing distinct. Rewards stay blank because their format is not public.
    const job = { id: "skunkworks-" + number, source: "skunkworks", market: "Skunkworks",
      url: "https://sknk.ai/#" + number, title: number + " · " + title, kind: "challenge",
      reward: "", postedAt: date(row.created_at), deadline };
    screen?.(job, null, false);
    jobs.push(job);
  }
  return jobs;
}
