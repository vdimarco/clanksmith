// ChatGPT Ads measurement pixel. The inline boot snippet is the Ads Manager install.
// Its sha256 is in the CSP in site.mjs. debug stays true until events are checked in Ads Manager.
// Server-side Conversions API is not wired. There is no API key yet.

export const PIXEL_ID = "5qspFS1psFkULHwaXneXrA";
export const PIXEL_SDK = "https://bzrcdn.openai.com/sdk/oaiq.min.js";

export const PIXEL_SCRIPT = `!function(w,d,s,u){
  if(w.oaiq)return;
  var q=function(){q.q.push(arguments)};
  q.q=[];w.oaiq=q;
  var j=d.createElement(s);j.async=1;j.src=u;
  var f=d.getElementsByTagName(s)[0];
  f.parentNode.insertBefore(j,f);
}(window,document,"script",
  "https://bzrcdn.openai.com/sdk/oaiq.min.js");
oaiq("init",{pixelId:"5qspFS1psFkULHwaXneXrA",debug:true});`;

// Newlines are part of the inline script the browser hashes.
export const PIXEL_INLINE = `\n${PIXEL_SCRIPT}\n`;

const MAX_HTML = 1_500_000;

export function pixelTag() {
  return `<script>${PIXEL_INLINE}</script>\n<script type="module" src="/oaiq.js"></script>\n`;
}

export function injectPixel(html) {
  if (!html || html.includes(PIXEL_SDK)) return html;
  if (!/<head(\s[^>]*)?>/i.test(html)) return html;
  if (html.length > MAX_HTML) return html;
  return html.replace(/<head(\s[^>]*)?>/i, (open) => open + pixelTag());
}

export async function withMeasurement(response) {
  if (!response || (response.status >= 300 && response.status < 400)) return response;
  const type = response.headers.get("content-type") || "";
  if (!type.includes("text/html") || !response.body) return response;
  const html = await response.text();
  const next = injectPixel(html);
  const headers = new Headers(response.headers);
  if (next !== html) headers.delete("content-length");
  return new Response(next, { status: response.status, statusText: response.statusText, headers });
}
