// Automatic review for submitted Guild claims.
// Live, with conservative cutoffs: only an obvious pass or an obvious miss moves.
// High-stakes and borderline claims stay for Vaughn. Nothing here sends money or files a bounty.

import { hasWorkPath, submissionQuality } from "./quality.mjs";
import { httpsLinks } from "./markdown.mjs";

export const AUTO_REVIEW = {
  enabled: true,
  dryRun: false,
  acceptScore: 90,
  reworkScore: 40,
  disagreeBy: 15,
  largeAmount: 500,
  secondFrom: 70,
  maxPerSweep: 8,
};

export function isNousModel(model) {
  const name = String(model || "").trim();
  return Boolean(name) && !name.startsWith("@cf/");
}

export function isNousGrade(grade) {
  return grade?.source === "model" && isNousModel(grade.model);
}

function numberAmount(value) {
  const n = Number(String(value || "").replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function ownerReviewReasons(facts, config = AUTO_REVIEW) {
  const reasons = [];
  if (facts.reviewQueued) reasons.push("independent review is already queued");
  if (facts.realMoney) reasons.push("real-money bounty");
  const amount = numberAmount(facts.amount);
  const currency = String(facts.currency || "").toUpperCase();
  if (currency === "ETH" && amount > 0) reasons.push("ETH reward");
  else if (amount != null && amount >= config.largeAmount) reasons.push("large reward");
  if (facts.proof && facts.kernel === "pending") reasons.push("kernel pending");
  if (facts.firstSubmission) reasons.push("first submission from this member");
  if (facts.priorRejected) reasons.push("member has a prior rejection");
  return reasons;
}

function stakeReasons(facts, config) {
  const reasons = ownerReviewReasons(facts, config);
  if (!isNousGrade(facts.grade)) reasons.push("grade is not a Nous model grade");
  return reasons;
}

function evidencePresent(facts) {
  if (facts.deliverableUrl) return true;
  const text = String(facts.text || "");
  if (httpsLinks(text).length) return true;
  return hasWorkPath(text);
}

function failReasons(facts) {
  const reasons = [];
  if (facts.gate && facts.gate.ok === false) reasons.push("quality gate: " + facts.gate.reason);
  if (!evidencePresent(facts)) reasons.push("no evidence link or file path");
  if (facts.proof && (facts.kernel === "fail" || facts.static === "fail")) reasons.push("proof machine check failed");
  const flags = Array.isArray(facts.grade?.flags) ? facts.grade.flags.filter(Boolean) : [];
  if (flags.length) reasons.push("flags: " + flags.join(", "));
  return reasons;
}

function passReasons(facts, config) {
  const reasons = [];
  const score = Number(facts.grade?.score);
  if (!Number.isFinite(score) || score < config.acceptScore) {
    return { ok: false, reasons: ["score " + (Number.isFinite(score) ? score : "missing") + " is below " + config.acceptScore] };
  }
  reasons.push("score " + score);
  if (!facts.gate?.ok) return { ok: false, reasons: ["quality gate did not pass"] };
  reasons.push("quality gate passed");
  if (!evidencePresent(facts)) return { ok: false, reasons: ["no evidence link or file path"] };
  reasons.push("evidence present");
  const flags = Array.isArray(facts.grade?.flags) ? facts.grade.flags.filter(Boolean) : [];
  if (flags.length) return { ok: false, reasons: ["flags: " + flags.join(", ")] };
  reasons.push("no flags");
  if (facts.proof) {
    if (facts.static !== "pass") return { ok: false, reasons: ["proof static check did not pass"] };
    if (facts.kernel !== "pass" && facts.kernel !== "not-required") return { ok: false, reasons: ["proof kernel is " + (facts.kernel || "missing")] };
    reasons.push(facts.kernel === "not-required" ? "counterexample checked" : "kernel pass");
  }
  if (Number.isFinite(Number(facts.secondScore)) && Number(facts.secondScore) < config.acceptScore) {
    return { ok: false, reasons: ["second grade is " + facts.secondScore] };
  }
  if (Number.isFinite(Number(facts.secondScore))) reasons.push("second grade " + facts.secondScore);
  return { ok: true, reasons };
}

export function decideReview(facts, config = AUTO_REVIEW) {
  const score = Number(facts.grade?.score);
  // The rework cutoff is unchanged. A score at or below it goes back to the member
  // with the grader's gaps before any stake reason parks it in the owner queue.
  if (Number.isFinite(score) && score <= config.reworkScore) {
    const reasons = ["score " + score + " is at or below " + config.reworkScore, ...failReasons(facts)];
    if (facts.grade?.rationale) reasons.push(facts.grade.rationale);
    return { action: "rework", reasons };
  }
  const stakes = stakeReasons(facts, config);
  if (stakes.length) return { action: "hold", reasons: stakes };
  const second = Number(facts.secondScore);
  if (Number.isFinite(score) && Number.isFinite(second) && Math.abs(score - second) >= config.disagreeBy) {
    return { action: "hold", reasons: ["grader disagreement " + score + " and " + second] };
  }
  const passed = passReasons(facts, config);
  if (passed.ok) return { action: "accept", reasons: passed.reasons };
  return { action: "hold", reasons: passed.reasons };
}

export function wantsSecondOpinion(facts, decision, config = AUTO_REVIEW) {
  if (decision.action === "accept" || decision.action === "rework") return false;
  const score = Number(facts.grade?.score);
  if (!Number.isFinite(score) || score < config.secondFrom) return false;
  if (score < config.acceptScore) return true;
  return Boolean(facts.realMoney) || numberAmount(facts.amount) >= config.largeAmount;
}

export function decisionNote(decision) {
  const body = decision.reasons.filter(Boolean).join(". ").replace(/\s+/g, " ").trim();
  if (decision.action === "accept") return ("Accepted automatically. " + body).slice(0, 280);
  if (decision.action === "rework") return ("Returned automatically. " + body).slice(0, 280);
  return "";
}

export function reviewFacts(row) {
  const grade = row.proof?.writeupGrade || row.grade || {};
  const text = String(row.text || row.workResult || "");
  const id = String(row.sourceJobId || row.jobId || "");
  const writeGate = text ? submissionQuality(text) : { ok: false, reason: "no write-up" };
  const proof = Boolean(row.proof);
  const gate = proof
    ? (row.proof.static === "pass" && writeGate.ok ? { ok: true } : { ok: false, reason: row.proof.static === "pass" ? writeGate.reason : "proof static check did not pass" })
    : writeGate;
  return {
    grade,
    text,
    gate,
    deliverableUrl: row.deliverableUrl || "",
    amount: row.amount || "",
    currency: row.currency || "",
    realMoney: id.startsWith("lead-") || id.replace(/^draft-/, "").startsWith("lead-"),
    reviewQueued: row.reviewQueued === true,
    proof,
    kernel: row.proof?.kernel || "",
    static: row.proof?.static || "",
    firstSubmission: row.priorFinished !== true,
    priorRejected: row.priorRejected === true,
    secondScore: row.secondScore,
  };
}
