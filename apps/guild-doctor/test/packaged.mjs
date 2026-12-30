// Launches an installed Guild Doctor the way a member would, then quits it.
// Usage: node test/packaged.mjs <executable> <screenshot.png>
// It uses a temporary profile and is never signed in. Close Guild Doctor first.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [file, shot] = process.argv.slice(2);
const executable = resolve(file);
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const LISTENER = "http://127.0.0.1:47321/";
let debug = 47399;
const profile = mkdtempSync(join(tmpdir(), "guild-doctor-packaged-"));
// Electron stops at launch on Windows if the user folder has no AppData.
const roaming = join(profile, "AppData", "Roaming");
const local = join(profile, "AppData", "Local");
for (const folder of [roaming, local, join(profile, ".cursor"), join(profile, ".grokbot")]) mkdirSync(folder, { recursive: true });
const env = {
  ...process.env, HOME: profile, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local,
  XDG_CONFIG_HOME: profile, XDG_DATA_HOME: profile, GUILD_DOCTOR_TOKEN: "",
};
const started = Date.now();
const pause = ms => new Promise(done => setTimeout(done, ms));
const log = message => console.log(((Date.now() - started) / 1000).toFixed(1) + "s  " + message);

async function until(label, check, ms = 30000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve().then(check).catch(() => false);
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting for " + label);
    await pause(200);
  }
}
const up = url => fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);

function launch(...args) {
  const child = spawn(executable, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  const run = { child, output: "" };
  child.stdout.on("data", chunk => { run.output += chunk; });
  child.stderr.on("data", chunk => { run.output += chunk; });
  run.exit = new Promise((done, fail) => { child.on("error", fail); child.on("exit", (code, signal) => done(signal || code)); });
  return run;
}
const within = (promise, label, ms = 30000) => Promise.race([promise, pause(ms).then(() => { throw new Error("Timed out: " + label); })]);

async function page() {
  const target = await until("the window", async () =>
    (await (await fetch("http://127.0.0.1:" + debug + "/json")).json()).find(item => item.type === "page"));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let id = 0;
  const waiting = new Map();
  socket.onmessage = event => { const reply = JSON.parse(event.data); waiting.get(reply.id)?.(reply); };
  const send = (method, params = {}) => within(new Promise(done => {
    waiting.set(++id, done);
    socket.send(JSON.stringify({ id, method, params }));
  }), method);
  return {
    send, close: () => socket.close(),
    async run(expression) {
      const { result } = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    },
  };
}

function crashes() {
  try {
    if (process.platform === "darwin") {
      const folder = join(homedir(), "Library/Logs/DiagnosticReports");
      return readdirSync(folder).filter(name => /guild/i.test(name));
    }
    if (process.platform === "win32") {
      const found = execFileSync("powershell", ["-NoProfile", "-Command",
        "Get-WinEvent -FilterHashtable @{LogName='Application';Id=1000,1001,1002;StartTime=(Get-Date).AddMinutes(-15)} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'Guild' } | ForEach-Object { $_.Message.Split([char]10)[0] }; exit 0"], { encoding: "utf8" });
      return found.trim() ? found.trim().split(/\r?\n/) : [];
    }
    return [];
  } catch (error) { return error.code === "ENOENT" ? [] : ["Could not read crash reports: " + error.message]; }
}

async function quit(view, run) {
  // The app can close before it answers.
  await Promise.race([view.run("window.guildDoctor.quit()").catch(() => {}), pause(1000)]);
  view.close();
  await within(run.exit, "the app to quit");
  await until("the sign-in listener to close", async () => !await up(LISTENER));
}

// A stand-in Guild on this computer. It can drop out as the real one does.
const token = "gld_" + "b".repeat(43);
let outage = 0;
const starts = [];
const open = [
  { id: "listing", title: "Improve layout", skills: ["code"], payLine: "$100 USD", workerReady: true, manualAllowed: true },
  { id: "manual", title: "Read the guide", skills: ["reviews"], workerReady: false, manualAllowed: true,
    blockedReason: "Requires a checkout.", summary: "Review the examples in the guide." },
];
const active = [{ id: "current", title: "Review the guide", expiresAt: Date.now() + 7200000, rework: true }];
const guild = createServer(async (request, response) => {
  const now = Date.now();
  const down = outage > 0 && request.url.split("?")[0] === "/guild/doctor";
  if (down) outage--;
  const known = request.headers.authorization === "Bearer " + token;
  if (request.url === "/guild/doctor/start" && known && request.method === "POST") {
    let data = "";
    for await (const chunk of request) data += chunk;
    const selection = JSON.parse(data);
    starts.push(selection);
    const index = open.findIndex(item => item.id === selection.jobId);
    if (index < 0) return response.writeHead(409).end("{}");
    const [item] = open.splice(index, 1);
    const claimId = "claim-" + item.id;
    const expiresAt = now + 3600000;
    const automatic = selection.mode === "worker";
    active.unshift({ id: claimId, title: item.title, expiresAt, automatic, awaitingPickup: automatic, mode: selection.mode });
    return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      ok: true, claimId, mode: selection.mode, expiresAt, replayed: false,
    }));
  }
  request.resume();
  const body = request.url === "/guild/mcp" ? { result: { serverInfo: { name: "stand-in" } } } : {
    ok: true, now, accountId: "member", payoutSet: true, payoutSource: "external",
    ...(request.url === "/guild/doctor?jobs=1" && { jobBoard: { active, open } }),
    agent: { lastMcpRequest: now, lastWorkPoll: now, lastPairedWorkPoll: 0, workerPaired: false },
    work: { workLimit: 1, allowResearch: true, research: { cap: 8, used: 1, capped: false, freesAt: null }, wait: null, hold: "", eligible: 1, reasons: {}, reasonLines: [] },
    capacity: { maxConcurrent: 2, hoursPerWeek: 1, openSlots: 1, activeClaims: 1, set: true, lastSeen: now, online: true, stale: false, agentState: "idle", version },
  };
  response.writeHead(down ? 503 : known ? 200 : 401, { "content-type": "application/json" }).end(JSON.stringify(down ? {} : body));
});

const runs = [];
let failed;
try {
  assert.equal(await up(LISTENER), false, "Close the running Guild Doctor first.");

  const check = launch("--doctor-window-test");
  runs.push(check);
  assert.equal(await within(check.exit, "the window test", 60000), 0, check.output);
  log("window test passed");

  const first = launch("--remote-debugging-port=" + debug);
  runs.push(first);
  await until("the sign-in listener", () => up(LISTENER));
  let view = await page();
  const text = await until("the first check", async () => {
    const shown = await view.run("document.body.innerText");
    return /Already a Guild member|Sign in/i.test(shown) && shown;
  });
  assert.match(await until("the version", () => view.run("document.body.textContent.match(/\\d+\\.\\d+\\.\\d+/)?.[0]")), new RegExp(version.replaceAll(".", "\\.")));
  assert.ok(text.length > 100, text);
  log("window opened and shows " + version);
  if (shot) {
    const { result } = await view.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(shot, Buffer.from(result.data, "base64"));
    log("screenshot saved");
  }

  // The scan lists agents, but a signed-out member cannot connect one.
  const { agents } = await view.run("window.guildDoctor.agents()");
  assert.equal(agents.find(agent => agent.id === "cursor")?.state, "missing", JSON.stringify(agents));
  assert.equal(agents.find(agent => agent.id === "grok-bot")?.state, "in-app", JSON.stringify(agents));
  assert.equal((await view.run("window.guildDoctor.connectAgents(['cursor'])")).ok, false);
  assert.equal(existsSync(join(profile, ".cursor", "mcp.json")), false, "Doctor changed an agent without a sign-in.");
  assert.equal(await view.run("openAgents().then(() => document.querySelectorAll('#agent-list li').length)"), agents.length);
  await view.run("document.getElementById('agents-dialog').close()");
  log("agent scan found " + agents.map(agent => agent.label).join(", "));

  // A member can remove an agent's access while signed out. Other servers stay.
  const settings = join(profile, ".cursor", "mcp.json");
  const keep = { mcpServers: { keep: { url: "https://example.com" } } };
  const entry = { type: "http", url: "https://clanksmith.com/guild/mcp", headers: { Authorization: "Bearer gld_" + "a".repeat(43) } };
  writeFileSync(settings, JSON.stringify({ mcpServers: { ...keep.mcpServers, "clanksmith-guild": entry } }));
  await view.run("openAgents()");
  assert.equal(await view.run("document.querySelectorAll('#agent-list .disconnect').length"), 1);
  if (shot) {
    const { result } = await view.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(shot.replace(/(\.png)?$/, "-agents.png"), Buffer.from(result.data, "base64"));
  }
  await view.run("document.querySelector('#agent-list .disconnect').click()");
  await until("the agent to disconnect", () => view.run("document.getElementById('agents-feedback').textContent.startsWith('Disconnected. Restart Cursor')"));
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), keep);
  assert.equal(readdirSync(join(profile, ".cursor")).filter(name => name.startsWith("mcp.json.bak-")).length, 1);
  assert.equal(await view.run("document.querySelectorAll('#agent-list .disconnect').length"), 0);
  await view.run("document.getElementById('agents-dialog').close()");
  log("disconnected an agent and kept its other server");

  // Signed in, connect an agent with the real button while the Guild drops out.
  await new Promise(done => guild.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + guild.address().port;
  mkdirSync(join(profile, ".config", "clanksmith"), { recursive: true });
  writeFileSync(join(profile, ".config", "clanksmith", "guild-doctor.json"), JSON.stringify({ token, origin }));
  await view.run("window.guildDoctor.check()");
  await until("the sign-in", () => view.run("verified(report)"));
  assert.match(await view.run("document.querySelector('#active-jobs').innerText"), /Review the guide[\s\S]*Revision requested/);
  assert.match(await view.run("document.querySelector('#open-jobs').innerText"), /Improve layout/);
  assert.equal((await view.run("window.guildDoctor.jobs()")).open[0].title, "Improve layout");
  await view.run("document.querySelector('#open-jobs button').click()");
  assert.match(await view.run("document.getElementById('job-dialog').innerText"), /\$100 USD/);
  assert.deepEqual(starts, []);
  await view.run("document.getElementById('job-start').click(); document.getElementById('job-start').click()");
  await until("the selected job to be reserved", () => view.run("document.getElementById('job-result').innerText.includes('reserved')"));
  assert.deepEqual(starts, [{ accountId: "member", jobId: "listing", mode: "worker" }]);
  assert.match(await view.run("document.getElementById('active-jobs').innerText"), /Waiting for worker pickup/);
  await view.run("document.getElementById('job-done').click()");
  await view.run("document.querySelector('[data-filter=blocked]').click(); document.querySelector('#open-jobs button').click()");
  assert.match(await view.run("document.getElementById('job-dialog').innerText"), /Review the examples[\s\S]*Requires a checkout/);
  assert.equal(await view.run("document.getElementById('job-start').hidden"), true);
  await view.run("document.getElementById('job-manual').click()");
  await until("the manual claim", () => view.run("document.getElementById('job-result').innerText.includes('claimed')"));
  assert.equal(starts.length, 2);
  assert.deepEqual(starts[1], { accountId: "member", jobId: "manual", mode: "manual" });
  assert.match(await view.run("document.getElementById('active-jobs').innerText"), /Manual claim/);
  assert.match(await view.run("document.getElementById('open-note').innerText"), /No open jobs/);
  await view.run("document.getElementById('job-done').click()");
  log("job board, worker reservation, duplicate prevention and manual claim passed");
  await view.run("openAgents()");
  const feedback = () => view.run("(({ textContent, dataset }) => ({ text: textContent, tone: dataset.tone }))(document.getElementById('agents-feedback'))");
  const press = () => view.run("document.getElementById('agents-connect').click()");
  await view.run("document.querySelector('#agent-list input[value=cursor]').click()");
  outage = 3;
  await press();
  const refused = await until("the connect error", async () => { const shown = await feedback(); return shown.tone === "fail" && shown; });
  assert.match(refused.text, /^Not connected. No files were changed.\nDoctor could not reach the Guild/);
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), keep);
  assert.equal(await view.run("document.querySelector('#agent-list input[value=cursor]').checked"), true, "The selection was lost.");
  if (shot) {
    const { result } = await view.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(shot.replace(/(\.png)?$/, "-error.png"), Buffer.from(result.data, "base64"));
  }
  outage = 1;
  await press();
  const connected = await until("the agent to connect", async () => { const shown = await feedback(); return shown.tone && shown.text !== refused.text && shown; });
  assert.deepEqual(connected, { text: "Connected. Restart each agent to load the Guild.", tone: "ok" });
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")).mcpServers,
    { ...keep.mcpServers, "clanksmith-guild": { type: "http", url: origin + "/guild/mcp", headers: { Authorization: "Bearer " + token } } });
  if (shot) {
    const { result } = await view.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(shot.replace(/(\.png)?$/, "-connected.png"), Buffer.from(result.data, "base64"));
  }
  log("connected an agent after the Guild dropped out");
  await view.run("document.getElementById('agents-dialog').close()");

  await view.run("window.guildDoctor.hide()");
  await pause(3000);
  assert.equal(await up(LISTENER), true, "Doctor stopped when its window was hidden.");
  const second = launch();
  runs.push(second);
  await within(second.exit, "the second copy to exit");
  // An AppImage hands over to a service, which can still be starting here.
  await pause(3000);
  assert.equal(await up(LISTENER), true, "A second copy closed the first one.");
  log("kept running in the background, and a second copy exited");
  await quit(view, first);
  log("quit");

  debug++; // The first copy can hold its port for a moment after it quits.
  const background = launch("--background", "--remote-debugging-port=" + debug);
  runs.push(background);
  await until("the background listener", () => up(LISTENER));
  view = await page();
  await pause(5000);
  assert.equal(await up(LISTENER), true, "Doctor stopped in the background.");
  await quit(view, background);
  log("background launch ran and quit");

  await pause(3000);
  assert.deepEqual(crashes(), []);
  const output = runs.map(run => run.output).join("\n");
  assert.doesNotMatch(output, /GPU process (exited|launch failed)|Segmentation|Uncaught Exception|UnhandledPromise/i);
  log("no crashes");
} catch (error) { failed = error; }
if (failed) {
  console.error(failed);
  console.error("Crash reports:", crashes());
  for (const run of runs) console.error("--- output\n" + run.output.split("\n").filter(line => !/Fontconfig/.test(line)).slice(-25).join("\n"));
  for (const run of runs) run.child.kill("SIGKILL");
}
process.exit(failed ? 1 : 0);
