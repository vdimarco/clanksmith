export const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export function nowIso(now = Date.now()) {
  return new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export async function fetchText(url, { request = fetch, headers = {}, timeoutMs = 20000, signal, method = "GET", body } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const response = await request(url, {
    method,
    redirect: "error",
    signal: deadline,
    headers: { "User-Agent": BROWSER_UA, Accept: "*/*", ...headers },
    body,
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, headers: response.headers, text, url: response.url };
}

export async function fetchJson(url, opts = {}) {
  const result = await fetchText(url, { ...opts, headers: { Accept: "application/json", ...(opts.headers || {}) } });
  let data = null;
  try { data = result.text ? JSON.parse(result.text) : null; } catch { data = null; }
  return { ...result, data };
}

export function ghHeaders(token) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = "Bearer " + token;
  return headers;
}
