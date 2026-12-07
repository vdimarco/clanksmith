function sameResearchTrial(sourceJobId, receipt) {
  const match = /^math-3sat-(\d+)-(\d+)-(\d+)(?:-r([1-9]\d*))?$/.exec(sourceJobId || "");
  return Boolean(match) && Number(match[1]) === receipt.variables && Number(match[2]) === receipt.clauses && Number(match[3]) === receipt.seed;
}

export function isRoutineSatReceipt(claim) {
  if (claim.commissioned || !claim.sourceJobId?.startsWith("math-3sat-") ||
      !["submitted", "accepted"].includes(claim.status) || !claim.workResult) return false;
  try {
    const receipt = JSON.parse(claim.workResult);
    return receipt?.protocol === "clanksmith-3sat-v1" &&
      receipt.instances === 64 && receipt.decisionsCrossChecked === receipt.instances &&
      Number.isInteger(receipt.satisfiable) && receipt.satisfiable >= 0 && receipt.satisfiable <= receipt.instances &&
      receipt.certificatesChecked === receipt.satisfiable &&
      receipt.satisfiable + receipt.unsatisfiable === receipt.instances &&
      sameResearchTrial(claim.sourceJobId, receipt) &&
      /^[a-f0-9]{64}$/.test(receipt.formulaAndModelCountSha256);
  } catch {
    return false;
  }
}
