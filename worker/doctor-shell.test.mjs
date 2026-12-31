import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { handleRequest } from "./site.mjs";

const origin = "https://clanksmith.com";
const scope = "/guild/app/";
const read = path => readFileSync(new URL("../site" + path, import.meta.url));
const assets = [scope, scope + "app.js", scope + "app.css", scope + "manifest.webmanifest", scope + "icon-192.png",
  scope + "mascot.png", "/icon-512.png", "/apple-touch-icon.png", "/fonts/ibm-plex-sans.woff2"];

function site(path, body = "shell") {
  return handleRequest(new Request(origin + path), {
    ASSETS: { fetch: () => new Response(body, {
      headers: { "content-type": path.startsWith("/fonts/") ? "font/woff2" : path.endsWith(".png") ? "image/png" : "text/plain" },
    }) },
  });
}

test("Doctor has a standalone, scoped install manifest and correctly sized icons", () => {
  const manifest = JSON.parse(read(scope + "manifest.webmanifest"));
  for (const key of ["name", "short_name"]) assert.equal(manifest[key], "Guild Doctor");
  for (const key of ["id", "scope", "start_url"]) assert.equal(manifest[key], scope);
  for (const key of ["theme_color", "background_color"]) assert.equal(manifest[key], "#f7f7f4");
  assert.equal(manifest.display, "standalone");
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
  for (const icon of manifest.icons) {
    const png = read(icon.src);
    assert.equal(icon.type, "image/png");
    assert.equal(png.readUInt32BE(16) + "x" + png.readUInt32BE(20), icon.sizes);
  }
});

test("only the public Doctor shell enables installation and revalidates on each load", async () => {
  const redirect = await site("/guild/app?view=jobs");
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get("location"), origin + scope + "?view=jobs");
  assert.equal((await site(scope + "?view=jobs")).headers.get("cache-control"), "no-store");
  const page = await site(scope);
  const policy = page.headers.get("content-security-policy");
  assert.match(policy, /manifest-src 'self'; worker-src 'self'/);
  assert.match(policy, /connect-src 'self';/);
  assert.doesNotMatch((await site("/")).headers.get("content-security-policy"), /manifest-src|worker-src/);
  assert.match(page.headers.get("cache-control"), /no-cache/);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  const manifest = await site(scope + "manifest.webmanifest");
  assert.match(manifest.headers.get("content-type"), /^application\/manifest\+json/);
  const worker = await site(scope + "sw.js");
  assert.match(worker.headers.get("content-type"), /^text\/javascript/);
  assert.equal(worker.headers.get("service-worker-allowed"), scope);
  assert.equal(worker.headers.get("cache-control"), "no-store");
  for (const [path, method] of [["status", "GET"], ["pace", "POST"], ["control", "POST"]]) {
    const response = await handleRequest(new Request(origin + scope + path, { method }), {
      ASSETS: { fetch: () => assert.fail("private request reached the static assets") },
    });
    assert.equal(response.status, 401);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
});

function serviceWorker(fetch) {
  const handlers = {}, records = new Map(), deleted = [];
  const self = {
    location: { origin }, addEventListener(name, handler) { handlers[name] = handler; },
    skipWaiting() {}, clients: { claim() {} },
  };
  const caches = {
    keys: async () => ["guild-doctor-shell-v0", "unrelated"],
    delete: async key => deleted.push(key),
    open: async () => ({
      put: async (path, response) => records.set(path, await response.text()),
      match: async path => records.has(path) ? new Response(records.get(path)) : undefined,
    }),
  };
  runInNewContext(read(scope + "sw.js").toString(), { self, caches, fetch, URL, Response });
  function dispatch(name, request) {
    let result;
    handlers[name]({ request, waitUntil(p) { result = p; }, respondWith(p) { result = p; } });
    return result;
  }
  const get = (path, init) => dispatch("fetch", new Request(new URL(path, origin), init));
  return { dispatch, get, records, deleted };
}

test("anonymous public assets refresh online, survive offline and leave other caches intact", async () => {
  let body = "first";
  const sw = serviceWorker((path, init) => {
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers, undefined);
    if (!body) throw new Error("offline");
    return site(path, body);
  });
  await sw.dispatch("install");
  await sw.dispatch("activate");
  assert.deepEqual(sw.deleted, ["guild-doctor-shell-v0"]);
  assert.deepEqual([...sw.records.keys()].sort(), [...assets].sort());
  body = "fresh";
  assert.equal(await (await sw.get(scope)).text(), "fresh");
  body = "";
  assert.equal(await (await sw.get(scope)).text(), "fresh");
  assert.equal(await (await sw.get(scope + "app.css")).text(), "first");
});

test("no API, query, credential, admin or non-GET request reaches the service worker cache", () => {
  const sw = serviceWorker(() => assert.fail("unexpected fetch"));
  for (const path of [scope + "status", scope + "pace", scope + "control", "/guild/work/doctor-idle", scope + "sw.js", scope + "app.js?v=2",
    scope + "?token=anything", "/guild/admin", "/guild/doctor", "https://example.org" + scope]) {
    assert.equal(sw.get(path), undefined, path);
  }
  for (const init of [{ method: "POST" }, { method: "HEAD" }, { headers: { authorization: "Bearer x" } },
    { headers: { range: "bytes=0-9" } }]) assert.equal(sw.get(scope, init), undefined);
  assert.equal(sw.records.size, 0);
});

test("a private, redirected, failed or incorrect response never enters offline storage", async () => {
  for (const extra of [{ "cache-control": "private" }, { "cache-control": "public, no-store" }, { vary: "Cookie" },
    { "set-cookie": "session=x" }, { "content-type": "application/json" }, { status: 401 }, { redirected: true }]) {
    const { status, redirected, ...headers } = extra;
    const response = new Response("private", { status, headers: { "cache-control": "public", "content-type": "text/html", ...headers } });
    if (redirected) Object.defineProperty(response, "redirected", { value: true });
    const sw = serviceWorker(async () => response);
    await sw.get(scope);
    assert.equal(sw.records.size, 0);
  }
});
