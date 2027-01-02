import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderIndex, renderMissing } from "../worker/x/boardjob.mjs";
import { renderMarkets } from "../worker/markets/page.mjs";
import { renderLogin, renderMessage } from "../worker/guild/pages.mjs";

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
