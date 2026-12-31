// Run with node --test worker/doctor-chart.test.mjs and a local Playwright Chromium.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { doctorWebSnapshot } from "./guild/doctor-web.mjs";

const origin = "https://example.test";
async function doctorPage(t, readStatus) {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
    if (url.pathname === "/guild/app/status") {
      const snapshot = readStatus(Number(url.searchParams.get("day")));
      return route.fulfill({ json: { ok: true, accountId: "demo", ...snapshot } });
    }
    const path = url.pathname === "/guild/app/" ? "/guild/app/index.html" : url.pathname;
    if (!/^\/(guild\/app\/|fonts\/)?[a-z0-9.-]+$/i.test(path)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL("../site" + path, import.meta.url)) });
  });
  return page;
}

test("Doctor charts all failed and rejected starts and drills down to matching explanations", async t => {
  const now = Date.UTC(2026, 11, 30, 12);
  const yesterday = Date.UTC(2026, 11, 29);
  const member = { id: "demo", handle: "Alex" };
  const claims = [
    { id: "error", memberId: member.id, status: "failed", failReason: "model:timeout", claimedAt: yesterday },
    { id: "review", memberId: member.id, status: "rejected", note: "Missing evidence.", claimedAt: yesterday },
    ...Array.from({ length: 120 }, (_, i) =>
      ({ id: "job-" + i, memberId: member.id, status: "accepted", claimedAt: now - i })),
  ];
  const page = await doctorPage(t, day => doctorWebSnapshot(member, claims, null, now, day));
  await page.goto(origin + "/guild/app/");
  const bars = page.locator("#bars button");
  const bar = bars.nth(5);
  await bar.waitFor();
  assert.equal(await bars.count(), 7);
  assert.equal(await page.locator("#total").innerText(), "122");
  assert.equal(await page.locator(".legend .other").innerText(), "120 other");
  assert.equal(await bars.first().locator(".bar span").count(), 0);
  assert.match(await bar.getAttribute("aria-label"), /2 starts · 1 failed · 1 rejected/);
  for (const status of ["failed", "rejected"]) {
    assert.equal(await page.locator(".legend ." + status).innerText(), "1 " + status);
    const segment = await bar.locator(".bar ." + status).boundingBox();
    const stack = await bar.locator(".bar").boundingBox();
    assert.ok(segment.height > 0 && segment.y >= stack.y && segment.y + segment.height <= stack.y + stack.height);
  }
  assert.equal(await bars.last().locator(".bar .failed, .bar .rejected").count(), 0);
  await bar.press("Enter");
  for (const [status, message] of [["failed", "timed out"], ["rejected", "Missing evidence"]]) {
    await page.locator('#day-summary [data-status="' + status + '"]').click();
    assert.equal(await page.locator("#jobs li").count(), 1);
    assert.ok((await page.locator("#jobs").innerText()).includes(message));
  }
});

test("Doctor separates partial checks from review and keeps blocked retries out of the queue", async t => {
  const partial = { status: "passed", coverage: "partial", total: 2, passed: 2, failed: 0, summary: "Only the request was tested." };
  const rejected = { title: "Tax export", status: "rejected", explanation: "No CSV was generated.", tests: partial };
  const retry = { state: "stopped", attempt: 1 };
  const page = await doctorPage(t, () => ({
    now: Date.now(), week: Array(7).fill(0), limit: "continuous",
    retries: { enabled: true, queued: 0, running: 0, stopped: 1, needsEvidence: 1 },
    jobs: [
      { ...rejected, id: "old", explanation: "Original review.", tests: { ...partial, preflight: true },
        retry: { ...retry, tests: partial, superseded: true, rejection: rejected.explanation } },
      { ...rejected, id: "new", retry },
      { id: "blocked", title: "Keyboard", status: "rejected", tests: { status: "skipped" },
        retry: { state: "needs_evidence", attempt: 0, reason: "Waiting for an iOS test." } },
      { id: "failed", title: "Failed checks", status: "submitted", tests: { status: "failed", coverage: "partial" } },
    ],
  }));
  await page.goto(origin + "/guild/app/#activity/retries");
  const filter = page.locator("#filter");
  await filter.waitFor();
  assert.match(await page.locator("#retry-counts").innerText(), /1 needs evidence/);
  assert.equal(await page.locator(".job").count(), 2);
  await filter.selectOption("needs-evidence");
  await page.locator(".job").click();
  assert.match(await page.locator("#content").innerText(), /Needs evidence.*Waiting for an iOS test/s);
  assert.equal(await page.locator("#retry-now").count(), 0);
  await page.locator("#dismiss").click();
  await filter.selectOption("test-partial");
  assert.equal(await page.locator(".job-tests").innerText(), "Partially tested");
  await page.locator(".job").click();
  assert.match(await page.locator("#content").innerText(), /No CSV was generated.*Partially tested.*Only the request was tested.*2 passed/s);
  await page.locator("#dismiss").click();
  await filter.selectOption("all");
  await page.locator('[data-job="old"]').click();
  assert.match(await page.locator("#content").innerText(), /Why the retry was rejected.*No CSV.*Retry tests.*original draft.*Original review.*Preflight tests · Partially tested/s);
  await page.locator("#dismiss").click();
  await filter.selectOption("test-failed");
  assert.equal(await page.locator(".job-tests").innerText(), "Tests · failed");
});

test("a paired account without a check-in explains empty history and drops its name on switch", async t => {
  const now = Date.now();
  const handle = "a".repeat(64);
  let member = { id: "first", handle, workerKey: "paired" };
  const page = await doctorPage(t, () => ({
    ...doctorWebSnapshot(member, [], null, now), accountId: member.id,
  }));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(origin + "/guild/app/#activity/retries");
  const empty = page.locator("#empty");
  const change = empty.getByRole("link", { name: "Switch account" });
  await change.waitFor();
  assert.match(await empty.innerText(), /No worker has checked in/);
  assert.equal(await empty.locator("strong").innerText(), "Signed in as " + handle);
  assert.equal(await change.getAttribute("href"), "/guild/switch");
  assert.equal(await page.locator("#clear").isVisible(), false);
  assert.equal(await empty.evaluate(e => e.scrollWidth > e.clientWidth), false);
  await page.locator("#account").click();
  assert.equal(await page.locator("#content .text-link").getAttribute("href"), "/guild/switch");
  await page.locator("#dismiss").click();
  member = { id: "second", handle: "Alex", workerKey: "paired", lastPairedWorkPoll: now };
  await page.locator("#refresh").click();
  await change.waitFor({ state: "detached" });
  assert.equal((await page.locator("body").textContent()).includes(handle), false);
  assert.equal(await page.locator("#account").innerText(), "A");
});
