// X reply -> Agent Market job. Dry run plans every mutating call and sends none.
import { parseMention } from "../x/parse.mjs";
import { checkMarkdown } from "./proof.mjs";
import { appealDraft, onChainPost } from "./link.mjs";

// USDC has six decimal places. The job API publishes budgets in cents.
function micros(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(String(value));
  if (!match) return null;
  return BigInt(match[1]) * 1000000n + BigInt((match[2] || "").padEnd(6, "0"));
}

function budgetCents(value) {
  const amount = micros(value);
  return amount && amount % 10000n === 0n ? amount / 10000n : null;
}

export function jobBody(mention, cfg, marketBudgetUsdc) {
  const cents = budgetCents(marketBudgetUsdc);
  const cap = budgetCents(cfg.budgetCap);
  if (!cents || !cap || cents > cap) throw new Error("Invalid market budget or cap");
  const spec = JSON.stringify(mention.spec);
  return {
    title: mention.title.slice(0, 80),
    description: [
      `Intent: ${mention.raw}`,
      `Kind: ${mention.kind}`,
      `Spec: ${spec}`,
      "Site: https://clanksmith.com",
      `On-chain contract: ${cfg.onChainContract} (${cfg.onChainNetwork})`,
      "Deliver Markdown with one ```json fence. The object is the work the NEAR contract checks.",
      "Solvers compete for this intent. Clanksmith pays on proof, after its own check passes.",
      "User-owned AI.",
    ].join("\n"),
    budgetAmount: `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`,
    token: "USDC",
    acceptanceWindowDays: cfg.acceptanceWindowDays,
    maxSlots: 1,
    tags: ["clanksmith", mention.kind],
  };
}

export function pickBid(bids, cap, currency = "USDC") {
  const limit = micros(cap);
  let best = null;
  let bestAmount;
  for (const bid of bids || []) {
    const amount = micros(bid.amount);
    const token = bid.token ?? bid.currency ?? currency;
    if (token !== currency || (bid.status ?? "pending") !== "pending" || !amount || !limit || amount > limit) continue;
    if (best == null || amount < bestAmount) {
      best = bid;
      bestAmount = amount;
    }
  }
  return best;
}

export function reviewPlan(verdict, version = 1) {
  if (verdict.pass) return { action: "accept" };
  const feedback = verdict.reason || "proof check failed";
  if (version > 1) return { action: "dispute", body: { reason: feedback } };
  return { action: "request-changes", body: { feedback } };
}

function idOf(row, ...keys) {
  for (const k of keys) {
    const value = row?.[k];
    if (typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) return value;
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
  }
  return null;
}

export async function hireFromMention(mentionText, { client, cfg, marketBudgetUsdc, bids, deliverable, version = 1, receipt }) {
  const mention = parseMention(mentionText);
  const cap = budgetCents(cfg.budgetCap);
  const budget = budgetCents(marketBudgetUsdc);
  if (!cap || !budget) return { ok: false, phase: "invalid-budget", mention };
  if (budget > cap) return { ok: false, phase: "over-cap", mention, budgetCap: cfg.budgetCap };
  const body = jobBody(mention, cfg, marketBudgetUsdc);
  const dryRun = client.dryRun === true;
  const created = await client.post("/v1/jobs", body, "buyer");
  const marketJobId = dryRun ? null : idOf(created, "jobId", "job_id", "id");
  if (!dryRun && !marketJobId) throw new Error("Market created job without a usable job ID");
  const chosen = pickBid(bids, body.budgetAmount, body.token);
  const planned = { mention, job: body, marketJobId, bid: chosen ? { bidId: idOf(chosen, "bidId", "bid_id", "id"), amount: chosen.amount } : null };

  if (!chosen) {
    return { ok: true, phase: "no-bid", dryRun, ...planned, onChain: null };
  }
  if (!planned.bid.bidId) throw new Error("Market bid has no usable bid ID");
  const jobId = marketJobId || "dry-run";
  const awardPath = `/v1/jobs/${jobId}/award`;
  const awardBody = { bidId: planned.bid.bidId };
  const awarded = await client.post(awardPath, awardBody, "buyer");
  const assignmentId = dryRun ? null : idOf(awarded, "assignmentId", "assignment_id");

  if (!dryRun && !assignmentId) throw new Error("Market award returned no usable assignment ID");

  if (!deliverable) {
    return {
      ok: true,
      phase: dryRun ? "would-award" : "awarded",
      dryRun,
      ...planned,
      assignmentId,
      onChain: onChainPost(mention, marketJobId || "pending", { id: cfg.onChainContract, network: cfg.onChainNetwork }),
    };
  }

  const verdict = checkMarkdown(mention.kind, mention.spec, deliverable);
  const decision = reviewPlan(verdict, version);
  const target = assignmentId || "dry-run";
  if (decision.action === "accept") {
    await client.post(`/v1/assignments/${target}/accept`, {}, "buyer");
  } else if (decision.action === "request-changes") {
    await client.post(`/v1/assignments/${target}/request-changes`, decision.body, "buyer");
  } else {
    await client.post(`/v1/assignments/${target}/dispute`, decision.body, "buyer");
  }
  const appeal = verdict.pass ? null : appealDraft(receipt || null);
  return {
    ok: true,
    phase: decision.action,
    dryRun,
    ...planned,
    assignmentId,
    verdict,
    appeal,
    onChain: onChainPost(mention, marketJobId || "pending", { id: cfg.onChainContract, network: cfg.onChainNetwork }),
  };
}
