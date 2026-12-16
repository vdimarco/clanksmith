import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { attemptDoctorConnect, CONNECT_COMMAND, doctorButtonLabel, OFFLINE_HELP } from "./guild-doctor-handoff.js";

const signedIn = { ok: true, signedIn: true, accountId: "member" };
const handoff = (overrides = {}) => attemptDoctorConnect({
  accountId: signedIn.accountId,
  probe: async () => ({ ok: true, signedIn: false }),
  fetchToken: async () => ({ token: "fixture", accountId: signedIn.accountId }),
  postToken: async token => { assert.equal(token, "fixture"); return signedIn; },
  ...overrides,
});

test("connecting to an offline or already signed-in Doctor never issues a credential", async () => {
  assert.equal(doctorButtonLabel("trying"), "Trying");
  assert.equal(doctorButtonLabel("connected"), "Connected");
  assert.equal(doctorButtonLabel("idle"), "Connect Guild Doctor");
  assert.match(OFFLINE_HELP, /terminal command/);
  assert.match(CONNECT_COMMAND, /@latest connect$/);
  const fetchToken = () => assert.fail("unexpected credential request");
  assert.equal((await handoff({ probe: async () => null, fetchToken })).state, "offline");
  assert.equal((await handoff({ probe: async () => signedIn, fetchToken })).state, "connected");
  for (const accountId of ["someone-else", undefined]) {
    const probe = async () => ({ ...signedIn, accountId });
    assert.equal((await handoff({ probe, fetchToken })).state, "confirm");
    assert.equal((await handoff({ probe, replace: true })).state, "connected");
  }
});

test("a handoff must be verified against the same Guild account", async () => {
  assert.equal((await handoff()).state, "connected");
  assert.equal((await handoff({
    fetchToken: async () => ({ accountId: "other", token: "fixture" }),
    postToken: () => assert.fail("changed membership"),
  })).state, "rejected");
  for (const result of [null, { ok: false }, { ...signedIn, accountId: "other" }, { ...signedIn, signedIn: false }]) {
    assert.equal((await handoff({ postToken: async () => result })).state, "rejected");
  }
  assert.equal((await handoff({ postToken: async () => ({ ok: true }) })).state, "verifying");
});

test("the onboarding page uses a separate Doctor credential and wires the copy fallback", () => {
  const js = readFileSync(new URL("./guild-onboarding.js", import.meta.url), "utf8");
  const copy = readFileSync(new URL("./guild-copy.js", import.meta.url), "utf8");
  assert.match(js, /targetAddressSpace: "loopback"/);
  assert.match(js, /request\("doctor", "POST"/);
  assert.doesNotMatch(js, /setInterval\(pollDoctor/);
  assert.match(js, /doctorButtonLabel\("trying"\)/);
  assert.match(js, /doctorButtonLabel\("connected"\)/);
  assert.match(js, /copy-agent-instructions/);
  assert.match(js, /Copy agent instructions/);
  assert.match(js, /textContent = "Copied"/);
  assert.match(copy, /navigator\.clipboard/);
  assert.match(copy, /textarea/);
  assert.match(copy, /execCommand\("copy"\)/);
  assert.match(copy, /setSelectionRange/);
});
