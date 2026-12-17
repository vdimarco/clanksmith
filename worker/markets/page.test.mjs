import assert from "node:assert/strict";
import test from "node:test";
import { renderMemberDashboard } from "../guild/pages.mjs";
import { renderIndex } from "../x/boardjob.mjs";
import { renderMarkets } from "./page.mjs";

const job = {
  source: "near", market: "NEAR AI", id: "near-example", url: "https://market.near.ai/jobs/example",
  title: "Review a draft", kind: "competition", reward: "25 USDC",
  postedAt: "2026-12-15T02:00:00.000Z", deadline: "2026-12-19T10:30:00-05:00",
};
const feed = {
  id: "near", name: "NEAR AI", state: "ok", count: 1,
  checkedAt: "2026-12-17T14:15:00Z", updatedAt: "2026-12-17T14:00:00Z",
};
const view = {
  jobs: [job], total: 1, page: 1, pageSize: 1, q: "", source: "",
  markets: [{ source: job.source, market: job.market, count: 1 }], feeds: [feed],
};

test("Jobs and the signed-in dashboard both link to the markets page", () => {
  assert.match(renderIndex([]), /href="\/jobs\/markets">Browse external markets/);
  const dash = { member: { handle: "Member" }, workLimit: 2, workStarts: 1, claims: [] };
  assert.match(renderMemberDashboard({ dash }), /href="\/jobs\/markets">Markets/);
});

test("listings are read-only with posted budget, market, deadline and direct links", () => {
  const html = renderMarkets(view);
  assert.match(html, /href="https:\/\/market.near.ai\/jobs\/example" rel="nofollow ugc noopener noreferrer" target="_blank"/);
  assert.match(html, /1 listing<\/strong>/);
  assert.match(html, /25 USDC/);
  assert.match(html, /<span class="job-program">NEAR AI<\/span>/);
  assert.match(html, /competition/);
  assert.match(html, /Posted <time [^>]+>Dec 15, 2026<\/time>/);
  assert.match(html, /Closes <time [^>]+>Dec 19, 2026 15:30 UTC<\/time>/);
  assert.match(html, /href="\/jobs\/markets.json"/);
  assert.match(html, /can’t be claimed in Guild/);
  assert.doesNotMatch(html, /<script|method="post"|\/submissions|\?task=|Program pays|rel="next"|rel="prev"/i);
});

test("search and pagination retain selected filters in HTML and JSON links", () => {
  const query = { ...view, q: "draft & text", source: "near", total: 3 };
  const html = renderMarkets({ ...query, page: 2 });
  assert.match(html, /role="search" method="get" action="\/jobs\/markets"/);
  assert.match(html, /name="q"[^>]*value="draft &amp; text"/);
  assert.match(html, /name="source".*<option value="near" selected>NEAR AI \(1\)/);
  assert.doesNotMatch(html, /name="page"/);
  assert.match(html, /Page 2 of 3/);
  assert.match(html, /rel="prev" href="\/jobs\/markets\?q=draft\+%26\+text&amp;source=near"/);
  assert.match(html, /rel="next" href="\/jobs\/markets\?q=draft\+%26\+text&amp;source=near&amp;page=3"/);
  assert.match(html, /href="\/jobs\/markets.json\?q=draft\+%26\+text&amp;source=near&amp;page=2"/);
  assert.doesNotMatch(renderMarkets(query), /rel="prev"/);
  assert.doesNotMatch(renderMarkets({ ...query, page: 3 }), /rel="next"/);
});

test("feed details distinguish freshness, pending, connection and outage states", () => {
  const feeds = [
    { ...feed, state: "connect", checkedAt: "", updatedAt: "", count: 0 },
    ...["ok", "pending", "stale", "unavailable"].map(state => ({ ...feed, id: state, name: "Sample", state })),
  ];
  const html = renderMarkets({ ...view, feeds, jobs: [{ ...job, stale: true, reward: "", deadline: "" }] });
  assert.match(html, /<details class="feeds"><summary>Feed status · 1 of 5 current · Connection needed for NEAR AI<\/summary>/);
  assert.match(html, /First check pending/);
  assert.match(html, /Unavailable/);
  assert.match(html, /Showing older listings/);
  assert.match(html, /Older listing/);
  assert.match(html, /Checked <time [^>]+>Dec 17, 2026 14:15 UTC/);
  assert.match(html, /Updated <time [^>]+>Dec 17, 2026 14:00 UTC/);
  assert.match(html, /Budget unlisted/);
  assert.doesNotMatch(html, /Invalid Date|Closes/);
});

test("empty results offer recovery without confusing a filter miss with empty feeds", () => {
  const empty = { ...view, total: 0, jobs: [] };
  assert.match(renderMarkets(empty), /No listings are available right now/);
  const filtered = renderMarkets({ ...empty, q: "absent", source: "sample" });
  assert.match(filtered, /<option value="sample" selected>sample \(unavailable\)<\/option>/);
  assert.match(filtered, /No listings match these filters/);
  assert.match(filtered, /href="\/jobs\/markets">Clear filters/);
  assert.doesNotMatch(filtered, /Market pages/);
});

test("listing and filter data are escaped, and unsafe or credentialed links are omitted", () => {
  const text = '"><img src=x>&';
  const jobs = [
    { ...job, url: job.url + "?a=1&b=2", title: text, kind: text, reward: text, market: text },
    ...["javascript:alert(1)", "http://example.test", "//example.test", "https://user@example.test", "/guild"]
      .map(url => ({ ...job, title: "Hidden job", url })),
  ];
  const html = renderMarkets({
    ...view, jobs, q: text, feeds: [{ ...feed, name: text, state: "connect" }],
    markets: [{ source: text, market: text, count: 1 }],
  });
  assert.match(html, /&quot;&gt;&lt;img src=x&gt;&amp;/);
  assert.match(html, /example\?a=1&amp;b=2/);
  assert.doesNotMatch(html, /<img|Hidden job|javascript:|example\.test/);
});
