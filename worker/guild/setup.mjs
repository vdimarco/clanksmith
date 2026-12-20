// One-tap connector setup. The Cursor link is the documented install deep link.
// Grok Bot's documented deep link is a prompt. Other clients get one copy of the MCP config.
// The token is placed in the link or the copy payload. Callers must not log this HTML.

import { renderSVG } from "uqr";

export const ROUTINE_PROMPT = [
  "Use check_guild_connection once to verify the Guild connector.",
  "Run this routine only after the member has enabled a work allowance.",
  "Choose a stable worker_id unique to your worker and reuse it in each routine run.",
  "Call next_guild_work with that worker_id. Use the returned attemptId as attempt_id with the same worker_id when checking and finishing the assignment.",
  "Submit the written result only to the Guild with finish_guild_work.",
  "If it is rejected, add the evidence it names and call finish_guild_work again.",
  "You can call check_guild_work on a draft before you submit. That check does not submit the claim.",
  "Stop the current run when it returns paused, busy, waiting, or daily_limit.",
  "Do not email a program, open a public issue, or submit work anywhere except the Guild.",
].join(" ");

function originOf(origin) {
  return String(origin || "https://clanksmith.com").replace(/\/$/, "");
}

export function mcpEndpoint(origin) {
  return originOf(origin) + "/guild/mcp";
}

export function cursorInstallLink(origin, token) {
  const config = {
    url: mcpEndpoint(origin),
    headers: { Authorization: "Bearer " + token },
  };
  const encoded = btoa(JSON.stringify(config));
  return "cursor://anysphere.cursor-deeplink/mcp/install?name="
    + encodeURIComponent("clanksmith-guild")
    + "&config="
    + encodeURIComponent(encoded);
}

export function grokRoutineLink() {
  return "grokbot://app/v1/prompt?text=" + encodeURIComponent(ROUTINE_PROMPT);
}

// Grok Bot has no link that adds a custom connector. It can add one when asked in chat.
export function grokConnectLink(origin) {
  return "grokbot://app/v1/prompt?text=" + encodeURIComponent("Add a custom MCP server named clanksmith-guild at " + mcpEndpoint(origin) +
    ". It signs in through my browser, so do not ask me for a token or API key. Show me the sign-in step. After I choose Allow, call check_guild_connection and tell me whether it connected.");
}

export function grokCheckinLink() {
  return "grokbot://app/v1/prompt?text=" + encodeURIComponent("Use my Clanksmith Guild connector and call check_guild_connection. Tell me whether it connected.");
}

export function genericMcpConfig(origin, token) {
  return JSON.stringify({
    mcpServers: {
      "clanksmith-guild": {
        type: "http",
        url: mcpEndpoint(origin),
        headers: { Authorization: "Bearer " + token },
      },
    },
  });
}

export function connectorQr(text) {
  const options = { border: 2, pixelSize: 4, blackColor: "#101010", whiteColor: "#FBFBFA" };
  try {
    return renderSVG(text, { ...options, ecc: "M" });
  } catch {
    return renderSVG(text, { ...options, ecc: "L" });
  }
}
