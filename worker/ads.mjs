import { privacySignal } from "./guild/attribution.mjs";
import { PAID_ONBOARDING_PATH, paidOnboardingEnabled } from "./guild/onboarding.mjs";

// ChatGPT Ads measurement pixel. The inline boot snippet is the Ads Manager install.
// Its sha256 is in the CSP in site.mjs. debug stays true until events are checked in Ads Manager.
// Consented Guild milestones use this same pixel ID server-side in guild/conversions.mjs.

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
const DEFAULT_MEASUREMENT_MODULE = "/oaiq.js";
const PAID_ONBOARDING_MODULE = "/oaiq.js?v=4";

function measurementTag(src) {
  return `<script type="module" src="${src}">`;
}

export function pixelTag(src = DEFAULT_MEASUREMENT_MODULE) {
  return `<script>${PIXEL_INLINE}</script>\n${measurementTag(src)}</script>\n`;
}

export function injectPixel(html, src) {
  if (!html || html.includes(PIXEL_SDK)) return html;
  if (!/<head(\s[^>]*)?>/i.test(html)) return html;
  if (html.length > MAX_HTML) return html;
  return html.replace(/<head(\s[^>]*)?>/i, (open) => open + pixelTag(src));
}

export function postHogConfig(env) {
  const region = env.POSTHOG_REGION;
  const token = env.POSTHOG_PROJECT_TOKEN;
  if (!["us", "eu"].includes(region) || !/^phc_[A-Za-z0-9]+$/.test(token || "")) return null;
  return { token, host: "https://" + region + ".i.posthog.com" };
}

function campaignPageConfig(path, env) {
  if (path !== "" && path !== PAID_ONBOARDING_PATH && !/^\/(?:agent-tasks|guild|jobs(?:\/(?:x[0-9]+(?:-[0-9]+)?|gh-expensify-[0-9]+))?)\/?$/.test(path)) return null;
  return postHogConfig(env);
}

export async function withMeasurement(response, path = "", env = {}, request) {
  const pagePath = path.replace(/\/+$/, "");
  const publicPage = pagePath === "" || /^\/(?:agent-tasks|guild|jobs(?:\/(?:x[0-9]+(?:-[0-9]+)?|gh-expensify-[0-9]+))?)$/.test(pagePath)
    || (pagePath === PAID_ONBOARDING_PATH && paidOnboardingEnabled(env));
  const privateRequest = request && (!["GET", "HEAD"].includes(request.method) ||
    request.headers.has("authorization") || /(?:^|;\s*)guild_(?:admin|session)=/.test(request.headers.get("cookie") || ""));
  if (!publicPage || privateRequest || (request && privacySignal(request)) || response?.status !== 200) {
    const policy = response?.headers.get("content-security-policy");
    if (policy) {
      const headers = new Headers(response.headers);
      headers.set("content-security-policy", policy.replace(/ https:\/\/(?:bzrcdn|bzr)\.openai\.com/g, "")
        .replace(/ 'sha256-b\/4t8mzVJtbwR4lsOdF\+wNMx9N5ePlUatFWdF5hGwMk='/g, ""));
      return new Response(response.body, { headers, status: response.status, statusText: response.statusText });
    }
    return response;
  }
  if (!response || (response.status >= 300 && response.status < 400)) return response;
  const type = response.headers.get("content-type") || "";
  if (!type.includes("text/html") || !response.body) return response;
  const html = await response.text();
  const src = pagePath === PAID_ONBOARDING_PATH || (pagePath === "/guild" && html.includes('name="guild_visit_id"')) ? PAID_ONBOARDING_MODULE : DEFAULT_MEASUREMENT_MODULE;
  const tag = measurementTag(src);
  let next = injectPixel(html, src);
  const headers = new Headers(response.headers);
  const config = response.status === 200 && campaignPageConfig(pagePath, env);
  if (config && next.includes(tag)) {
    next = next.replace(tag, tag.slice(0, -1) + ' data-ph-token="' + config.token + '" data-ph-host="' + config.host + '">');
    const policy = headers.get("content-security-policy");
    if (policy) headers.set("content-security-policy", policy.replace(/(connect-src [^;]+)/, "$1 " + config.host));
  }
  if (next !== html) headers.delete("content-length");
  return new Response(next, { status: response.status, statusText: response.statusText, headers });
}
