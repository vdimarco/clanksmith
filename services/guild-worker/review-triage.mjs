export function assigned(text) {
  return typeof text === "string" && /\b(?:already assigned|assigned (?:elsewhere|to)|existing assignee|has an assignee|assignment conflict|(?:currently|is|was|been) assigned)\b/i.test(text);
}

// Only the original assignment can authorize credit for spotting a conflict.
// A draft, model verdict or issue description cannot expand this scope.
export function allowsTriage(brief) {
  if (typeof brief !== "string" || brief.length > 18000) return false;
  const clauses = brief.normalize("NFKC").toLowerCase().split(/[.!?;\n]/);
  const assignment = /\b(?:assignment (?:conflicts?|status|flags?)|assignees?|(?:already|currently|if) assigned|(?:issue|task|ticket|it|this) (?:is|was|has been) assigned|assigned (?:elsewhere|to (?:another|someone)))\b/;
  const instruction = /\b(?:flag|report|note|mention|identify|check|verify|confirm|record|indicate|highlight|call out|look for|state)\b/;
  let requested = false;
  for (const line of clauses) {
    const [clause] = line.split(/\bdo not (?:implement|post|contact|submit|publish|proceed)\b/);
    const subject = assignment.exec(clause);
    if (!subject) continue;
    if (/\b(?:never|ignore|avoid|not|no need|without|don't|don’t|unnecessary|out of scope)\b/.test(clause)) return false;
    const task = instruction.exec(clause);
    if (task && Math.abs(task.index - subject.index) <= 96) requested = true;
  }
  return requested;
}
