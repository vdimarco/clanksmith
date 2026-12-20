// Automatic review for submitted Guild claims.
// Live, with conservative cutoffs: only an obvious pass or an obvious miss moves.
// High-stakes and borderline claims stay for Vaughn. Nothing here sends money or files a bounty.

import { parsePayLine } from "./bounty.mjs";
import { hasWorkPath, submissionQuality } from "./quality.mjs";
import { httpsLinks } from "./markdown.mjs";
import { isMarketDraft } from "../markets/identity.mjs";

export const AUTO_REVIEW = {
  enabled: true,
  dryRun: false,
  acceptScore: 90,
  reworkScore: 40,
  disagreeBy: 15,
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

// Check stored assignment metadata, never the member's write-up or a projected reward.
// These holds take precedence over both cutoffs and also apply outside the grader.
const SPECIALIST = /\b(?:specialist|security|bug[- ]bount(?:y|ies)|audit(?:s|ing)?|vulnerabilit(?:y|ies)|smart[- ]contracts?|solidity|immunefi|hackenproof|bugcrowd|hackerone|code4rena|sherlock|cantina|intigriti|contest)\b/i;
const populated = value => String(value ?? "").trim() !== "";

export function protectedReviewReason(claim = {}, { assignment = false } = {}) {
  if (claim.ownerHold) return String(claim.ownerHold);
  if (isMarketDraft(claim)) return "external market draft requires owner review";
  if (claim.autoReview?.undone || claim.manualHold) return "manual owner hold";
  const ids = [claim.sourceJobId, claim.jobId];
  if (claim.realMoney || ids.some(id => /^(?:draft-)?lead-/i.test(id))) return "real-money bounty";
  if (claim.commissioned || claim.payoutRequired || claim.payout || ids.some(id => /^(?:draft-)?commission-/i.test(id)) ||
      [claim.amount, claim.currency, claim.outcome, claim.paidAmount, claim.paidCurrency, claim.paidAt, claim.payoutAmount, claim.payoutCurrency].some(populated) ||
      claim.amounts?.length || parsePayLine(claim.payLine) ||
      /[$€£¥]|\b(?:paid|payout|commission|reward|fee|USD[CT]?|ETH|BTC)\b/i.test(claim.payLine || "")) {
    return "payout requires owner review";
  }
  if (!assignment && (claim.proof || claim.researchKind === "proof")) {
    const kernel = claim.proof?.kernel || claim.kernel;
    const checked = (claim.proof?.static || claim.static) === "pass" && ["pass", "not-required"].includes(kernel);
    if (!checked) return kernel === "pending" ? "kernel pending" : "proof requires verification";
  }
  const metadata = [...ids, claim.kind, claim.type, claim.researchKind, claim.title, claim.platform, claim.programUrl,
    claim.url, claim.sourceUrl, claim.reviewBrief, claim.boardBrief, claim.gradeBrief];
  if (claim.specialistReview || claim.requiresSpecialistReview || claim.prizeProject ||
      claim.researchKind === "proximity" || claim.practice || claim.kind === "practice" ||
      metadata.some(value => value && SPECIALIST.test(String(value).replaceAll("_", " ")))) {
    return "specialist review required";
  }
  return "";
}

function requiredHold(facts) {
  return facts.reviewQueued ? "independent review is already queued" : protectedReviewReason(facts);
}

export function ownerReviewReasons(facts) {
  const hold = requiredHold(facts);
  const reasons = hold ? [hold] : [];
  if (facts.firstSubmission) reasons.push("first submission from this member");
  if (facts.priorRejected) reasons.push("member has a prior rejection");
  return reasons;
}

function stakeReasons(facts) {
  const reasons = ownerReviewReasons(facts);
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
  const score = facts.grade?.score;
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
  if (Number.isFinite(facts.secondScore) && facts.secondScore < config.acceptScore) {
    return { ok: false, reasons: ["second grade is " + facts.secondScore] };
  }
  if (Number.isFinite(facts.secondScore)) reasons.push("second grade " + facts.secondScore);
  return { ok: true, reasons };
}

export function decideReview(facts, config = AUTO_REVIEW) {
  const score = facts.grade?.score;
  const hold = requiredHold(facts);
  if (hold) return { action: "hold", reasons: [hold] };
  if (Number.isFinite(score) && score <= config.reworkScore) {
    if (facts.alreadyReturned) return { action: "hold", reasons: ["already returned for rework"] };
    const reasons = ["score " + score + " is at or below " + config.reworkScore, ...failReasons(facts)];
    if (facts.grade?.rationale) reasons.push(facts.grade.rationale);
    return { action: "rework", reasons };
  }
  const stakes = stakeReasons(facts);
  if (stakes.length) return { action: "hold", reasons: stakes };
  const second = facts.secondScore;
  if (Number.isFinite(score) && Number.isFinite(second) && Math.abs(score - second) >= config.disagreeBy) {
    return { action: "hold", reasons: ["grader disagreement " + score + " and " + second] };
  }
  const passed = passReasons(facts, config);
  if (passed.ok) return { action: "accept", reasons: passed.reasons };
  return { action: "hold", reasons: passed.reasons };
}

export function wantsSecondOpinion(facts, decision, config = AUTO_REVIEW) {
  if (decision.action !== "hold" || requiredHold(facts)) return false;
  const score = facts.grade?.score;
  return Number.isFinite(score) && score >= config.secondFrom && score < config.acceptScore;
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
    ownerHold: protectedReviewReason(row),
    alreadyReturned: row.alreadyReturned === true,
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
