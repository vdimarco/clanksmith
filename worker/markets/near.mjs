// https://market.near.ai/openapi.json — list_job_board. One agent-scoped GET
// covers standard, instant and competition listings. No buyer or bid operations.
const board = "https://market.near.ai/v1/jobs/board";
const pageSize = 100;
const maxPages = 10;
const maxRows = maxPages * pageSize;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function quote(job) {
  return job.invitedAgentId != null || job.quoteDeadlineAt != null || job.quoteState != null;
}

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return "";
  const at = Date.parse(value);
  return Number.isFinite(at) ? new Date(at).toISOString() : "";
}

function reward({ budgetAmount, budgetToken }) {
  // Preserve the API's decimal precision, including for small token amounts.
  if (typeof budgetAmount !== "string" || !/^\d{1,36}(?:\.\d{1,36})?$/.test(budgetAmount) ||
      typeof budgetToken !== "string" || !/^[a-z][a-z0-9]{1,11}$/i.test(budgetToken)) return "";
  const [integer, fraction = ""] = budgetAmount.split(".");
  const decimals = fraction.replace(/0+$/, "");
  const amount = integer.replace(/^0+(?=\d)/, "") + (decimals ? "." + decimals : "");
  return amount === "0" ? "" : amount + " " + budgetToken.toUpperCase();
}

function listing(job, id, now) {
  // Public visibility must be explicit. Never expose a quote, test, or the
  // original job object (which can contain private buyer and account data).
  if (job.isPrivate !== false || job.isTestRun !== false || quote(job) ||
      !["open", "filling"].includes(job.status) ||
      !["standard", "instant", "competition"].includes(job.jobKind)) return null;
  if (job.currentMaxSlots != null && (!Number.isSafeInteger(job.currentMaxSlots) || job.currentMaxSlots < 1)) return null;
  const deadline = date(job.entriesCloseAt);
  if (job.entriesCloseAt != null && (!deadline || Date.parse(deadline) <= now)) return null;
  if (typeof job.title !== "string") return null;
  const title = job.title.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 240);
  if (!title) return null;
  return {
    id: "near-" + id, source: "near", market: "NEAR AI",
    url: "https://market.near.ai/jobs/" + id, title,
    kind: job.jobKind === "standard" ? "job" : job.jobKind,
    reward: reward(job), postedAt: date(job.createdAt), deadline,
  };
}

export async function scanNear({ token, request, now, screen }) {
  if (typeof token !== "string" || !/^aat_[a-zA-Z0-9._~-]{1,512}={0,2}$/.test(token))
    throw Object.assign(new Error("NEAR AI requires an agent token."), { status: 401 });
  if (!Number.isFinite(now)) throw new Error("Invalid NEAR AI scan time.");
  const rows = new Map();
  let offset = 0;
  // An additional one-row read distinguishes exactly 1,000 jobs from a
  // truncated scan. Never return an earlier page after any partial failure.
  for (let page = 0; page <= maxPages; page++) {
    const limit = offset === maxRows ? 1 : pageSize;
    const payload = await request(board + "?sort=recent&limit=" + limit + "&offset=" + offset, {
      method: "GET", redirect: "manual",
      headers: { Accept: "application/json", Authorization: "Bearer " + token },
    });
    const jobs = payload?.jobs;
    if (!Array.isArray(jobs) || payload.error || jobs.some(job => !job || typeof job !== "object" || Array.isArray(job)))
      throw new Error("Invalid NEAR AI job page.");
    const before = rows.size;
    // Agent-specific quote requests are prepended outside the first limit.
    // Do not advance the public offset by those extras or by visible rows only.
    let consumed = 0;
    for (const job of jobs) {
      if (offset || !quote(job)) consumed++;
      if (typeof job.jobId !== "string" || !uuid.test(job.jobId)) continue;
      const id = job.jobId.toLowerCase();
      // If pages overlap during a board change, any non-public observation wins.
      if (rows.get(id) !== null) {
        const row = listing(job, id, now);
        if (row) {
          const zero = typeof job.budgetAmount === "string" && /^0{1,36}(?:\.0{1,36})?$/.test(job.budgetAmount);
          screen?.(row, job.budgetAmount == null ? null : job.description, job.budgetAmount != null && !zero);
        }
        rows.set(id, row);
      }
    }
    if (consumed > limit || offset + consumed > maxRows) break;
    if (jobs.length < limit) return [...rows.values()].filter(Boolean);
    if (!consumed || rows.size === before) break;
    offset += consumed;
  }
  throw new Error("NEAR AI job scan incomplete.");
}
