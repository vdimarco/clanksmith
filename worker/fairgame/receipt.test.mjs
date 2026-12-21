import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "../../scripts/guild-transport.mjs";
import { handleGuild } from "../guild.mjs";
import { GuildBook } from "../guild/book.mjs";
import { adminWorkersPage, renderFairGameStatus, renderMemberDashboard } from "../guild/pages.mjs";
import { digest, refreshFairGame } from "./feed.mjs";

const admin = (env, page, token = "fixture-owner") => handleGuild(new Request("https://clanksmith.com/guild/admin/" + page,
  { headers: { accept: "text/html", authorization: "Bearer " + token } }), env);

test("Railway receipt matches the saved private draft on the owner dashboard, including a new rework attempt", async t => {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected network call"); });
  const book = new GuildBook();
  const memberId = randomUUID(), workerId = randomUUID();
  const token = "gwr_" + "a".repeat(64);
  book.state.members.push({ id: memberId, status: "active", handle: "Example", workerKey: await digest(token), workLimit: 1 });
  const env = { GUILD_BOOK: book, X_REVIEW_TOKEN: "fixture-owner",
    FAIRGAME_ROUTE: await digest("fairgame:v1:" + memberId + ":" + workerId) };
  const job = { id: "example-tabs", title: "Tab focus", testMode: "local", draftCompatible: true,
    workBrief: "Propose a private plan for the settings keyboard flow.", validUntil: Date.now() + 3600000 };
  const next = book.nextWork.bind(book);
  book.nextWork = args => next({ ...args, jobs: [job] });
  const logs = [];
  const api = createClient({ token, log: line => logs.push(line),
    request: (url, options) => handleGuild(new Request(url, options), env) });
  const result = "  Repro: open Préférences, then press <Tab>. Expected: only one focus ring. Actual: two focus rings appear.  ";
  const submit = async text => {
    const assignment = await api("next", { worker_id: workerId });
    assert.equal(assignment.state, "assigned");
    const body = { claim_id: assignment.claimId, attempt_id: assignment.attemptId, worker_id: workerId,
      author: "openai-responses", result: text };
    const response = await api("finish", body);
    assert.equal(response.receipt.status, "submitted");
    const ref = /^Private draft submitted\. Receipt ([a-f0-9]{12})$/.exec(logs.at(-1))?.[1];
    assert.ok(ref);
    assert.equal((await api("finish", body)).replayed, true);
    assert.equal(logs.filter(line => line.includes(ref)).length, 1);
    const owner = await admin(env, "workers");
    assert.equal(owner.status, 200);
    const html = await owner.text();
    assert.deepEqual([...html.matchAll(/Railway draft receipt <code>([a-f0-9]+)<\/code>/g)].map(m => m[1]), [ref]);
    assert.match(html, /Préférences, then press &lt;Tab&gt;/);
    for (const value of [assignment.claimId, assignment.attemptId, token, workerId, "Préférences", "focus ring"])
      assert.ok(!logs.join(" ").includes(value));
    return { assignment, ref };
  };
  const first = await submit(result);
  assert.equal((await admin(env, "workers", token)).status, 401);
  const returned = await book.returnToRework({ claimId: first.assignment.claimId, submissionRevision: 1,
    note: "Include reverse navigation.", now: Date.now() });
  assert.ok(returned.ok);
  const second = await submit(result.trim() + " Shift+Tab should reverse the order.");
  assert.equal(first.assignment.claimId, second.assignment.claimId);
  assert.notEqual(first.assignment.attemptId, second.assignment.attemptId);
  assert.notEqual(first.ref, second.ref);
  const dash = { member: { handle: "Example" }, claims: (await book.workerOverview({ now: Date.now() })).claims };
  const member = renderMemberDashboard({ dash });
  assert.match(member, /Shift\+Tab/);
  assert.doesNotMatch(member, /Railway draft receipt/);
  assert.equal(network.mock.callCount(), 0);
});

test("the owner receipt requires a submitted Railway draft, independent of the displayed provider", () => {
  const base = { memberId: "m", handle: "Example", title: "Tabs", workAuthor: "openai-responses",
    railwayWorker: true, submittedAt: Date.now(), status: "submitted", workResult: "Private example" };
  const claims = [{ railwayWorker: false }, { submittedAt: undefined, status: "open" }, { practice: true },
    { researchKind: "proximity", status: "pending_verification" }, { workResult: "" }]
    .map(patch => ({ ...base, ...patch, id: randomUUID() }));
  assert.doesNotMatch(adminWorkersPage({ claims }), /Railway draft receipt/);
  claims.push({ ...base, workAuthor: "codex", status: "accepted", id: randomUUID() });
  assert.match(adminWorkersPage({ claims }), /Railway draft receipt <code>[a-f0-9]{12}<\/code>/);
});

test("backup diagnostics show only the safe owner message and distinguish pending from elapsed backoff", async () => {
  const kv = new Map();
  const env = { GUILD_BOOK: new GuildBook(), X_REVIEW_TOKEN: "fixture-owner", FAIRGAME_ROUTE: "a".repeat(64), FAIRGAME_SOURCE_HASH: "b".repeat(64),
    GUILD: { get: async key => kv.get(key), put: async (key, value) => kv.set(key, value) },
    AI: { run: async () => assert.fail("failed reads cannot be reviewed") } };
  const raw = "<private-error>internal response</private-error>";
  await assert.rejects(refreshFairGame(env, { request: async () => new Response(raw, { status: 429 }) }), /GitHub/);
  const html = await (await admin(env, "fairgame")).text();
  assert.match(html, /GitHub limited public reads/);
  assert.match(html, /Backup retries resume after/);
  assert.doesNotMatch(html, /private-error|internal response|fixture-owner/);
  assert.equal((await admin(env, "fairgame", "wrong")).status, 401);
  const at = Date.now() - 3600000;
  for (const [reason, message] of [["timeout", "timed out"], ["incomplete", "incomplete search"],
    ["review_unavailable", "scope review was unavailable"], [raw, "Public evidence was unavailable"]]) {
    const page = renderFairGameStatus({ enabled: true, stats: {}, at, expiresAt: at + 45 * 60000,
      backupFailure: { at, retryAt: at + 30 * 60000, reason } });
    assert.ok(page.includes(message));
    assert.match(page, /This scan expired/);
    assert.match(page, /The backup can retry/);
    assert.doesNotMatch(page, /private-error|internal response|Backup retries resume after/);
  }
});
