import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { attemptDoctorConnect, CONNECT_COMMAND, doctorButtonLabel, LINUX_OFFLINE_HELP, OFFLINE_HELP } from "./guild-doctor-handoff.js";

test("the connect button stays quiet only while it is trying, then says what happened", async () => {
  assert.equal(doctorButtonLabel("trying"), "Trying");
  assert.equal(doctorButtonLabel("connected"), "Connected");
  assert.equal(doctorButtonLabel("idle"), "Connect Guild Doctor");
  assert.equal(OFFLINE_HELP.includes("\u2014") || OFFLINE_HELP.includes("\u2013"), false);
  assert.match(OFFLINE_HELP, new RegExp(CONNECT_COMMAND.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  let launches = 0;
  const offline = await attemptDoctorConnect({
    probe: async () => null,
    launch: () => { launches += 1; },
    fetchToken: async () => ({ token: "gld_unused" }),
    postToken: async () => true,
    sleep: async () => {},
    tries: 2,
  });
  assert.equal(launches, 1);
  assert.equal(offline.state, "offline");
  assert.equal(offline.help, OFFLINE_HELP);

  const posted = [];
  const connected = await attemptDoctorConnect({
    probe: async () => ({ ok: true, signedIn: false }),
    launch: () => { throw new Error("protocol link is unused when the loopback is up"); },
    fetchToken: async () => ({ token: "gld_token" }),
    postToken: async (token) => { posted.push(token); return true; },
    sleep: async () => {},
  });
  assert.equal(connected.state, "connected");
  assert.equal(connected.message, "Connected");
  assert.deepEqual(posted, ["gld_token"]);

  let probes = 0;
  const waited = await attemptDoctorConnect({
    probe: async () => (++probes >= 3 ? { ok: true } : null),
    launch: () => {},
    fetchToken: async () => ({ token: "gld_later" }),
    postToken: async () => true,
    sleep: async () => {},
  });
  assert.equal(waited.state, "connected");
  assert.equal(probes, 3);

  const linux = await attemptDoctorConnect({
    probe: async () => null,
    launch: null,
    fetchToken: async () => { throw new Error("token requested before Guild Doctor answered"); },
    postToken: async () => true,
    sleep: async () => { throw new Error("linux should not wait on a custom scheme"); },
  });
  assert.equal(linux.state, "offline");
  assert.equal(linux.help, LINUX_OFFLINE_HELP);

  const rejected = await attemptDoctorConnect({
    probe: async () => ({ ok: true }),
    launch: () => {},
    fetchToken: async () => ({ token: "gld_no" }),
    postToken: async () => false,
    sleep: async () => {},
  });
  assert.equal(rejected.state, "rejected");
  assert.match(rejected.message, /did not accept/);
});

test("the onboarding page wires Trying, Connected, and the copy fallback", () => {
  const js = readFileSync(new URL("./guild-onboarding.js", import.meta.url), "utf8");
  const copy = readFileSync(new URL("./guild-copy.js", import.meta.url), "utf8");
  assert.match(js, /targetAddressSpace: "loopback"/);
  assert.match(js, /keep: true/);
  assert.doesNotMatch(js, /setInterval\(pollDoctor/);
  assert.match(js, /doctorButtonLabel\("trying"\)/);
  assert.match(js, /doctorButtonLabel\("connected"\)/);
  assert.match(js, /id="copy-agent-instructions"|copy-agent-instructions/);
  assert.match(js, /Copy agent instructions/);
  assert.match(js, /textContent = "Copied"/);
  assert.match(copy, /navigator\.clipboard/);
  assert.match(copy, /textarea/);
  assert.match(copy, /execCommand\("copy"\)/);
  assert.match(copy, /setSelectionRange/);
});
