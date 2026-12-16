// One-shot sign-in listener. Same handoff as the tray app on 127.0.0.1:47321.
// The Guild page POSTs { token, origin } to /connect. Nothing is pasted.
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { platform } from "node:os";
import { saveCredential } from "./credential.ts";
import { DEFAULT_ORIGIN } from "./types.ts";

export const CONNECT_PORT = 47321;
export const CONNECT_TIMEOUT_MS = 5 * 60 * 1000;
export const CONNECT_COMMAND = "npx -y clanksmith-guild-doctor@latest connect";

const TOKEN_RE = /^gld_[A-Za-z0-9_-]{20,120}$/;

export function tokenOk(value: unknown) {
  return TOKEN_RE.test(String(value || ""));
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
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new Error("too-large"));
        req.destroy();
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

export type ConnectListener = {
  port: number;
  done: Promise<SavedCredential>;
  close: () => Promise<void>;
};

export function createConnectServer(options: {
  home: string;
  port?: number;
  host?: string;
  signedIn?: () => boolean;
  onSaved?: (value: SavedCredential) => void;
  timeoutMs?: number;
}): Promise<ConnectListener> {
  let settled = false;
  let resolveDone: (value: SavedCredential) => void = () => {};
  let rejectDone: (error: Error) => void = () => {};
  const done = new Promise<SavedCredential>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  done.catch(() => {});

  const server = createServer((req, res) => {
    const origin = allowOrigin(String(req.headers.origin || ""));
    const headers = cors(origin);
    if (req.method === "OPTIONS") {
      send(res, 204, headers);
      return;
    }
    if (req.url === "/status" && req.method === "GET") {
      const signedIn = options.signedIn?.() === true;
      send(res, 200, headers, JSON.stringify({ ok: true, signedIn, checkedAt: Date.now() }));
      return;
    }
    if (req.url === "/connect" && req.method === "POST") {
      if (!origin) {
        send(res, 403, headers, JSON.stringify({ ok: false }));
        return;
      }
      readBody(req).then((raw) => {
        let body: { token?: unknown; origin?: unknown } = {};
        try { body = JSON.parse(raw); } catch { body = {}; }
        if (!tokenOk(body.token)) {
          send(res, 400, headers, JSON.stringify({ ok: false }));
          return;
        }
        const saved = { token: String(body.token), origin: originOf(body.origin) };
        saveCredential(options.home, saved);
        options.onSaved?.(saved);
        send(res, 200, headers, JSON.stringify({ ok: true }));
        if (!settled) {
          settled = true;
          resolveDone(saved);
        }
      }).catch(() => {
        if (!res.headersSent) send(res, 400, headers, JSON.stringify({ ok: false }));
      });
      return;
    }
    send(res, 404, headers);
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
          if (settled) return;
          settled = true;
          const error = new Error("timeout");
          rejectDone(error);
        }, options.timeoutMs)
        : undefined;
      timer?.unref?.();
      resolve({
        port: actual,
        done,
        close: () => new Promise((closed) => {
          clearTimeout(timer);
          server.close(() => closed());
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
    const timer = setTimeout(() => resolve(false), 3000);
    child.on("error", () => { clearTimeout(timer); resolve(false); });
    child.on("close", (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

export async function runConnect(options: {
  home: string;
  origin: string;
  timeoutMs?: number;
  port?: number;
  graceMs?: number;
  open?: (url: string) => Promise<boolean>;
  log?: (line: string) => void;
  error?: (line: string) => void;
}) {
  const log = options.log || ((line: string) => console.log(line));
  const error = options.error || ((line: string) => console.error(line));
  const page = connectPage(options.origin);
  let listener: ConnectListener;
  try {
    let signedIn = false;
    listener = await createConnectServer({
      home: options.home,
      port: options.port,
      timeoutMs: options.timeoutMs ?? CONNECT_TIMEOUT_MS,
      signedIn: () => signedIn,
      onSaved: () => { signedIn = true; },
    });
  } catch {
    const used = options.port ?? CONNECT_PORT;
    error("127.0.0.1:" + used + " is already in use. Leave that Guild Doctor running and click Connect Guild Doctor.");
    error(page);
    return { ok: false as const, reason: "in-use" as const };
  }
  const open = options.open || openBrowser;
  let opened = false;
  try { opened = await open(page); } catch { opened = false; }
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
    return { ok: true as const, token: saved.token, origin: saved.origin };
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
