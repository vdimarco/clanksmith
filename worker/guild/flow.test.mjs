import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook } from "./book.mjs";
import { handleRequest } from "../site.mjs";

const origin = "https://clanksmith.com";
const memberEmail = "flow-member@example.test";
const admin = { authorization: "Bearer fixture-owner" };
const workerId = "synthetic-layout-worker";
const firstDraft = "Test plan for a local scroll-restoration fixture in src/list.tsx. Start at row 12, open the details panel, go back, and compare the restored anchor to row 12. Record the actual row and expected row.";
const revisedDraft = firstDraft + " Repeat the test after updating one row height and after shortening the list.";

test("member and agent finish practice, explicitly start work, resubmit, and track payout", async () => {
  const book = new GuildBook();
  const kv = new Map();
  const mail = [];
  const env = {
    X_REVIEW_TOKEN: "fixture-owner",
    GUILD_BOOK: book,
    GUILD_ONBOARDING_PREVIEW: "true",
    GUILD_ONBOARDING_ORGANIC: "true",
    GUILD_MAIL_FROM: "guild@example.test",
    RESEND_API_KEY: "fixture-mail",
    HERMES_API_KEY: "fixture-grader",
    GUILD: {
      get: async key => kv.get(key) ?? null,
      put: async (key, value) => kv.set(key, value),
      list: async ({ prefix = "" } = {}) => ({
        keys: [...kv.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })), list_complete: true,
      }),
    },
    GUILD_FETCH: async (url, options) => {
      const request = new URL(url);
      if (request.origin === "https://api.resend.com") {
        mail.push(JSON.parse(options.body));
        return Response.json({ id: "fixture-mail-sent" });
      }
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        score: 76, rationale: "Test plan has concrete evidence and requires owner review.", flags: [],
      }) } }] });
    },
  };
  let cookie = "";
  let agentToken = "";
  async function request(path, { method = "GET", headers = {}, body, form = false } = {}) {
    return handleRequest(new Request(new URL(path, origin), {
      method,
      headers: {
        origin,
        ...(cookie ? { cookie } : {}),
        ...(body ? { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", accept: "application/json" } : {}),
        ...headers,
      },
      body: body ? (form ? new URLSearchParams(body) : JSON.stringify(body)) : undefined,
    }), env);
  }
  async function rpc(name, args = {}) {
    const response = await request("/guild/mcp", {
      method: "POST",
      headers: { authorization: "Bearer " + agentToken, accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    assert.equal(response.status, 200);
    const reply = (await response.json()).result;
    return reply.structuredContent || JSON.parse(reply.content[0].text);
  }
  const next = () => rpc("next_guild_work", { worker_id: workerId });
  const finish = (work, result) => rpc("finish_guild_work", {
    claim_id: work.claimId, worker_id: workerId, ...(work.attemptId ? { attempt_id: work.attemptId } : {}), result,
  });
  const asOwner = (path, body) => request("/guild/admin/" + path, { method: "POST", headers: admin, body });
  const settings = (limit) => request("/guild/onboarding/settings", { method: "POST", body: { limit, research: false } });

  const landing = await request("/guild");
  assert.match(landing.headers.get("location"), /\/guild\/onboarding\/start$/);
  const signup = await request("/guild/onboarding/start/join", { method: "POST", body: { email: memberEmail } });
  assert.equal((await signup.json()).sent, true);
  const link = mail.find(msg => msg.subject.includes("sign-in link")).text.match(/^https:\/\/[^\n]+/m)[0];
  assert.match(await (await request(link)).text(), /Confirm sign-in/);
  assert.equal(book.state.members[0].status, "pending");
  const signedIn = await request(link, { method: "POST" });
  assert.equal(signedIn.status, 303);
  cookie = signedIn.headers.get("set-cookie").split(";")[0];
  assert.equal((await request(link, { method: "POST" })).status, 400);
  assert.match(await (await request("/guild/onboarding/start")).text(), /Choose your agent/);
  const tokenResponse = await request("/guild/onboarding/token", { method: "POST", body: {} });
  agentToken = (await tokenResponse.json()).token;
  assert.match(agentToken, /^gld_/);

  assert.equal((await rpc("check_guild_connection")).connected, true);
  assert.equal((await next()).state, "paused");
  assert.equal(book.state.claims.length, 0);
  assert.equal((await request("/guild/onboarding/practice", { method: "POST", body: { agent: "mcp" } })).status, 200);
  const practice = await next();
  assert.equal(practice.job.id, "guild-onboarding-practice");
  assert.equal((await settings(1)).status, 400);
  const practiceResult = "Confirm the worker pairing ID and check connection. Wait until the Guild reports a successful check-in.";
  assert.equal((await finish(practice, practiceResult)).ok, true);
  assert.equal((await next()).state, "paused");
  assert.match(await (await request("/guild#claims")).text(), /Practice draft complete/);
  assert.equal(book.state.ledger.length, 0);

  // Above the seeded 3000 USDC board job, so this agreed fee is the assignment the rest of the flow uses.
  const commission = await asOwner("commission", {
    brief: "ui-70080", agreement: "https://example.test/agreement-layout", amount: "4000", currency: "USD",
    deadline: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
  });
  assert.equal(commission.status, 200);
  const commissionId = (await commission.json()).id;
  assert.equal((await next()).state, "paused");
  assert.equal((await settings(1)).status, 200);
  const assigned = await next();
  assert.equal(assigned.job.id, commissionId);
  const invalid = await finish(assigned, "TODO");
  assert.equal(invalid.ok, false);
  assert.equal((await finish(assigned, firstDraft)).ok, true);

  const rework = await asOwner("rework", { claim_id: assigned.claimId, note: "Include changes in row height and list length." });
  assert.equal(rework.status, 200);
  assert.equal((await settings(0)).status, 200);
  const reassigned = await next();
  assert.equal(reassigned.claimId, assigned.claimId);
  assert.ok(reassigned.attemptId);
  assert.notEqual(reassigned.attemptId, assigned.attemptId);
  assert.equal((await finish(assigned, firstDraft)).ok, false);
  assert.equal((await finish(reassigned, revisedDraft)).ok, true);
  assert.equal((await next()).state, "paused");

  const approved = await asOwner("review", { claim_id: assigned.claimId, decision: "accept" });
  assert.equal(approved.status, 200);
  const owed = (await approved.json()).ledger;
  assert.equal(owed.memberAmount, "3200");
  assert.equal(owed.currency, "USD");
  assert.match(await (await request("/guild/dashboard")).text(), /3200 USD/);
  const paid = await asOwner("paid", { ledger_id: owed.id, reference: "fixture-payment-reference" });
  assert.equal(paid.status, 200);
  const receipt = (await rpc("my_status")).payouts.find(row => row.claimId === assigned.claimId);
  assert.equal(receipt.status, "paid");
  assert.equal(receipt.reference, "fixture-payment-reference");
  assert.equal(book.state.ledger.length, 1);
});
