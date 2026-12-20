// Browser sign-in for MCP connectors, so Grok Bot can join without a pasted token.
// This is the standard MCP flow: discovery, client registration, an approval page and PKCE.
// Registration stores nothing. A code can only go to the return addresses listed here.

import { mcpEndpoint } from "./setup.mjs";

export const CODE_TTL_MS = 5 * 60 * 1000;
export const CONNECT_COOKIE = "guild_connect";
export const CONNECT_COOKIE_TTL_S = 30 * 60;

// Return addresses that Grok Bot and Grok use for connector sign-in.
const CALLBACKS = new Map([
  ["grokbot://mcp/oauth/callback", "Grok Bot"],
  ["https://www.cursor.com/bot/mcp/oauth/callback", "Grok Bot"],
  ["https://www.cursor.com/agents/mcp/oauth/callback", "Grok Bot or Cursor"],
  ["https://cursor.com/grok-build/mcp/oauth/callback", "Grok Build"],
  ["https://grok.com/connectors-oauth-exchange-code/", "Grok"],
  ["https://x.com/i/connectors/oauth_callback", "Grok on X"],
  ["https://chat.x.com/connectors/oauth_callback", "Grok on X"],
  ["https://lite.x.com/i/connectors/oauth_callback", "Grok on X"],
]);

const PUBLIC = {
  "cache-control": "no-store",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, mcp-protocol-version",
};

const reply = (body, status = 200) => Response.json(body, { status, headers: PUBLIC });
const oauthError = (error, description, status = 400) => reply({ error, error_description: description }, status);

// Returns the name shown on the approval page, or "" when the address is not allowed.
export function callbackName(value) {
  if (typeof value !== "string" || value.length > 300) return "";
  if (CALLBACKS.has(value)) return CALLBACKS.get(value);
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return local && url.protocol === "http:" && !url.username && !url.password && !url.hash ? "an app on this computer" : "";
  } catch { return ""; }
}

export function signInChallenge(origin) {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/guild/mcp"`;
}

// The relay at /mcp needs no sign-in, so only the Guild endpoint is described.
export function connectorMetadata(request) {
  const { origin, pathname } = new URL(request.url);
  const documents = {
    "/.well-known/oauth-protected-resource/guild/mcp": {
      resource: mcpEndpoint(origin),
      resource_name: "Clanksmith Guild",
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
    },
    "/.well-known/oauth-authorization-server": {
      issuer: origin,
      authorization_endpoint: origin + "/guild/oauth/authorize",
      token_endpoint: origin + "/guild/oauth/token",
      registration_endpoint: origin + "/guild/oauth/register",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    },
  };
  if (!Object.hasOwn(documents, pathname)) return null;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: PUBLIC });
  if (!["GET", "HEAD"].includes(request.method)) return reply({ error: "method" }, 405);
  return reply(documents[pathname]);
}

export function registerClient(input, clientId, now) {
  const uris = input?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every(callbackName))
    return oauthError("invalid_redirect_uri", "The Guild does not recognize that return address. Use a Guild agent token instead.");
  return reply({
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    redirect_uris: uris,
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  }, 201);
}

const FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource"];

function forGuild(resource, origin) {
  return !resource || resource.replace(/\/$/, "") === mcpEndpoint(origin);
}

// The same check runs when the page opens and again when the member chooses Allow.
export function readApproval(input, origin) {
  const request = Object.fromEntries(FIELDS.map(name => [name, typeof input?.[name] === "string" ? input[name] : ""]));
  const name = callbackName(request.redirect_uri);
  const valid = name && request.response_type === "code" && /^gcl_[A-Za-z0-9_-]{20,64}$/.test(request.client_id) &&
    request.code_challenge_method === "S256" && /^[A-Za-z0-9_-]{43}$/.test(request.code_challenge) &&
    request.state.length <= 2000 && forGuild(request.resource, origin);
  return valid ? { ...request, name } : null;
}

export function approvalQuery(approval) {
  return new URLSearchParams(FIELDS.filter(name => approval[name]).map(name => [name, approval[name]])).toString();
}

export function returnLink(approval, result) {
  const url = new URL(approval.redirect_uri);
  for (const [name, value] of Object.entries(result)) url.searchParams.set(name, value);
  if (approval.state) url.searchParams.set("state", approval.state);
  return url.href;
}

// PKCE: the app that started the sign-in proves it kept the original secret.
export async function challengeOf(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function exchangeCode(input, origin, { hash, newToken, call, now }) {
  if (input?.grant_type !== "authorization_code") return oauthError("unsupported_grant_type", "Use an authorization code.");
  const { code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect, resource } = input;
  if (typeof resource === "string" && !forGuild(resource, origin)) return oauthError("invalid_target", "Use the Guild MCP address.");
  if (![code, clientId, redirect].every(value => typeof value === "string" && value) ||
      typeof verifier !== "string" || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
    return oauthError("invalid_request", "The sign-in request is incomplete.");
  const token = newToken();
  const result = await call("redeemConnectorCode", {
    codeHash: await hash(code), clientId, redirect, challenge: await challengeOf(verifier), tokenHash: await hash(token), now,
  });
  if (!result.ok) return oauthError("invalid_grant", "That sign-in expired or was already used. Start again in your agent.");
  return reply({ access_token: token, token_type: "Bearer" });
}

export function publicOptions() {
  return new Response(null, { status: 204, headers: PUBLIC });
}
