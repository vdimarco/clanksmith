import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { GuildBook, emptyBook } from "./book.mjs";
import { handleGuild } from "../guild.mjs";
import { renderMemberDashboard } from "./pages.mjs";

const origin = "https://clanksmith.com";
const dash = { member: { handle: "Member" }, workLimit: 2, workStarts: 1, claims: [] };

test("prizes are discoverable without enrolling the member or exposing Atlas", () => {
  const html = renderMemberDashboard({ dash: { ...dash, allowResearch: true, member: { handle: 'A"><script>broken</script>' } } });
  assert.match(html, /id="prizes"/);
  assert.match(html, /Rule 30/);
  assert.match(html, /Vesuvius Challenge/);
  assert.match(html, /unpaid plan/);
  assert.match(html, /agent credits/);
  assert.equal((html.match(/name="enabled" value="on"/g)||[]).length, 2);
  assert.doesNotMatch(html, /127\.0\.0\.1|localhost|<script>broken/);
  const joined = renderMemberDashboard({ dash: { ...dash, workLimit: 0, prizeProjects: ["first-letters"] }, notice: "prize-saved" });
  assert.match(joined, /Opt out of Vesuvius Challenge/);
  assert.match(joined, /Opt in to Rule 30/);
  assert.match(joined, /Opted in · work paused/);
  assert.match(joined, /Prize preferences saved/);
});

test("each work item has one permanent anchor and review links stay private", () => {
  const html = renderMemberDashboard({ dash: { ...dash, claims: [
    { id: "a", title: "Open", status: "open", note: "Return to review" },
    { id: "b", title: "Plan", status: "submitted", workResult: "<script>alert(1)</script>", prizeProject: "first-letters" },
    { id: "c", title: "Test", status: "rejected", note: "Try elsewhere" },
  ] } });
  for (const id of ["a","b","c"]) assert.equal(html.split('id="claim-' + id + '"').length, 2);
  assert.match(html, /href="#claim-b"/);
  assert.doesNotMatch(html, /<script>alert|Opt in to Vesuvius/);
  assert.match(html, /&lt;script&gt;alert/);
  for (const name of ["active", "review", "closed"]) assert.match(html, new RegExp('data-group="' + name + '"'));
});

test("reminder changes from an older tab cannot resume a paused worker or change project consent", async () => {
  const state = emptyBook();
  state.members.push({ id:"member", status:"active", workLimit:0, workLimitBeforePause:3, prizeProjects:["first-letters"] });
  state.sessions.push({ memberId:"member", tokenHash:createHash("sha256").update("demo").digest("hex"), expiresAt:Date.now()+60000 });
  const book = new GuildBook(state);
  const save = (fields, source=origin) => handleGuild(new Request(origin+"/guild/reminders", {
    method:"POST", headers:{ cookie:"guild_session=demo",origin:source },body:new URLSearchParams(fields),
  }), { GUILD_BOOK:book });
  const enabled = [["nudges","off"], ["nudges","on"], ["limit","continuous"]];
  assert.equal((await save(enabled, "https://other.example")).status,403);
  assert.equal((await save({})).status,400);
  const response=await save(enabled);
  assert.equal(response.status,303);
  assert.equal(response.headers.get("location"),origin+"/guild/dashboard?notice=reminders#reminders");
  const member=book.member("member");
  assert.equal(member.nudgeOptIn,true);
  assert.equal(member.workLimit,0);
  assert.equal(member.workLimitBeforePause,3);
  assert.deepEqual(member.prizeProjects,["first-letters"]);
  assert.equal((await save({nudges:"off"})).status,303);
  assert.equal(book.member("member").nudgeOptIn,false);
  assert.equal(book.member("member").workLimit,0);
});

test("project choices identify the signed-in membership and explain missing worker activity", () => {
  const paired = { ...dash, member: { handle: "sample & team" }, workerPaired: true };
  const html = renderMemberDashboard({ dash: paired });
  assert.match(html, /Signed in as <a href="\/guild#profile">sample &amp; team<\/a>/);
  assert.match(html, /No worker has checked in for sample &amp; team/);
  for (const change of [{ workerPaired: false }, { lastWorkPoll: Date.now() }, { lastMcpRequest: Date.now() }]) {
    const checked = renderMemberDashboard({ dash: { ...paired, ...change } });
    assert.doesNotMatch(checked, /No worker has checked in/);
  }
});
