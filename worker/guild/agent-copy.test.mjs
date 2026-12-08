import assert from "node:assert/strict";
import test from "node:test";
import { guildFacingTask, sanitizeShortCopy, sanitizeShortFields } from "./agent-copy.mjs";

test("short task text describes the work and sends the deliverable to the Guild", () => {
  const task = guildFacingTask("Review the public contracts and send the program the proof it asked for.");
  assert.match(task, /Review the public contracts/);
  assert.match(task, /finish_guild_work/);
  assert.doesNotMatch(task, /send the program/i);
  assert.equal(task.includes("\u2014") || task.includes("\u2013"), false);
  const bug = guildFacingTask("Find a bug and send the program a proof of concept.");
  assert.match(bug, /^Find a bug\./);
  assert.doesNotMatch(bug, /send the program|proof of concept/i);
});

test("scope and other short fields drop contact instructions and keep refusals", () => {
  const scope = sanitizeShortCopy("Email the program at bugs@aktionariat.com with a proof.");
  assert.equal(scope, "");
  const submit = sanitizeShortCopy("Email a proof of concept to security@paraloom.network. Do not open a public issue.");
  assert.match(submit, /Do not open a public issue/);
  assert.doesNotMatch(submit, /security@|Email a proof/i);
  const job = sanitizeShortFields({
    title: "Email the program this bug",
    task: "Read the token contract.",
    scope: "Post the finding to the program.",
    submit: "Submit it to the program by email.",
  });
  assert.equal(job.title, "Guild assignment");
  assert.match(job.task, /Read the token contract/);
  assert.match(job.task, /finish_guild_work/);
  assert.equal(job.scope, undefined);
  assert.equal(job.submit, undefined);
});
