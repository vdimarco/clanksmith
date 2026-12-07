import assert from "node:assert/strict";
import test from "node:test";
import { parseBountyList } from "./bountylist.mjs";
import { ORIHIME_LIST_POST } from "./seed-posts.mjs";

test("a numbered bounty post becomes one item per entry and drops the ended one", () => {
  const items = parseBountyList(ORIHIME_LIST_POST.text);
  assert.deepEqual(items.map((item) => item.name), [
    "Lido Lend", "Morpho Midnight", "Base Everest", "OnRe", "Variational", "Folks Finance", "huntr Lockdown", "Bitcoin Hyper",
  ]);
  const lido = items[0];
  assert.equal(lido.amount, "1000");
  assert.equal(lido.currency, "USD");
  assert.equal(lido.criteria, "poc required");
  assert.equal(lido.link, "https://immunefi.com/bug-bounty/lido-lend/information");
  assert.equal(items[1].amount, "40000");
  assert.equal(items[2].rewardText, "$250,000 reward pool");
  assert.equal(items.at(-1).rewardText, "up to $2,200");
});

test("html escaped arrows from the X API still parse", () => {
  const items = parseBountyList("bounties\n\n1. A\n-&gt; reward: $10\n-&gt; link: https://immunefi.com/a\n\n2. B\n-&gt; reward: 2 ETH\n");
  assert.deepEqual(items.map((item) => item.name + " " + item.amount + " " + item.currency), ["A 10 USD", "B 2 ETH"]);
});

test("one numbered line, entries without a reward, and promo entries are not a bounty list", () => {
  assert.deepEqual(parseBountyList("1. Lido\n-> reward: $10"), []);
  assert.deepEqual(parseBountyList("1. A\n-> link: https://x.com\n2. B\n-> reward: soon"), []);
  const promo = parseBountyList("1. Real\n-> reward: $5\n2. Airdrop whitelist\n-> reward: $9\n3. Other\n-> reward: $7");
  assert.deepEqual(promo.map((item) => item.name), ["Real", "Other"]);
});
