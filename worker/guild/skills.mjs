// Skill tags for Guild assignments.
// A member's signup skills rank the pool. Unmatched work is used only when nothing matching can start.
// Tags come from the job source, not from the reviewed brief text.

export function memberSkillList(member) {
  return String(member?.skills || "")
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((tag) => tag && tag !== "and");
}

export function jobSkillTags(job) {
  const tags = new Set();
  const id = String(job?.id || "").replace(/^draft-/, "");
  const source = String(job?.skillSource || job?.sourceJobId || "");
  const repo = String(job?.repo || "");
  const title = String(job?.title || "");
  const task = String(job?.task || "");
  const blob = [id, source, repo, title, task].join(" ").toLowerCase();
  if (id.startsWith("gh-") || source.startsWith("gh-")) tags.add("code");
  if (source.startsWith("ui-")) tags.add("code");
  if (job?.research || id.startsWith("math-") || source.startsWith("math-")) tags.add("research");
  if (/solidity|\.sol\b|smart[- ]contract|erc-?20|erc-?721|\/contracts\b|\bcontracts\b/.test(blob)) {
    tags.add("solidity");
    tags.add("security");
  }
  if (/\b(bug bounty|vulnerability|security)\b/.test(blob) || job?.kind === "bug_bounty") tags.add("security");
  if (job?.kind === "code_bounty") tags.add("code");
  if (/github\.com\/[^/\s]+\/[^/\s]+/.test(repo) && !job?.research && !id.startsWith("math-")) tags.add("code");
  if (/\breviews?\b/.test(title) || /\breviews?\b/.test(task)) tags.add("reviews");
  return [...tags];
}

function names(job) {
  if (Array.isArray(job?.skills) && job.skills.every((tag) => typeof tag === "string")) return job.skills;
  return jobSkillTags(job);
}

function score(job, skills) {
  return names(job).reduce((count, tag) => count + (skills.includes(tag) ? 1 : 0), 0);
}

// Matches stay ahead of everything else. Equal matches keep their incoming order.
export function rankBySkill(jobs, member) {
  const list = jobs || [];
  const skills = memberSkillList(member);
  if (!skills.length || list.length < 2) return list;
  const matched = [];
  const rest = [];
  for (const job of list) (score(job, skills) ? matched : rest).push(job);
  if (!matched.length) return list;
  matched.sort((a, b) => score(b, skills) - score(a, skills));
  return [...matched, ...rest];
}

function openToAll(row) {
  if (row?.openToAll === true) return true;
  const id = String(row?.id || "").replace(/^draft-/, "");
  return id.startsWith("lead-");
}

// The visible pool hides unmatched rows when the member has a matching job.
// Imported lead jobs stay in the list. Skill tags can still rank them.
export function filterPool(rows, member) {
  const skills = memberSkillList(member);
  const list = rows || [];
  if (!skills.length) return list;
  const ranked = rankBySkill(list, member);
  const matched = ranked.filter((row) => score(row, skills) > 0 || openToAll(row));
  if (!matched.length) return ranked;
  const available = matched.some((row) => !row.state || row.state === "open");
  return available ? matched : ranked;
}
