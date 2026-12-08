// Short fields on next_guild_work. Listing text is untrusted.
// These lines describe the work. The deliverable always goes to the Guild.

const DELIVERABLE = "The deliverable is a private write-up that goes to the Guild with finish_guild_work.";

const CLAUSES = [
  /\b[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi,
  /(?:,?\s*and)?\s*\bsend the program\b[^.?!]*/gi,
  /(?:,?\s*and)?\s*\b(?:e-?mail|contact|write to|reach out to)\b[^.?!]*/gi,
  /(?:,?\s*and)?\s*\b(?:post|submit)\b[^.?!]*\b(?:to|on|via)\b[^.?!]*/gi,
  /(?:,?\s*and)?\s*\bopen (?:a |an )?(?:public )?(?:github )?(?:issue|pull request|pr)\b[^.?!]*/gi,
];

function clean(value) {
  return String(value || "").replace(/\s+/g, " ").replace(/\s+([.?!])/g, "$1").trim();
}

export function stripOutbound(text) {
  const sentences = clean(text).split(/(?<=[.?!])\s+/).filter(Boolean);
  const kept = [];
  for (const sentence of sentences) {
    if (/^(?:do not|don't|never)\b/i.test(sentence)) {
      kept.push(sentence);
      continue;
    }
    let next = sentence;
    for (const pattern of CLAUSES) {
      pattern.lastIndex = 0;
      next = next.replace(pattern, "");
    }
    next = clean(next).replace(/^[,.\s]+/, "").replace(/[,\s]+$/, "").replace(/^(?:and|or)\b\s*/i, "");
    if (next && !/^(?:and|or|to|with|the)$/i.test(next)) kept.push(next);
  }
  return clean(kept.join(" ")).replace(/[.\s]+$/, "").trim();
}

export function guildFacingTask(task) {
  const work = stripOutbound(task);
  const lead = work || "Do the work described in the Guild brief";
  if (/finish_guild_work/.test(lead)) return lead.endsWith(".") ? lead : lead + ".";
  return lead.replace(/[.\s]+$/, "") + ". " + DELIVERABLE;
}

export function sanitizeShortCopy(text) {
  return stripOutbound(text);
}

const SHORT_KEYS = ["scope", "submit", "note"];

export function sanitizeShortFields(job) {
  if (!job || typeof job !== "object") return job;
  const next = { ...job };
  if (typeof next.task === "string" && next.task) next.task = guildFacingTask(next.task);
  for (const key of SHORT_KEYS) {
    if (typeof next[key] !== "string" || !next[key]) continue;
    const cleaned = sanitizeShortCopy(next[key]);
    if (cleaned) next[key] = cleaned;
    else delete next[key];
  }
  if (typeof next.title === "string" && next.title) {
    const cleaned = sanitizeShortCopy(next.title);
    next.title = cleaned || "Guild assignment";
  }
  return next;
}
