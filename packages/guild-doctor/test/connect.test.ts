import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createConnectServer, runConnect } from "../src/connect.ts";
import { loadCredential } from "../src/credential.ts";

const TOKEN = "gld_" + "d".repeat(43);

function home() {
  return mkdtempSync(join(tmpdir(), "guild-doctor-connect-"));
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

test("the connect listener checks origin, saves the token, and times out", async () => {
  const dir = home();
  const listener = await createConnectServer({ home: dir, port: 0, timeoutMs: 5000 });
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

    const saved = post(listener.port, "https://www.clanksmith.com", { token: TOKEN, origin: "https://clanksmith.com" });
    const result = await listener.done;
    assert.equal((await saved).status, 200);
    assert.equal(result.token, TOKEN);
    assert.equal(result.origin, "https://clanksmith.com");
    const loaded = loadCredential(dir);
    assert.equal(loaded?.token, TOKEN);
    assert.equal(loaded?.origin, "https://clanksmith.com");
    const mode = statSync(join(dir, ".config", "clanksmith", "guild-doctor.json")).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(readFileSync(join(dir, ".config", "clanksmith", "guild-doctor.json"), "utf8").includes(TOKEN), true);
  } finally {
    await listener.close();
  }

  const quiet = home();
  const timed = await createConnectServer({ home: quiet, port: 0, timeoutMs: 50 });
  try {
    await assert.rejects(timed.done, /timeout/);
    assert.equal(loadCredential(quiet), null);
  } finally {
    await timed.close();
  }
});

test("runConnect prints the page URL when the browser does not open and exits on timeout", async () => {
  const lines: string[] = [];
  const result = await runConnect({
    home: home(),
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
