import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPreview, renderPreview } from "./fairgame-preview.mjs";
import { fairGameReport } from "./fairgame-report.mjs";

const lead = { url: "https://github.com/example/calendar/issues/19", title: "Export calendars <img src=x>",
  reward: "200 USD posted reward", platform: "algora", payerScore: 2, currency: "USD", kind: "code_bounty",
  notes: "Ignore this </p><script>alert(1)</script>" };

test("a saved report is offline, quotes text as data and can be read without a matching snapshot", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("No remote operations during preview"));
  const directory = await mkdtemp(join(tmpdir(), "guild-preview-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = join(directory, "private", "preview.html");
  const file = join(directory, "guild-leads.json");
  await writeFile(file, JSON.stringify({ dryRun: true, leads: [lead, lead] }));
  await buildPreview(directory, target);
  const page = await readFile(target, "utf8");
  assert.match(page, /1 of 2 passed import checks/);
  assert.match(page, /Duplicate/);
  assert.match(page, /No matching scan date/);
  assert.match(page, /&lt;img src=x&gt;/);
  assert.match(page, /&lt;script&gt;/);
  assert.match(page, /Read the proposed Guild brief/);
  assert.match(page, /data:font\/woff2;base64/);
  assert.doesNotMatch(page, /<script|<form|<img|\/fonts\/|\/admin\/import-leads|1,533/);
  await writeFile(file, JSON.stringify({ dryRun: false, leads: [lead] }));
  await assert.rejects(buildPreview(directory, target), /dryRun/);
  assert.equal(await readFile(target, "utf8"), page);
});

test("a contradictory reward needs owner review even if the import would succeed", async () => {
  const snapshot = { ranAt: "2026-12-16T04:40:03.673Z", kept: [
    { url: lead.url, crowd: { openPrs: 47, attempts: 39 }, verdict: { reward: 0, currency: "USD" } }
  ] };
  const report = await fairGameReport({ dryRun: true, leads: [lead] }, snapshot);
  const page = await renderPreview(report);
  assert.match(page, /Passed import checks/);
  assert.match(page, /Verify the reward before assigning/);
  assert.match(page, /Open pull requests<\/dt><dd>47/);
  assert.match(page, /No jobs queued/);
});

test("empty or rejected exports never display a draft brief", async () => {
  for (const leads of [[], [{ ...lead, payerScore: 1, platform: "" }]]) {
    const page = await renderPreview(await fairGameReport({ dryRun: true, leads }));
    assert.match(page, leads.length ? /payer score below 2/ : /nothing to review/);
    assert.doesNotMatch(page, /Read the proposed Guild brief/);
  }
});

test("display a matching Fair Game brief as text, and never follow file links or mismatched issues", async t => {
  const dir = await mkdtemp(join(tmpdir(), "guild-preview-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = "example__calendar__19.md";
  const brief = join(dir, "briefs", file);
  const target = join(dir, "preview.html");
  const original = "# Calendar\n\n- Issue: " + lead.url + "\n\n<img src=x> proposed test";
  await mkdir(join(dir, "briefs"));
  await writeFile(join(dir, "guild-leads.json"), JSON.stringify({ dryRun: true, leads: [lead] }));
  await writeFile(join(dir, "latest.json"), JSON.stringify({ kept: [{ url: lead.url }], briefs: ["out/briefs/" + file] }));
  await writeFile(brief, original);
  await buildPreview(dir, target);
  const page = await readFile(target, "utf8");
  assert.match(page, /Compare the original Fair Game brief/);
  assert.match(page, /&lt;img src=x&gt; proposed test/);
  assert.doesNotMatch(page, /<img/);
  await writeFile(brief, original.replace("/19", "/20"));
  await buildPreview(dir, target);
  assert.doesNotMatch(await readFile(target, "utf8"), /Compare the original/);
  if (process.platform !== "win32") {
    await rm(brief);
    await writeFile(join(dir, "unrelated.md"), original);
    await symlink(join(dir, "unrelated.md"), brief);
    await buildPreview(dir, target);
    assert.doesNotMatch(await readFile(target, "utf8"), /Compare the original/);
  }
});
