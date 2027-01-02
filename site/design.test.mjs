import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderIndex, renderJob, renderMissing, renderReceipt, seedJobs } from "../worker/x/boardjob.mjs";
import { renderMarkets } from "../worker/markets/page.mjs";
import { renderLogin, renderMessage } from "../worker/guild/pages.mjs";
import { ORGANIC_ONBOARDING_PATH, PAID_ONBOARDING_PATH, renderOnboarding } from "../worker/guild/onboarding.mjs";
import { SHARE_IMAGE } from "../worker/share.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const shared = read("site.css");
const pages = {
  home: read("index.html"),
  guild: read("guild/index.html"),
  "404": read("404.html"),
  "agent tasks": read("agent-tasks/index.html"),
  "fair game": read("fairgame/index.html"),
  jobs: renderIndex([]),
  "missing job": renderMissing(),
  markets: renderMarkets({ jobs: [], total: 0, page: 1, pageSize: 50, q: "", source: "", markets: [], feeds: [] }),
  "owner sign-in": renderLogin(),
  message: renderMessage({ title: "Link expired", message: "Ask for a new one.", link: "/guild", linkLabel: "Guild" }),
};
const color = (css, name) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-f]+)`, "i"))?.[1].toLowerCase();

test("every page uses the shared design and none pastes its own copy", () => {
  for (const [name, html] of Object.entries(pages)) {
    assert.match(html, /<link rel="stylesheet" href="\/site\.css">/, name);
    assert.doesNotMatch(html, /@font-face|#EEEEEC|Big Shoulders/i, name);
  }
});

test("public pages share one set of primary links", () => {
  const links = (html) => [...html.match(/<nav aria-label="Primary">([\s\S]*?)<\/nav>/)[1].matchAll(/href="([^"]+)"/g)].map((row) => row[1]);
  const expected = ["/jobs", "/jobs/markets", "/guild", "/#how", "/guild/dashboard"];
  for (const name of ["home", "guild", "404", "jobs", "missing job", "markets", "owner sign-in", "message"]) {
    assert.deepEqual(links(pages[name]), expected, name);
  }
  assert.deepEqual(links(read("../board/public/index.html")), expected, "board");
});

test("the two stylesheets that stand alone keep the shared colors", () => {
  const board = read("../board/public/board.css");
  for (const name of ["paper", "sheet", "ink", "steel", "rule", "line", "accent", "mark", "tint"]) {
    assert.ok(color(shared, name), name);
    assert.equal(color(board, name), color(shared, name), "board " + name);
  }
  const onboarding = read("guild-onboarding.css");
  const names = { paper: "paper", sheet: "sheet", ink: "ink", muted: "steel", line: "line", "line-strong": "rule", accent: "accent", mark: "mark", tint: "tint" };
  for (const [own, name] of Object.entries(names)) assert.equal(color(onboarding, own), color(shared, name), "onboarding " + own);
});

test("every public page has one complete link preview and private pages have none", () => {
  const tag = (html, name) => [...html.matchAll(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)">`, "g"))].map((row) => row[1]);
  const shared = {
    home: pages.home, guild: pages.guild, board: read("../board/public/index.html"), "agent tasks": pages["agent tasks"],
    "fair game": pages["fair game"], jobs: pages.jobs, job: renderJob(seedJobs()[0]), markets: pages.markets,
    signup: renderOnboarding({ path: ORGANIC_ONBOARDING_PATH }),
    "paid signup A": renderOnboarding({ path: PAID_ONBOARDING_PATH, variant: "A" }),
    "paid signup B": renderOnboarding({ path: PAID_ONBOARDING_PATH, variant: "B" }),
  };
  for (const [name, html] of Object.entries(shared)) {
    assert.deepEqual(tag(html, "og:image"), [SHARE_IMAGE], name);
    assert.deepEqual(tag(html, "twitter:card"), ["summary_large_image"], name);
    for (const key of ["og:title", "og:description", "og:url", "og:image:alt"]) {
      assert.equal(tag(html, key).length, 1, name + " " + key);
      assert.ok(tag(html, key)[0], name + " " + key);
    }
    assert.match(tag(html, "og:url")[0], /^https:\/\/clanksmith\.com\//, name);
  }
  const hidden = { receipt: renderReceipt({ id: "r1", jobId: "x1", status: "held" }), "missing job": pages["missing job"], "404": pages["404"],
    "owner sign-in": pages["owner sign-in"], message: pages.message, "signed-in setup": renderOnboarding({ signedIn: true }) };
  for (const [name, html] of Object.entries(hidden)) assert.doesNotMatch(html, /og:|twitter:/, name);
});
