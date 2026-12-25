import { sha256Hex } from "./proof.mjs";

// These prompts are fixed and self-contained. Neither enrollment nor a work
// request accepts a custom task, local notes, research data or an outside URL.
const projects = new Map([
  ["rule30-periodicity", {
    title: "Rule 30 · Plan a periodicity check",
    task: "Consider the center column of Rule 30 starting from one black cell on a white background. " +
      "Propose a finite check for a repeating tail. Choose a starting offset, candidate periods and a stopping rule. " +
      "Describe which pairs of bits to compare and how to record the first mismatch for each candidate. " +
      "Give one synthetic repeating example and one near miss. Explain why a finite match cannot establish eventual periodicity.",
  }],
  ["first-letters", {
    title: "Vesuvius Challenge · Plan a First Letters comparison",
    task: "For Vesuvius Challenge First Letters, design a blinded comparison of possible letter strokes on hypothetical scroll images. " +
      "Describe how to mix candidate patches with blank negative controls and synthetic positive controls. " +
      "Give two independent readers the same marking instructions. Define a comparison metric and a threshold " +
      "for disagreement that sends a patch back for review. Explain how to report uncertainty without claiming a reading.",
  }],
  // Skunkworks (sknk.ai) is an open AI research platform with public audits.
  ["skunkworks-audit", {
    title: "Skunkworks · Plan a replication audit",
    task: "For Skunkworks, an open AI research platform, plan an independent audit of a hypothetical claim: " +
      "a change to the optimizer lets a small language model reach the same validation loss in fewer training steps. " +
      "List what the audit must hold fixed, such as data, model size, evaluation code and tuning budget. " +
      "Choose a number of random seeds, a comparison metric and a stopping rule before any run. " +
      "Give one synthetic result that supports the claim and one that does not. " +
      "Explain which findings would leave the claim unresolved.",
  }],
]);

export function isPrizeProject(id) {
  return projects.has(id);
}

export function subscribedProjects(member) {
  const ids = Array.isArray(member?.prizeProjects) ? member.prizeProjects : [];
  return [...new Set(ids.filter(isPrizeProject))];
}

export function prizePlans(memberId, subscriptions, claims) {
  if (!subscriptions.length) return [];
  const started = new Set(claims.filter(row => row.memberId === memberId && row.prizeProject).map(row => row.prizeProject));
  return subscriptions.filter(id => !started.has(id)).map(id => {
    const project = projects.get(id);
    // The normal claim lock is global. Each volunteer has their own single
    // assignment, without putting a membership ID in the job or its brief.
    const suffix = sha256Hex("prize-plan:v1:" + id + ":" + memberId).slice(0, 24);
    return {
      id: "prize-plan-" + id + "-" + suffix, prizeProject: id, title: project.title,
      research: true, draftCompatible: true, testMode: "local", payLine: "Unpaid volunteer research",
      workBrief: [
        "Write one unpaid private text plan for Guild review using this brief alone.",
        project.task,
        'Include a section titled "Steps to reproduce" with numbered steps and expected observations for a hypothetical example.',
        "No proof or experiment is required. Do not claim results.",
        "Do not use tools, files, private notes or external data. Do not contact anyone, publish or submit to a contest.",
      ].join(" "),
    };
  });
}
