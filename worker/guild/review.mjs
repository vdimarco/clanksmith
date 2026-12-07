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
      claim.sourceJobId === `math-3sat-${receipt.variables}-${receipt.clauses}-${receipt.seed}` &&
      /^[a-f0-9]{64}$/.test(receipt.formulaAndModelCountSha256);
  } catch {
    return false;
  }
}
