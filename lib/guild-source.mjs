// Shared by the catalog and the local worker. Network targets are structured data.
const commit = /^[0-9a-f]{40}$/i;

export function checkoutTarget(repo, reviewRef = "") {
  if (typeof repo !== "string" || typeof reviewRef !== "string") return;
  const match = /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.][a-z0-9._-]{0,103})\/?$/i.exec(repo);
  if (!match) return;
  const name = match[2].replace(/\.git$/i, "");
  if (!name || name.length > 100 || name.includes("..") || /(?:\.|\.git)$/i.test(name)) return;
  const url = "https://github.com/" + match[1] + "/" + name;
  if (commit.test(reviewRef)) return { url, ref: reviewRef.toLowerCase() };
  const ref = reviewRef || "HEAD";
  if (ref.length > 128 || ref.includes("..") || ref.startsWith("refs/") || /^[0-9a-f]{7,}$/i.test(ref) ||
      ref.split("/").some(part => !/^[a-z0-9_][a-z0-9_.-]*$/i.test(part) || /(?:\.|\.lock)$/i.test(part))) return;
  return { url, ref };
}

// Only a specific contest page on a known publishing service. Never pass
// tracking parameters, credentials, relative URLs or arbitrary hosts to fetch.
const programs = new Set([
  "dorahacks.io", "hackquest.io", "minepi.com", "spaces.geekroom.co.in",
  "forum.societyprotocol.io", "callin.io", "devpost.com", "devfolio.co",
]);

function contestPage(value) {
  if (typeof value !== "string" || value.length > 600 || /[\s\\?#@%]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.href === value && !url.port &&
      programs.has(url.hostname.replace(/^www\./, "")) && url.pathname !== "/";
  } catch { return false; }
}

export function validSource(source) {
  if (!source || typeof source !== "object" || Array.isArray(source) ||
      Object.keys(source).some(key => !["kind", "repo", "ref", "issueUrl", "programUrl"].includes(key)) ||
      /(?:gld|gwr|gwc)_/i.test(JSON.stringify(source))) return false;
  if ("repo" in source || "ref" in source) {
    const target = checkoutTarget(source.repo, source.ref);
    if (!target || target.url !== source.repo || target.ref !== source.ref) return false;
  }
  if (source.kind === "contest") return !("issueUrl" in source) && contestPage(source.programUrl);
  if (source.kind !== "issue" || !source.repo || "programUrl" in source || typeof source.issueUrl !== "string") return false;
  const prefix = source.repo + "/issues/";
  return source.issueUrl.startsWith(prefix) && /^[1-9]\d{0,14}$/.test(source.issueUrl.slice(prefix.length));
}
