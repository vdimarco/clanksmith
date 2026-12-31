// Run with node --test worker/doctor-chart.test.mjs and a local Playwright Chromium.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { doctorWebSnapshot } from "./guild/doctor-web.mjs";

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
  const origin = "https://example.test";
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
      const snapshot = doctorWebSnapshot(member, claims, null, now, Number(url.searchParams.get("day")));
      return route.fulfill({ json: { ok: true, accountId: "demo", ...snapshot } });
    }
    const path = url.pathname === "/guild/app/" ? "/guild/app/index.html" : url.pathname;
    if (!/^\/(guild\/app\/|fonts\/)?[a-z0-9.-]+$/i.test(path)) return route.abort();
    return route.fulfill({ path: fileURLToPath(new URL("../site" + path, import.meta.url)) });
  });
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
