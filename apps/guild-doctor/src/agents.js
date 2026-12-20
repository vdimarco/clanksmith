// Finds the AI agents on this computer. The scan never starts an agent,
// changes a file or contacts a provider. Connecting is a separate, confirmed step.
import { access, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { searchPaths } from "./auto-worker.js";

const COMMANDS = {
  codex: ["codex"], "claude-code": ["claude"], cursor: ["cursor", "cursor-agent"], vscode: ["code"],
  windsurf: ["windsurf"], grok: ["grok"], antigravity: ["agy", "antigravity"], opencode: ["opencode"], muse: ["muse"],
  "grok-bot": ["grok-bot"],
};
const UNKNOWN = { signedIn: null, plan: "" };

async function installedCommand(names, directories) {
  const windows = process.platform === "win32";
  for (const directory of directories) {
    for (const name of names) {
      for (const suffix of windows ? [".exe", ".cmd"] : [""]) {
        const file = join(directory, name + suffix);
        try {
          if (!(await stat(file)).isFile()) continue;
          await access(file, windows ? constants.R_OK : constants.X_OK);
          return true;
        } catch { /* Try the next location. */ }
      }
    }
  }
  return false;
}

// Grok Bot has no link that adds a connector. It can add one when the member sends this message.
export function grokBotLink(origin) {
  return "grokbot://app/v1/prompt?text=" + encodeURIComponent("Add a custom MCP server named clanksmith-guild at " + origin +
    "/guild/mcp. It signs in through my browser, so do not ask me for a token or API key. Show me the sign-in step. After I choose Allow, call check_guild_connection and tell me whether it connected.");
}

const exists = path => stat(path).then(() => true, () => false);

// Returns null when the file is missing, and undefined when it is unreadable.
async function json(path) {
  let text;
  try { text = await readFile(path, "utf8"); }
  catch (error) { return error.code === "ENOENT" ? null : undefined; }
  try { return JSON.parse(text); } catch { return undefined; }
}

// Only a plan name leaves these functions. Tokens, emails and account IDs do not.
function planName(value) {
  return typeof value === "string" && /^[a-z][a-z0-9 _-]{0,23}$/i.test(value)
    ? value.replaceAll("_", " ").replace(/^./, letter => letter.toUpperCase()) : "";
}

function tokenPlan(token) {
  try { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))["https://api.openai.com/auth"]?.chatgpt_plan_type; }
  catch { return ""; }
}

const accounts = {
  async codex(home) {
    const saved = await json(join(home, ".codex", "auth.json"));
    if (!saved) return UNKNOWN;
    if (saved.tokens?.id_token) return { signedIn: true, plan: planName(tokenPlan(saved.tokens.id_token)) };
    return { signedIn: Boolean(saved.OPENAI_API_KEY), plan: "" };
  },
  async "claude-code"(home) {
    // macOS keeps this sign-in in the Keychain, which Doctor does not open.
    const saved = await json(join(home, ".claude", ".credentials.json"));
    return saved?.claudeAiOauth ? { signedIn: true, plan: planName(saved.claudeAiOauth.subscriptionType) } : UNKNOWN;
  },
  async grok(home) {
    const saved = await json(join(home, ".grok", "auth.json"));
    return saved === undefined ? UNKNOWN : { signedIn: Boolean(saved && Object.keys(saved).length), plan: "" };
  },
  async muse(home) {
    const saved = await json(join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "muse", "auth.json"));
    return saved === undefined ? UNKNOWN : { signedIn: Boolean(saved && Object.keys(saved).length), plan: "" };
  },
};

export async function scanAgents({ home, connections, directories = searchPaths() }) {
  const found = await Promise.all(connections.map(async ({ id, label, installed, connected = false, state, reason }) => {
    if (!installed && !(COMMANDS[id] && await installedCommand(COMMANDS[id], directories))) return null;
    const account = await (accounts[id]?.(home) ?? UNKNOWN);
    return { id, label, ...account, connected, state, reason, drafts: id === "codex" || id === "claude-code" };
  }));
  if (await exists(join(home, ".grokbot")) || await installedCommand(COMMANDS["grok-bot"], directories)) {
    // Grok Bot keeps its connectors in the app, so Doctor opens it with the request written.
    found.push({ id: "grok-bot", label: "Grok Bot", ...UNKNOWN, connected: false, state: "in-app", reason: "", drafts: false });
  }
  return found.filter(Boolean);
}
