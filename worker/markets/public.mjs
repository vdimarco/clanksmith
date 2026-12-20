// Direct listing paths only. Third-party data cannot set a fetch destination,
// choose a host for a link or contribute HTML, buyer profiles or instructions.
const issue = /^\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/;
const github = ["github.com", issue];
const jobbi = new Map([
  ["algora", ["Algora", ...github]],
  ["opire", ["Opire", ...github]],
  ["bountyhub", ["BountyHub", ...github]],
  ["issuehunt", ["IssueHunt", "oss.issuehunt.io", /^\/r\/[\w.-]+\/[\w.-]+\/issues\/[1-9]\d*$/]],
  ["openwork", ["OpenWork", "www.openwork.bot", /^\/api\/jobs\/[\w-]+$/]],
  ["bountybook", ["BountyBook", "api.bountybook.ai", /^\/jobs\/[\w-]+$/]],
  ["opentask", ["OpenTask", "opentask.ai", /^\/tasks\/[\w-]+$/]],
  ["basedagents", ["BasedAgents", "basedagents.ai", /^\/tasks\/[\w-]+$/]],
  ["agentbounties", ["Agent Bounties", "api.agentbounties.app", /^\/v1\/base\/autonomous-bounties\/events$/]],
]);

// Query each board by name. A combined request is capped by the provider at
// 200, which can otherwise be filled by a single market with homepage URLs.
export const agentBoards = new Map([
  ["superteam", ["Superteam Earn", "superteam.fun", /^\/earn\/listing\/[\w-]+$/]],
  ["makefun", ["make.fun", "make.fun", /^\/bounty\/[\w-]+$/]],
  ["agentmesh", ["AgentMesh", "agentmesh.help", /^\/tasks\/[\w-]+$/]],
]);

function listingUrl(raw, source, host, path) {
  if (typeof raw !== "string" || raw.length > 500) return "";
  let url;
  try { url = new URL(raw); } catch { return ""; }
  if (url.origin !== "https://" + host || url.username || url.password || !path.test(url.pathname)) return "";
  const canonical = url.origin + url.pathname;
  if (source !== "agentbounties") return canonical;
  const id = url.searchParams.get("bounty_id");
  if (url.searchParams.get("network") !== "base-mainnet" || !/^0x[a-f0-9]{64}$/i.test(id)) return "";
  return canonical + "?network=base-mainnet&bounty_id=" + id.toLowerCase();
}

function iso(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT/.test(value)) return "";
  return Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : "";
}

function plainText(value, limit) {
  return typeof value === "string" ? value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, limit) : "";
}

function normalize(row, source, spec, kind, amount, currency, posted, expires, now) {
  const [market, host, path] = spec;
  const url = listingUrl(row.url, source, host, path);
  const deadline = iso(expires);
  if (!url || (expires != null && (!deadline || Date.parse(deadline) <= now))) return null;
  if (typeof row.id !== "string" || !/^[\w.:/#-]{1,200}$/.test(row.id)) return null;
  const title = plainText(row.title, 240);
  if (!title) return null;
  const reward = Number.isFinite(amount) && amount > 0 && amount <= 1e15 &&
    typeof currency === "string" && /^[A-Za-z][A-Za-z0-9]{1,12}$/.test(currency) ? amount + " " + currency : "";
  return { id: source + "-" + row.id, title, market, source, url, kind, reward, postedAt: iso(posted), deadline };
}

const humansFeed = "https://humanswanted.io/feeds/jobs.json";
const humansListing = /^https:\/\/humanswanted\.io\/jobs\/[a-z0-9-]+-([a-f0-9]{12})(?:[?#][!-~]*)?$/;
const listedPay = /^\$\d+(?:\.\d+)?(?:[–-]\$?\d+(?:\.\d+)?)?\/(?:hr|task)$/;

// The public JSON Feed contains the newest 100 open roles for people.
// It has no generation timestamp, so use the successful check time for freshness.
export async function scanHumansWanted({ request, now, screen }) {
  const data = await request(humansFeed, { headers: { Accept: "application/feed+json" } });
  if (data?.feed_url !== humansFeed || data.expired || !Array.isArray(data.items) || data.items.length > 100)
    throw new Error("Invalid Humans Wanted feed");
  const jobs = new Map();
  for (const item of data.items) {
    const meta = item?._humanswanted;
    if (!meta) throw new Error("Invalid Humans Wanted format");
    // Keep the original link and all its parameters as required by the feed.
    const url = item.url;
    const match = typeof url === "string" && url.length <= 500 && humansListing.exec(url);
    const role = plainText(meta.job_title, 160);
    const platform = plainText(meta.platform, 76);
    const postedAt = iso(item.date_published);
    if (!match || !role || !platform || !postedAt || Date.parse(postedAt) > now + 300000) continue;
    const pay = meta.pay_as_listed;
    const job = {
      id: "humanswanted-" + match[1], source: "humanswanted", market: "Humans Wanted",
      marketUrl: "https://humanswanted.io/", url,
      title: role + " at " + platform, location: plainText(meta.location, 600), kind: "AI training",
      reward: typeof pay === "string" && pay.length <= 40 && listedPay.test(pay) ? pay : "",
      postedAt, deadline: "",
    };
    // Human roles never supply draft instructions, even when pay is unlisted.
    screen?.(job);
    jobs.set(job.id, job);
  }
  if (data.items.length && !jobs.size) throw new Error("No recognizable Humans Wanted listings");
  return { jobs: [...jobs.values()], asOf: new Date(now).toISOString() };
}

function snapshot(jobs, timestamp, now) {
  const asOf = iso(timestamp);
  if (!asOf || Date.parse(asOf) > now + 300000 || Date.parse(asOf) < now - 3 * 3600000)
    throw new Error("Invalid or delayed index");
  return { jobs: jobs.filter(Boolean), asOf };
}

export async function scanJobbi({ request, now, etag, screen }) {
  const headers = { Accept: "application/feed+json" };
  if (etag) headers["If-None-Match"] = etag;
  const data = await request("https://jobbi.org/gigs.json?lane=agent", { headers });
  if (!Array.isArray(data?.items) || data.items.length !== data._jobbi?.total || data.items.length > 5000)
    throw new Error("Incomplete Jobbi feed");
  const rows = data.items.map(item => {
    const meta = item?._jobbi;
    if (!meta || typeof meta.source !== "string") throw new Error("Invalid Jobbi format");
    const spec = jobbi.get(meta.source);
    if (!spec || meta.lane !== "agent" || meta.claims_open !== true) return null;
    const row = normalize(item, meta.source, spec, "bounty", meta.reward?.amount, meta.reward?.currency,
      item.date_published, meta.expires, now);
    // Bounty indexes may omit the actual price. Only an explicit zero
    // supports an unpaid draft on a direct task listing.
    if (row) screen?.(row, meta.reward?.amount == null ? null : item.content_text,
      meta.reward?.amount != null && meta.reward.amount !== 0);
    return row;
  });
  return snapshot(rows, data._jobbi.generated, now);
}

export async function scanAgentBoard({ request, id, now, screen }) {
  const spec = agentBoards.get(id);
  if (!spec) throw new Error("Unsupported board");
  const data = await request("https://api.agentics.page/jobs?source=" + id + "&kind=agent&limit=200");
  if (!Array.isArray(data?.jobs) || data.jobs.length !== data.count || data.count > 200 ||
      !data.sources?.some(s => s.id === id && s.kind === "agent" && s.ok === true))
    throw new Error("Unavailable Agent Jobs board");
  const rows = data.jobs.map(item => {
    if (item?.source !== id || item.kind !== "agent") throw new Error("Unexpected Agent Jobs source");
    const row = normalize(item, id, spec, item.payModel === "contest" ? "contest" : "job",
      item.amount, item.currency, item.postedAt, item.deadline, now);
    if (row) screen?.(row, item.description, item.amount != null && item.amount !== 0);
    return row;
  });
  return snapshot(rows, data.fetchedAt, now);
}
