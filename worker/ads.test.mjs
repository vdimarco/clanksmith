import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { PIXEL_INLINE, PIXEL_SCRIPT, PIXEL_SDK, injectPixel } from "./ads.mjs";
import { handleRequest } from "./site.mjs";

const env = {
  ASSETS: {
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/page") {
        return new Response("<!doctype html><html><head><title>Hi</title></head><body>Hi</body></html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      return new Response("ok", { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  },
};

function sha256(text) {
  return createHash("sha256").update(text).digest("base64");
}

test("jobs HTML boots the Ads Manager pixel and the CSP allows it", async () => {
  const jobs = await handleRequest(new Request("https://clanksmith.com/jobs?utm_source=chatgpt"), env);
  const html = await jobs.text();
  assert.match(html, /<head><script>\n!function\(w,d,s,u\)/);
  assert.equal(html.includes(PIXEL_SCRIPT), true);
  assert.match(html, /debug:true/);
  assert.match(html, /5qspFS1psFkULHwaXneXrA/);
  assert.match(html, /src="\/oaiq\.js"/);
  assert.equal(html.includes("\u2014"), false);
  assert.equal(html.includes("\u2013"), false);
  const hash = sha256(PIXEL_INLINE);
  const csp = jobs.headers.get("content-security-policy");
  assert.match(csp, new RegExp(`'sha256-${hash.replace(/\+/g, "\\+")}'`));
  assert.match(csp, /script-src 'self' https:\/\/static\.cloudflareinsights\.com/);
  assert.match(csp, /https:\/\/bzrcdn\.openai\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/rpc\.mainnet\.fastnear\.com/);
  assert.match(csp, /https:\/\/bzr\.openai\.com/);
  assert.match(csp, /img-src 'self' data: https:\/\/bzr\.openai\.com/);
  assert.doesNotMatch(csp, /connect-src 'self' https:;/);
  assert.equal(html.split(PIXEL_SDK).length, 2);
});

test("only allowlisted public HTML gets the snippet", async () => {
  const page = await handleRequest(new Request("https://clanksmith.com/page"), env);
  const html = await page.text();
  assert.equal(html.includes(PIXEL_SDK), false);
  assert.doesNotMatch(page.headers.get("content-security-policy"), /bzrcdn/);
  assert.equal(html.includes("<title>Hi</title>"), true);
  const home = await handleRequest(new Request("https://clanksmith.com/"), env);
  assert.equal(await home.text(), "ok");
  assert.match(home.headers.get("content-security-policy"), /https:\/\/bzrcdn\.openai\.com/);
});

test("injectPixel does not add a second copy", () => {
  const once = injectPixel("<head><title>A</title></head>");
  assert.equal(injectPixel(once), once);
});

test("only successful campaign pages enable the configured PostHog destination", async () => {
  const configured = { ...env, POSTHOG_REGION: "eu", POSTHOG_PROJECT_TOKEN: "phc_PublicTest" };
  const jobs = await handleRequest(new Request("https://clanksmith.com/jobs"), configured);
  assert.match(await jobs.text(), /data-ph-host="https:\/\/eu\.i\.posthog\.com"/);
  assert.match(jobs.headers.get("content-security-policy"), /connect-src [^;]*eu\.i\.posthog\.com/);
  for (const [path, settings] of [["/page", configured], ["/jobs", env]]) {
    const page = await handleRequest(new Request("https://clanksmith.com" + path), settings);
    assert.doesNotMatch(await page.text(), /data-ph-token/);
  }
});

test("Guild sign-in and admin pages exclude advertising code and its CSP origins", async () => {
  for (const path of ["/guild/admin", "/guild/enter?token=fixture"]) {
    const response = await handleRequest(new Request("https://clanksmith.com" + path), { ...env, X_REVIEW_TOKEN: "fixture" });
    assert.doesNotMatch(await response.text(), /bzrcdn|oaiq[.]js/);
    assert.doesNotMatch(response.headers.get("content-security-policy"), /bzrcdn|bzr[.]openai|posthog/);
  }
});

test("browser privacy signals suppress the paid Guild pixel before initialization", async () => {
  for (const headers of [{ dnt: "1" }, { "sec-gpc": "1" }]) {
    const response = await handleRequest(new Request("https://clanksmith.com/guild?utm_campaign=guild_d", { headers }),
      { GUILD_ONBOARDING_PAID: "true", GUILD_ONBOARDING_PREVIEW: "true" });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /id="preview-login"/);
    assert.doesNotMatch(html, /bzrcdn|oaiq\.js/);
  }
});

test("homepage includes configured analytics for public visits only", async () => {
  const configured = { POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "phc_Test",
    ASSETS: {fetch: () => env.ASSETS.fetch(new Request("https://clanksmith.com/page"))} };
  for (const headers of [{}, {dnt:"1"}, {"sec-gpc":"1"}, {cookie:"guild_session=fixture"}]) {
    const res = await handleRequest(new Request("https://clanksmith.com/?utm_source=x",{headers}),configured);
    assert.equal((await res.text()).includes("data-ph-token"),!Object.keys(headers).length);
  }
});
