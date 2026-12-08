// Verify a Privy access token with the app JWKS, then read the embedded wallet.
// PRIVY_APP_ID and PRIVY_APP_SECRET stay on the server. This file does not log them.

const AUTH = "https://auth.privy.io";

export function privyReady(env) {
  const appId = String(env?.PRIVY_APP_ID || "").trim();
  const secret = String(env?.PRIVY_APP_SECRET || "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(appId) || !secret || /\s/.test(secret)) return null;
  return { appId };
}

function basic(appId, appSecret) {
  return "Basic " + btoa(appId + ":" + appSecret);
}

function bytesFromB64Url(segment) {
  const pad = segment.length % 4 === 0 ? "" : "=".repeat(4 - (segment.length % 4));
  const bin = atob(segment.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function jsonFromSegment(segment) {
  return JSON.parse(new TextDecoder().decode(bytesFromB64Url(segment)));
}

async function importJwk(jwk) {
  const key = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
  return crypto.subtle.importKey("jwk", key, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

async function importPem(pem) {
  const body = String(pem).replace(/-----BEGIN [^-]+-----/g, "").replace(/-----END [^-]+-----/g, "").replace(/\s/g, "");
  const bytes = bytesFromB64Url(body.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""));
  return crypto.subtle.importKey("spki", bytes, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

async function verificationKeys(appId, appSecret, fetchImpl) {
  const headers = { authorization: basic(appId, appSecret), "privy-app-id": appId, accept: "application/json" };
  const jwksUrl = AUTH + "/api/v1/apps/" + encodeURIComponent(appId) + "/jwks.json";
  let response = await fetchImpl(jwksUrl, { headers, signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    response = await fetchImpl(AUTH + "/api/v1/apps/" + encodeURIComponent(appId), { headers, signal: AbortSignal.timeout(8000) });
  }
  if (!response.ok) return [];
  const body = await response.json();
  const keys = [];
  for (const jwk of body.keys || body.jwks?.keys || []) {
    if (jwk?.kty === "EC" && (jwk.alg === "ES256" || !jwk.alg)) {
      keys.push({ kid: jwk.kid || "", key: await importJwk(jwk) });
    }
  }
  if (typeof body.verification_key === "string" && body.verification_key.includes("BEGIN")) {
    keys.push({ kid: "", key: await importPem(body.verification_key) });
  }
  return keys;
}

function embeddedAddress(user) {
  const accounts = user?.linked_accounts || user?.linkedAccounts || [];
  const wallet = accounts.find((account) => {
    if (account?.type !== "wallet") return false;
    if (account.chain_type && account.chain_type !== "ethereum") return false;
    const client = account.wallet_client_type || account.walletClientType || "";
    const connector = account.connector_type || account.connectorType || "";
    return client === "privy" || connector === "embedded";
  });
  const address = String(wallet?.address || "");
  return /^0x[a-fA-F0-9]{40}$/.test(address) ? address : "";
}

function accountEmail(user) {
  const accounts = user?.linked_accounts || user?.linkedAccounts || [];
  const email = accounts.find((account) => account?.type === "email");
  const address = String(email?.address || user?.email?.address || "").trim().toLowerCase();
  return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(address) ? address : "";
}

export async function verifyPrivyAccessToken({ token, appId, appSecret, fetchImpl = globalThis.fetch, now = Date.now() }) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || !appId || !appSecret) return { ok: false, error: "That Privy login could not be verified." };
  let header;
  let claims;
  try {
    header = jsonFromSegment(parts[0]);
    claims = jsonFromSegment(parts[1]);
  } catch {
    return { ok: false, error: "That Privy login could not be verified." };
  }
  if (header.alg !== "ES256") return { ok: false, error: "That Privy login could not be verified." };
  if (claims.iss !== "privy.io") return { ok: false, error: "That Privy login could not be verified." };
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(appId)) return { ok: false, error: "That Privy login could not be verified." };
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 < now - 60_000) return { ok: false, error: "That Privy login could not be verified." };
  const userId = String(claims.sub || "");
  if (!userId.startsWith("did:privy:")) return { ok: false, error: "That Privy login could not be verified." };
  let keys = [];
  try { keys = await verificationKeys(appId, appSecret, fetchImpl); } catch { keys = []; }
  const chosen = keys.filter((row) => !header.kid || row.kid === header.kid || !row.kid);
  const data = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const signature = bytesFromB64Url(parts[2]);
  let signed = false;
  for (const row of chosen) {
    try {
      if (await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, row.key, signature, data)) {
        signed = true;
        break;
      }
    } catch { /* try the next key */ }
  }
  if (!signed) return { ok: false, error: "That Privy login could not be verified." };
  let user;
  try {
    const response = await fetchImpl(AUTH + "/api/v1/users/" + encodeURIComponent(userId), {
      headers: { authorization: basic(appId, appSecret), "privy-app-id": appId, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, error: "That Privy login could not be verified." };
    user = await response.json();
  } catch {
    return { ok: false, error: "That Privy login could not be verified." };
  }
  const email = accountEmail(user);
  const address = embeddedAddress(user);
  if (!email) return { ok: false, error: "That Privy account has no email." };
  if (!address) return { ok: false, error: "That Privy account has no embedded wallet yet." };
  return { ok: true, userId, email, address };
}
