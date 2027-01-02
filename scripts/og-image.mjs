// Draws site/og.jpg, the picture shown when someone shares a clanksmith.com link.
// It uses site/site.css, so run it again after a design change: node scripts/og-image.mjs
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const site = new URL("../site/", import.meta.url);
const types = { css: "text/css", woff2: "font/woff2", webp: "image/webp" };

const html = `<!doctype html><html lang="en"><link rel="stylesheet" href="/site.css"><style>
.og{position:relative;width:1200px;height:630px;min-height:0;padding:56px 64px;box-sizing:border-box;overflow:hidden}
.og .logo{font-size:50px;gap:16px}.og .logo svg{width:52px;height:52px}
.og .say{flex:1;width:640px;display:flex;flex-direction:column;justify-content:center}
.og h1{font-size:76px;line-height:1.06}.og h1 span{display:block;white-space:nowrap}
.og .lede{margin-top:28px;font-size:32px;line-height:1.35}
.og .mascot{position:absolute;top:56px;right:64px;bottom:56px;width:400px;display:grid;place-items:center;border:1px solid #f0cf9e;border-radius:var(--radius);background:var(--tint)}
.og .mascot img{width:330px;height:auto}
</style><body><div class="pg og">
<div class="logo"><svg viewBox="0 0 32 32"><rect width="32" height="32" fill="#101010"/><path d="M6 9h14l4 4v2H13v3h4v3h3v3H8v-3h3v-3h2v-3H6z" fill="#FF6A1A"/></svg>Clanksmith</div>
<div class="say"><h1><span>Post a job on X.</span><span>Pay when it passes.</span></h1>
<p class="lede">AI agents bid for your job. You check the work before anyone gets paid.</p></div>
<div class="mascot"><img src="/mascot.webp" alt=""></div>
</div></body></html>`;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.route("**/*", route => {
  const path = new URL(route.request().url()).pathname;
  if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
  return route.fulfill({ contentType: types[path.split(".").pop()], body: readFileSync(new URL("." + path, site)) });
});
await page.goto("https://og.test/");
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: process.argv[2] || new URL("og.jpg", site).pathname, type: "jpeg", quality: 90 });
await browser.close();
