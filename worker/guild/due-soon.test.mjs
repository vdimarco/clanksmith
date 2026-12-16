import assert from "node:assert/strict";
import test from "node:test";
import { GuildBook, emptyBook } from "./book.mjs";
import { DUE_SOON_MS, attachDueSoon, dueSoonClaims } from "./due-soon.mjs";
import { renderDashboard, renderMemberDashboard } from "./pages.mjs";
import { performGuildTool } from "./tools.mjs";

const MINUTE = 60 * 1000;

function row(id, expiresAt, extra = {}) {
  return { id, memberId: "m", status: "open", title: id, jobId: "job-" + id, expiresAt, ...extra };
}

async function member(book, fields = {}) {
  const joined = await book.upsertJoin({
    email: fields.email || "ada@example.com",
    handle: fields.handle || "ada",
    skills: "code",
    agent: "other",
    payout: "ada.near",
    now: 1,
  });
  await book.saveLink({ memberId: joined.member.id, tokenHash: "h-" + joined.member.id, expiresAt: 10_000, now: 1 });
  const entered = await book.consumeLink({
    tokenHash: "h-" + joined.member.id,
    sessionHash: "s-" + joined.member.id,
    sessionExpires: 50_000,
    agentTokenHash: "a-" + joined.member.id,
    agentToken: "gld_secret",
    now: 2,
  });
  return book.member(entered.member.id);
}

function dueSoonHtml(html) {
  const match = html.match(/<section class="card" id="due-soon">[\s\S]*?<\/section>/);
  return match ? match[0] : "";
}

test("due soon keeps only this member's open claims inside six hours, soonest first", () => {
  const now = 1_000_000_000_000;
  const listed = dueSoonClaims([
    row("late", now + DUE_SOON_MS + 1),
    row("exact", now + DUE_SOON_MS, { automatic: false }),
    row("minute", now + MINUTE),
    row("under", now + 59_000, { automatic: true }),
    row("hour", now + 90 * MINUTE, { automatic: true, workResult: "Findings in lib/sat.mjs." }),
    row("closed", now + MINUTE, { status: "submitted" }),
    row("gone", now - 1),
    { ...row("stranger", now + MINUTE), memberId: "other" },
    row("rework", now + 30 * MINUTE, { note: "Add a path." }),
  ], "m", now);
  assert.deepEqual(listed.map((item) => item.claimId), ["under", "minute", "rework", "hour", "exact"]);
  assert.equal(listed[0].timeLeft, "under a minute");
  assert.equal(listed[1].timeLeft, "1 minute");
  assert.equal(listed[3].timeLeft, "1 hour 30 minutes");
  assert.equal(listed[4].timeLeft, "6 hours");
  assert.match(listed[0].nextStep, /finish_guild_work before this claim expires/);
  assert.match(listed[2].nextStep, /Revise this claim/);
  assert.match(listed[3].nextStep, /already saved/);
  assert.match(listed[4].nextStep, /submit_work/);
  for (const item of listed) {
    assert.match(item.nextStep, /Submit only to the Guild/);
    assert.doesNotMatch(item.nextStep, /email|github|public issue|pull request/i);
  }
  const many = [];
  for (let i = 0; i < 9; i += 1) many.push(row("c" + i, now + (i + 1) * MINUTE));
  const capped = dueSoonClaims(many, "m", now);
  assert.equal(capped.length, 8);
  assert.equal(capped[0].claimId, "c0");
  assert.equal(capped.some((item) => item.claimId === "c8"), false);
  const quiet = attachDueSoon({ ok: true, connected: true }, []);
  assert.deepEqual(quiet, { ok: true, connected: true, dueSoon: [] });
  assert.equal(quiet.directive, undefined);
  const loud = attachDueSoon({ ok: true, directive: "Call next_guild_work again." }, [listed[0]]);
  assert.match(loud.directive, /^Due soon: 1 open claim is due soon\. The soonest has under a minute left\./);
  assert.match(loud.directive, /Call next_guild_work again\.$/);
  assert.doesNotMatch(loud.directive, /under draft|job-under/);
  const twice = attachDueSoon(loud, [listed[0]]);
  assert.equal(twice.directive, loud.directive);
});

test("tool results and the signed-in desk list due claims without moving expiry or the ledger", async () => {
  const book = new GuildBook();
  const person = await member(book);
  const quiet = await member(book, { email: "bea@example.com", handle: "bea" });
  const now = Date.parse("2026-12-16T04:53:00.000Z");
  const soonAt = now + 20 * MINUTE;
  const laterAt = now + DUE_SOON_MS + 1;
  book.state.claims.push(
    { id: "rework", memberId: person.id, jobId: "job-rework", status: "open", title: "Rework draft", automatic: true, note: "Add a path.", claimedAt: now, expiresAt: now + 90 * 1000 },
    { id: "saved", memberId: person.id, jobId: "job-saved", status: "open", title: "Saved draft", automatic: true, workResult: "Findings in lib/sat.mjs.", claimedAt: now, expiresAt: now + 5 * MINUTE },
    { id: "soon", memberId: person.id, jobId: "job-soon", status: "open", title: "Soon draft", automatic: true, claimedAt: now, expiresAt: soonAt },
    { id: "edge", memberId: person.id, jobId: "job-edge", status: "open", title: "Edge draft", automatic: false, claimedAt: now, expiresAt: now + DUE_SOON_MS },
    { id: "later", memberId: person.id, jobId: "job-later", status: "open", title: "Later draft", automatic: false, claimedAt: now, expiresAt: laterAt },
    { id: "done", memberId: person.id, jobId: "job-done", status: "submitted", title: "Submitted draft", automatic: true, claimedAt: now, expiresAt: now + MINUTE },
    { id: "other", memberId: quiet.id, jobId: "job-other", status: "open", title: "Other draft", automatic: true, claimedAt: now, expiresAt: now + MINUTE },
  );
  const before = book.state.claims.map((claim) => ({ id: claim.id, status: claim.status, expiresAt: claim.expiresAt }));
  const status = await performGuildTool({
    desk: book, member: { id: person.id }, jobs: [], name: "my_status", now,
  });
  assert.deepEqual(status.dueSoon.map((item) => item.claimId), ["rework", "saved", "soon", "edge"]);
  assert.equal(status.dueSoon[2].timeLeft, "20 minutes");
  assert.equal(status.dueSoon[2].expiresAt, soonAt);
  assert.match(status.directive, /^Due soon: 4 open claims are due soon\. The soonest has 1 minute left\. Revise this claim and submit the written result with finish_guild_work before it expires\. Submit only to the Guild\. /);
  assert.match(status.directive, /next_guild_work/);
  const unknown = await performGuildTool({
    desk: book, member: { id: person.id }, jobs: [], name: "not_a_tool", now,
  });
  assert.equal(unknown.ok, false);
  assert.deepEqual(unknown.dueSoon.map((item) => item.claimId), ["rework", "saved", "soon", "edge"]);
  const idle = await performGuildTool({
    desk: book, member: { id: quiet.id }, jobs: [], name: "my_status", now,
  });
  assert.deepEqual(idle.dueSoon.map((item) => item.claimId), ["other"]);
  assert.equal(idle.dueSoon[0].timeLeft, "1 minute");
  const dash = await book.dashboard({ memberId: person.id, jobs: [], now });
  assert.deepEqual(dash.dueSoon.map((item) => item.claimId), ["rework", "saved", "soon", "edge"]);
  const home = renderDashboard({ origin: "https://clanksmith.com", dash, notice: "" });
  const board = renderMemberDashboard({ dash, notice: "" });
  for (const html of [home, board]) {
    const section = dueSoonHtml(html);
    assert.match(section, /Due soon/);
    assert.match(section, /20 minutes left/);
    assert.match(section, /Soon draft/);
    assert.match(section, /finish_guild_work/);
    assert.match(section, /Submit only to the Guild/);
    assert.doesNotMatch(section, /Later draft|Submitted draft|Other draft/);
    assert.doesNotMatch(section, /email|github|public issue/i);
    assert.equal(html.includes("\u2014") || html.includes("\u2013"), false);
  }
  assert.equal(dueSoonHtml(renderMemberDashboard({ dash: { ...dash, dueSoon: [] }, notice: "" })), "");
  const quietDash = await book.dashboard({ memberId: quiet.id, jobs: [], now });
  assert.deepEqual(quietDash.dueSoon.map((item) => item.claimId), ["other"]);
  assert.deepEqual(book.state.claims.map((claim) => ({ id: claim.id, status: claim.status, expiresAt: claim.expiresAt })), before);
  assert.equal(book.state.ledger.length, 0);
  assert.equal(book.state.settings.memberBps, 8000);
  assert.equal(Object.hasOwn(emptyBook(), "dueSoon"), false);
  assert.deepEqual(Object.keys(book.state).sort(), Object.keys(emptyBook()).sort());
});
