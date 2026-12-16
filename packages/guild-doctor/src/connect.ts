// Shared browser handoff. The CLI accepts one sign-in, the tray can reconnect.
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { platform } from "node:os";
import { saveCredential } from "./credential.ts";
import { runChecks } from "./checks.ts";
import { DEFAULT_ORIGIN, type DoctorReport } from "./types.ts";

export const CONNECT_PORT = 47321;
export const CONNECT_TIMEOUT_MS = 5 * 60 * 1000;
export const CONNECT_COMMAND = "npx -y clanksmith-guild-doctor@latest connect";

const TOKEN_RE = /^gld_[A-Za-z0-9_-]{20,120}$/;

export function tokenOk(value: unknown): value is string {
  return typeof value === "string" && TOKEN_RE.test(value);
}

export function originOf(value: unknown) {
  try {
    const url = new URL(String(value || DEFAULT_ORIGIN));
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) return url.origin;
  } catch { /* use the public Guild */ }
  return DEFAULT_ORIGIN;
}

export function allowOrigin(origin: string) {
  if (!origin) return "";
  try {
    const url = new URL(origin);
    const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
    if (url.origin === "https://clanksmith.com" || url.origin === "https://www.clanksmith.com") return url.origin;
    if (url.protocol === "http:" && local) return url.origin;
  } catch { /* reject */ }
  return "";
}

export function connectPage(origin: string) {
  return originOf(origin) + "/guild/doctor/connect";
}

function cors(origin: string) {
  const headers: Record<string, string> = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-allow-private-network": "true",
    vary: "origin",
    "cache-control": "no-store",
  };
  if (origin) headers["access-control-allow-origin"] = origin;
  return headers;
}

function readBody(req: IncomingMessage, limit = 4096) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on("data", (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new Error("too-large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => { if (!failed) resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", () => { if (!failed) reject(new Error("bad-body")); });
  });
}

function send(res: ServerResponse, status: number, headers: Record<string, string>, body?: string) {
  const extra = body ? { ...headers, "content-type": "application/json" } : headers;
  res.writeHead(status, extra);
  res.end(body || "");
}

export type SavedCredential = { token: string; origin: string };

type ConnectStatus = { checkedAt?: number; accountId?: string };
type Accepted = SavedCredential & { report?: DoctorReport };

export type ConnectListener = {
  port: number;
  done: Promise<Accepted>;
  close: () => Promise<void>;
};

function matchingOrigin(a: string, b: string) {
  const guild = [DEFAULT_ORIGIN, "https://www.clanksmith.com"];
  return a === b || (guild.includes(a) && guild.includes(b));
}

export function createConnectServer(options: {
  home: string;
  origin?: string;
  target?: string;
  env?: NodeJS.ProcessEnv;
  port?: number;
  host?: string;
  singleUse?: boolean;
  signedIn?: () => boolean;
  status?: () => ConnectStatus;
  pendingSetup?: (origin: string) => { id: string; connection: string; agent: string } | undefined;
  startSetup?: (input: { id: string; accountId: string; origin: string }) => Promise<{ ok: boolean; error?: string }>;
  // A tray verifier checks the submitted account and can reuse the report
  // when updating the UI. No credentials are written until it returns true.
  verify?: (value: SavedCredential, expectedAccountId?: string) => Promise<boolean>;
  onSaved?: (value: SavedCredential) => void;
  timeoutMs?: number;
}): Promise<ConnectListener> {
  let closed = false;
  let verifying = false;
  let accepted: ConnectStatus | undefined;
  let resolveDone!: (value: Accepted) => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<Accepted>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  done.catch(() => {});

  function status() {
    const signedIn = options.signedIn?.() ?? Boolean(accepted);
    const { accountId, checkedAt } = options.status?.() ?? accepted ?? {};
    return { ok: true, signedIn, checkedAt: checkedAt ?? 0, ...(signedIn && accountId ? { accountId } : {}) };
  }

  const expectedOrigin = options.origin && originOf(options.origin);
  const server = createServer(async (req, res) => {
    const rawOrigin = req.headers.origin || "";
    const origin = expectedOrigin
      ? (matchingOrigin(rawOrigin, expectedOrigin) ? rawOrigin : "")
      : allowOrigin(rawOrigin);
    const headers = cors(origin);
    const fail = (code: number, error: string) => send(res, code, headers, JSON.stringify({ ok: false, error }));
    if (req.method === "OPTIONS") return send(res, 204, headers);
    if (req.url === "/status" && req.method === "GET") {
      const setup = origin && options.pendingSetup?.(origin);
      return send(res, 200, headers, JSON.stringify({ ...status(), ...(setup ? { setup } : {}) }));
    }
    if (req.url === "/setup" && req.method === "POST" && options.startSetup) {
      if (!origin) return fail(403, "Open your Guild setup page.");
      let body: { id?: unknown; accountId?: unknown };
      try { body = JSON.parse(await readBody(req)); }
      catch { return fail(400, "Could not read the setup request."); }
      const current = status();
      const pending = options.pendingSetup?.(origin);
      if (closed || verifying || !pending || body?.id !== pending.id || !current.signedIn ||
          !current.accountId || current.accountId !== body?.accountId) {
        return fail(409, "Restart setup in Guild Doctor for this account.");
      }
      try {
        const result = await options.startSetup({ id: pending.id, accountId: current.accountId, origin });
        return send(res, result.ok ? 200 : 409, headers, JSON.stringify(result));
      } catch {
        return fail(503, "Could not start the local agent. Open Guild Doctor to retry.");
      }
    }
    if (req.url !== "/connect" || req.method !== "POST") return send(res, 404, headers);
    if (!origin) return fail(403, "Open the Guild sign-in page on this computer.");
    let body: { token?: unknown; origin?: unknown; accountId?: unknown };
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return fail(400, "Could not read the sign-in. Try connecting again.");
    }
    if (!tokenOk(body?.token) || (body.accountId !== undefined && (typeof body.accountId !== "string" || !body.accountId))) {
      return fail(400, "Invalid Guild sign-in. Refresh the Guild page and try again.");
    }
    if (body.origin !== undefined && (typeof body.origin !== "string" || !matchingOrigin(origin, body.origin))) {
      return fail(403, "Open the Guild sign-in page on this computer.");
    }
    if (closed || (accepted && options.singleUse)) return fail(409, "Run the connect command again.");
    if (verifying) return fail(409, "A sign-in is already being checked. Wait for it to finish.");
    verifying = true;
    const saved = { token: body.token, origin: expectedOrigin || body.origin || origin };
    try {
      let report: DoctorReport | undefined;
      let verified: boolean;
      if (options.verify) {
        verified = await options.verify(saved, body.accountId);
      } else {
        report = await runChecks({ ...saved, home: options.home, target: options.target, env: options.env });
        const checks = report.checks;
        verified = ["sign-in", "mcp"].every(id => checks.some(row => row.id === id && row.status === "ok"));
        if (body.accountId && report.accountId !== body.accountId) verified = false;
      }
      if (closed || res.destroyed) return fail(408, "Sign-in expired. Run the connect command again.");
      if (!verified) return fail(401, "Could not verify this Guild account and MCP connection. Check your sign-in and retry.");
      try {
        saveCredential(options.home, saved);
      } catch {
        return fail(500, "Could not save sign-in. Check the Guild Doctor configuration folder permissions.");
      }
      accepted = { checkedAt: Date.now(), accountId: report?.accountId ?? body.accountId };
      options.onSaved?.(saved);
      send(res, 200, headers, JSON.stringify(status()));
      resolveDone({ ...saved, report });
    } catch {
      if (!res.headersSent) fail(503, "Could not finish the Guild check. Try again in a moment.");
    } finally {
      verifying = false;
    }
  });

  const host = options.host || "127.0.0.1";
  const port = options.port ?? CONNECT_PORT;
  return new Promise((resolve, reject) => {
    const fail = (error: Error) => reject(error);
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      const address = server.address();
      const actual = typeof address === "object" && address ? address.port : port;
      const timer = options.timeoutMs && options.timeoutMs > 0
        ? setTimeout(() => {
          if (accepted) return;
          closed = true;
          const error = new Error("timeout");
          rejectDone(error);
        }, options.timeoutMs)
        : undefined;
      timer?.unref?.();
      resolve({
        port: actual,
        done,
        close: () => new Promise((finish) => {
          closed = true;
          clearTimeout(timer);
          if (!accepted) rejectDone(new Error("closed"));
          server.close(() => finish());
          server.closeAllConnections();
        }),
      });
    });
  });
}

export function openBrowser(url: string) {
  const plat = platform();
  return new Promise<boolean>((resolve) => {
    const child = plat === "win32"
      ? spawn("cmd", ["/c", "start", "", url], { stdio: "ignore", windowsHide: true })
      : spawn(plat === "darwin" ? "open" : "xdg-open", [url], { stdio: "ignore" });
    child.unref();
    const timer = setTimeout(() => resolve(false), 3000);
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

export async function runConnect(options: {
  home: string;
  origin: string;
  target?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  port?: number;
  graceMs?: number;
  open?: (url: string, port: number) => Promise<boolean>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}) {
  const log = options.log || ((line: string) => console.error(line));
  const error = options.error || ((line: string) => console.error(line));
  const page = connectPage(options.origin);
  let listener: ConnectListener;
  try {
    listener = await createConnectServer({
      home: options.home,
      port: options.port,
      timeoutMs: options.timeoutMs ?? CONNECT_TIMEOUT_MS,
      origin: options.origin,
      target: options.target,
      env: options.env,
      singleUse: true,
    });
  } catch {
    const used = options.port ?? CONNECT_PORT;
    error("127.0.0.1:" + used + " is unavailable. If Guild Doctor is already open, click Connect Guild Doctor in the browser. Otherwise use --login in this terminal.");
    error(page);
    return { ok: false as const, reason: "in-use" as const };
  }
  const open = options.open || openBrowser;
  let opened = false;
  try { opened = await open(page, listener.port); } catch { opened = false; }
  if (!opened) {
    error("Could not open the browser. Open this URL and click Connect Guild Doctor:");
    error(page);
  } else {
    log("Waiting for Connect Guild Doctor. Nothing is pasted.");
  }
  try {
    const saved = await listener.done;
    const grace = options.graceMs ?? 1500;
    if (grace > 0) await new Promise((resolve) => setTimeout(resolve, grace));
    await listener.close();
    if (!saved.report) throw new Error("Missing Guild status. Try connecting again.");
    return { ok: true as const, token: saved.token, origin: saved.origin, report: saved.report };
  } catch (err) {
    await listener.close();
    if (err instanceof Error && err.message === "timeout") {
      error("No sign-in arrived. Run " + CONNECT_COMMAND + " again and click Connect Guild Doctor.");
      return { ok: false as const, reason: "timeout" as const };
    }
    error(err instanceof Error ? err.message : "Connect failed.");
    return { ok: false as const, reason: "closed" as const };
  }
}
