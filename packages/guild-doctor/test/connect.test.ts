import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createConnectServer, runConnect } from "../src/connect.ts";
import { loadCredential, saveCredential } from "../src/credential.ts";

const TOKEN = "gld_" + "d".repeat(43);

function home(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), "guild-doctor-connect-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function post(port: number, origin: string | undefined, body: unknown) {
  const payload = JSON.stringify(body);
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(payload)),
    };
    if (origin) headers.origin = origin;
    const req = request({ hostname: "127.0.0.1", port, path: "/connect", method: "POST", headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode || 0, body: data }));
    });
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

test("the connect listener checks origin, saves the token, and times out", async (t) => {
  const dir = home(t);
  const listener = await createConnectServer({
    home: dir, port: 0, timeoutMs: 5000,
    verify: async (value) => value.origin === "https://clanksmith.com" && value.token === TOKEN,
  });
  try {
    const foreign = await post(listener.port, "https://evil.example", { token: TOKEN, origin: "https://clanksmith.com" });
    assert.equal(foreign.status, 403);
    assert.equal(loadCredential(dir), null);

    const missing = await post(listener.port, undefined, { token: TOKEN, origin: "https://clanksmith.com" });
    assert.equal(missing.status, 403);
    assert.equal(loadCredential(dir), null);

    const bad = await post(listener.port, "https://clanksmith.com", { token: "not-a-token", origin: "https://clanksmith.com" });
    assert.equal(bad.status, 400);
    assert.equal(loadCredential(dir), null);

    const local = await post(listener.port, "http://127.0.0.1:47321", { token: "short", origin: "https://clanksmith.com" });
    assert.equal(local.status, 400);

    const wrongOrigin = await post(listener.port, "https://clanksmith.com", { token: TOKEN, origin: "https://other.example" });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(loadCredential(dir), null);
    const saved = post(listener.port, "https://www.clanksmith.com", { token: TOKEN, origin: "https://clanksmith.com" });
    const result = await listener.done;
    assert.equal((await saved).status, 200);
    assert.equal(result.token, TOKEN);
    assert.equal(result.origin, "https://clanksmith.com");
    const loaded = loadCredential(dir);
    assert.equal(loaded?.token, TOKEN);
    assert.equal(loaded?.origin, "https://clanksmith.com");
    const mode = statSync(join(dir, ".config", "clanksmith", "guild-doctor.json")).mode & 0o777;
    if (process.platform !== "win32") assert.equal(mode, 0o600);
    assert.equal(readFileSync(join(dir, ".config", "clanksmith", "guild-doctor.json"), "utf8").includes(TOKEN), true);
  } finally {
    await listener.close();
  }

  const quiet = home(t);
  const timed = await createConnectServer({ home: quiet, port: 0, timeoutMs: 50 });
  try {
    await assert.rejects(timed.done, /timeout/);
    assert.equal(loadCredential(quiet), null);
  } finally {
    await timed.close();
  }
});

test("runConnect prints the page URL when the browser does not open and exits on timeout", async (t) => {
  const lines: string[] = [];
  const result = await runConnect({
    home: home(t),
    origin: "https://clanksmith.com",
    port: 0,
    timeoutMs: 40,
    graceMs: 0,
    open: async () => false,
    log: (line) => lines.push(line),
    error: (line) => lines.push(line),
  });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "timeout");
  assert.match(lines.join("\n"), /https:\/\/clanksmith\.com\/guild\/doctor\/connect/);
  assert.match(lines.join("\n"), /npx -y clanksmith-guild-doctor@latest connect/);
});

async function guild(t: TestContext) {
  const calls: string[] = [];
  let mcpOkay = true;
  const service = createServer((req, res) => {
    const path = req.url!;
    calls.push(path);
    req.resume();
    const ok = req.headers.authorization === "Bearer " + TOKEN && (path !== "/guild/mcp" || mcpOkay);
    res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
    if (!ok) return res.end(JSON.stringify({ error: "rejected" }));
    if (path === "/guild/mcp") return res.end(JSON.stringify({ result: { serverInfo: { name: "clanksmith-guild" } } }));
    if (path === "/guild/doctor/heartbeat") return res.end(JSON.stringify({ ok: true }));
    res.end(JSON.stringify({
      ok: true, accountId: "member-1", now: Date.now(), payoutSet: false, payoutSource: "",
      agent: { lastMcpRequest: 0, lastWorkPoll: 0, lastPairedWorkPoll: 0, workerPaired: false },
      work: { workLimit: 0, eligible: 0, hold: "paused", research: { cap: 8, used: 0, capped: false } },
    }));
  });
  await new Promise<void>(resolve => service.listen(0, "127.0.0.1", resolve));
  t.after(() => service.close());
  const address = service.address();
  assert.ok(address && typeof address !== "string");
  return {
    origin: "http://127.0.0.1:" + address.port, calls,
    setMcp(ok: boolean) { mcpOkay = ok; },
  };
}

async function status(port: number, origin: string) {
  const response = await fetch("http://127.0.0.1:" + port + "/status", { headers: { origin } });
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return await response.json() as { signedIn: boolean; accountId?: string; checkedAt: number };
}

test("a rejected sign-in, failed MCP check or mismatched membership preserves the previous connection and permits retry", async (t) => {
  const dir = home(t);
  const api = await guild(t);
  const previous = { origin: api.origin, token: "gld_" + "s".repeat(43) };
  saveCredential(dir, previous);
  const listener = await createConnectServer({ home: dir, port: 0, origin: api.origin, singleUse: true });
  t.after(() => listener.close());
  const request = (token = TOKEN, accountId = "member-1") => post(listener.port, api.origin, { token, origin: api.origin, accountId });
  assert.equal((await request(previous.token)).status, 401);
  assert.deepEqual(loadCredential(dir), previous);
  api.setMcp(false);
  assert.equal((await request()).status, 401);
  assert.deepEqual(loadCredential(dir), previous);
  api.setMcp(true);
  assert.equal((await request(TOKEN, "member-2")).status, 401);
  assert.deepEqual(loadCredential(dir), previous);
  assert.equal((await status(listener.port, api.origin)).signedIn, false);
  const response = await request();
  assert.equal(response.status, 200);
  assert.ok(!response.body.includes(TOKEN));
  const ready = await status(listener.port, api.origin);
  assert.equal(ready.signedIn, true);
  assert.equal(ready.accountId, "member-1");
  assert.ok(ready.checkedAt > 0);
  assert.deepEqual(JSON.parse(response.body), ready);
  assert.equal((await listener.done).report?.accountId, "member-1");
  assert.equal((await request(previous.token)).status, 409);
  assert.deepEqual(loadCredential(dir), { origin: api.origin, token: TOKEN });
});

test("CLI hands off the verified report even with unfinished agent setup, without a second heartbeat", async (t) => {
  const dir = home(t);
  const api = await guild(t);
  const logs: string[] = [];
  let page = "";
  let response = "";
  const result = await runConnect({
    home: dir, port: 0, timeoutMs: 5000, graceMs: 0, origin: api.origin,
    open: async (url, port) => {
      page = url;
      response = (await post(port, api.origin, { token: TOKEN, origin: api.origin })).body;
      return true;
    },
    log: line => logs.push(line), error: line => logs.push(line),
  });
  assert.equal(page, api.origin + "/guild/doctor/connect");
  assert.equal(JSON.parse(response).accountId, "member-1");
  assert.ok(result.ok);
  assert.equal(result.report.accountId, "member-1");
  assert.equal(result.report.worst, "fail");
  assert.deepEqual(api.calls, ["/guild/doctor", "/guild/mcp", "/guild/doctor/heartbeat"]);
  assert.ok(!logs.join("").includes(TOKEN));
  assert.equal(loadCredential(dir)?.token, TOKEN);
});

test("a pending verification cannot replace credentials after the listener times out", async (t) => {
  const dir = home(t);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const listener = await createConnectServer({
    home: dir, port: 0, timeoutMs: 100,
    verify: async () => { await pending; return true; },
  });
  t.after(() => listener.close());
  const response = post(listener.port, "https://clanksmith.com", { token: TOKEN });
  await assert.rejects(listener.done, /timeout/);
  release();
  assert.equal((await response).status, 408);
  assert.equal(loadCredential(dir), null);
});

test("tray verification updates status from the saved candidate and keeps listening for account changes", async (t) => {
  const dir = home(t);
  let verified: object | undefined;
  let active = "";
  let candidate = "";
  const listener = await createConnectServer({
    home: dir, port: 0,
    verify: async (value, expected) => {
      candidate = expected || "";
      verified = value;
      return value.token === TOKEN;
    },
    signedIn: () => Boolean(active),
    status: () => ({ checkedAt: 123, accountId: active }),
    onSaved: (value) => {
      if (verified === value && loadCredential(dir)?.token === TOKEN) active = candidate;
    },
  });
  t.after(() => listener.close());
  for (const accountId of ["member-1", "member-2"]) {
    const result = await post(listener.port, "https://clanksmith.com", { token: TOKEN, accountId });
    assert.equal(result.status, 200);
    assert.deepEqual(JSON.parse(result.body), { ok: true, checkedAt: 123, accountId, signedIn: true });
  }
});
