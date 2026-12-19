import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createPreferences } from "../src/preferences.js";

test("resume requires an active verified worker and stays scoped across launches", t => {
  const dir = mkdtempSync(join(tmpdir(), "doctor-prefs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const id = { accountId: "private-member", agent: "codex", origin: "https://clanksmith.com" };
  const prefs = createPreferences(dir);
  assert.equal(prefs.shouldResume(id), false);
  assert.equal(prefs.alerts(), true);
  assert.throws(() => prefs.setResume(true, id));
  assert.throws(() => prefs.setResume(true, { running: true }));
  prefs.setResume(true, { ...id, running: true });
  prefs.setAlerts(false);
  assert.doesNotMatch(readFileSync(join(dir, "preferences.json"), "utf8"), /private-member|clanksmith|codex/);
  const restarted = createPreferences(dir);
  assert.equal(restarted.alerts(), false);
  assert.equal(restarted.shouldResume(id), true);
  for (const change of [{ accountId: "other" }, { origin: "https://elsewhere" }, { agent: "claude" }])
    assert.equal(restarted.shouldResume({ ...id, ...change }), false);
  restarted.setResume(false);
  assert.equal(createPreferences(dir).shouldResume(id), false);
  writeFileSync(join(dir, "preferences.json"), "incomplete");
  assert.equal(createPreferences(dir).shouldResume(id), false);
});

test("reviewed agents persist so the member is asked once, and a new agent is asked about", t => {
  const dir = mkdtempSync(join(tmpdir(), "doctor-prefs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefs = createPreferences(dir);
  prefs.reviewAgents(["cursor", "grok"]);
  prefs.setAlerts(false);
  const restarted = createPreferences(dir);
  assert.deepEqual(restarted.reviewedAgents(), ["cursor", "grok"]);
  restarted.reviewAgents(["grok", "muse"]);
  assert.deepEqual(createPreferences(dir).reviewedAgents(), ["cursor", "grok", "muse"]);
  assert.equal(createPreferences(dir).alerts(), false);
});
