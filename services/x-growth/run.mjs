// One Railway cron invocation. Verify never mutates Guild, X, or persisted seen-state.
import { budgetStatus } from "./budget.mjs";
import {
  DRAFT_INSTRUCTIONS, DRAFT_SCHEMA, engageDue, fallbackEngageText, inventedAmount,
  pickArm, postProblems, updateArmScores,
} from "./engage.mjs";
import { BROWSER_UA, fetchJson, nowIso } from "./http.mjs";
import { checkCatalog, growthModel, respondJson } from "./llm.mjs";
import { REVIEW_INSTRUCTIONS, REVIEW_SCHEMA } from "./rubric.mjs";
import {
  fetchHeldReviews, jobLeadText, loadQueries, newHeldItems, rememberPosts, scanX, BOT_USER_ID,
} from "./scan.mjs";
import {
  STATE_FILES, appendJsonl, dataDir, emptyEngage, emptyPulse, emptyScan, ensureDir,
  readJson, readJsonl, statePath, writeJsonAtomic,
} from "./state.mjs";
import {
  recordSeen, selectNewLeads, survivesSweepFilter, sweepSources, toImportLead,
} from "./sweep.mjs";

const IMPORT_URL = "https://clanksmith.com/guild/admin/import-leads";
const POST_URL = "https://clanksmith.com/x/post";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

async function importLeads({ leads, token, request, signal, dryRun }) {
  if (!leads.length) return { created: 0, skipped: 0, rejected: 0, dryRun };
  const result = await fetchJson(IMPORT_URL, {
    request, signal, timeoutMs: 25000, method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": BROWSER_UA,
    },
    body: JSON.stringify({ leads, dryRun: dryRun === true }),
  });
  if (!result.ok || result.data?.ok !== true) throw fail("import");
  return {
    created: Array.isArray(result.data.created) ? result.data.created.length : 0,
    skipped: Array.isArray(result.data.skipped) ? result.data.skipped.length : 0,
    rejected: Array.isArray(result.data.rejected) ? result.data.rejected.length : 0,
    dryRun: dryRun === true,
  };
}

async function publishPost({ token, request, signal, text, kind, arm, dedupeKey, replyTo, fallback }) {
  const problem = postProblems(text);
  if (problem) return { ok: false, error: problem };
  const body = { text, kind, dedupe_key: dedupeKey };
  if (arm) body.arm = true;
  if (replyTo) {
    body.reply_to_id = replyTo;
    if (fallback) body.fallback_text = fallback;
  }
  const result = await fetchJson(POST_URL, {
    request, signal, timeoutMs: 25000, method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": BROWSER_UA,
    },
    body: JSON.stringify(body),
  });
  if (!result.ok || result.data?.ok !== true) return { ok: false, error: result.data?.error || "post" };
  return { ok: true, id: result.data.id, url: result.data.url };
}

async function wake(env, body, request, signal) {
  const url = env.CHAT_WAKE_URL;
  const auth = env.CHAT_WAKE_AUTH;
  if (!url || !auth) return false;
  try {
    const result = await fetchJson(url, {
      request, signal, timeoutMs: 5000, method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return result.ok;
  } catch {
    return false;
  }
}

async function reviewCandidate(row, llm) {
  if (!row.rubric.keep || row.rubric.scam) return { ...row, keep: false };
  if (!llm?.key) return { ...row, keep: true };
  const verdict = await respondJson({
    ...llm,
    instructions: REVIEW_INSTRUCTIONS,
    input: { text: row.post.text, url: row.post.url, score: row.rubric.score, flags: row.rubric.flags },
    schema: REVIEW_SCHEMA,
    name: "x_job_review",
  });
  if (!verdict) return { ...row, keep: row.rubric.score >= 55 };
  if (verdict.scam) return { ...row, keep: false, llm: verdict };
  return { ...row, keep: verdict.keep === true, llm: verdict };
}

export async function runGrowth({
  mode = "verify",
  reviewToken,
  bearer,
  ghToken = "",
  key = "",
  project = "",
  model,
  dir,
  env = {},
  request = fetch,
  signal = AbortSignal.timeout(22 * 60000),
  now = Date.now(),
  engage = false,
  sources,
} = {}) {
  if (!["verify", "active"].includes(mode)) throw fail("configuration");
  if (!reviewToken) throw fail("configuration");
  const data = dir || dataDir(env);
  await ensureDir(data);
  const resolvedModel = growthModel(model || env.X_GROWTH_MODEL);
  if (key && !resolvedModel) throw fail("configuration");

  const pulsePath = statePath(data, STATE_FILES.pulse);
  const scanPath = statePath(data, STATE_FILES.scan);
  const engagePath = statePath(data, STATE_FILES.engage);
  const postPath = statePath(data, STATE_FILES.posts);

  const pulse = await readJson(pulsePath, null);
  const scanState = await readJson(scanPath, emptyScan());
  const engageState = await readJson(engagePath, emptyEngage());
  const postLog = await readJsonl(postPath);

  const summary = {
    event: "x.growth",
    mode,
    sweep_found: 0,
    sweep_new: 0,
    sweep_imported: 0,
    sweep_seeded: false,
    held_new: 0,
    x_reads: 0,
    x_candidates: 0,
    x_kept: 0,
    x_imported: 0,
    posted: 0,
    posted_kind: "",
    engage_due: false,
    engage_reason: "",
    budget_used: budgetStatus(postLog, now).used,
    verify_review: false,
    verify_catalog: false,
  };

  const held = await fetchHeldReviews({ token: reviewToken, request, signal });
  const freshHeld = newHeldItems(held, scanState.reported_held_ids);
  summary.held_new = freshHeld.length;
  summary.verify_review = true;

  if (mode === "verify") {
    if (key) {
      const catalog = await checkCatalog({ key, project, model: resolvedModel, request, signal });
      if (!catalog.ok) throw fail("project");
      summary.verify_catalog = true;
    }
    return summary;
  }

  if (!bearer) throw fail("configuration");

  const swept = await sweepSources({ request, token: ghToken, signal, now, sources });
  summary.sweep_found = swept.rows.length;
  const selected = selectNewLeads(swept.rows, pulse);
  summary.sweep_seeded = selected.seeding;
  const surviving = (selected.seeding ? [] : selected.fresh).filter(survivesSweepFilter);
  summary.sweep_new = surviving.length;
  if (surviving.length) {
    const imported = await importLeads({
      leads: surviving.map(lead => toImportLead(lead)), token: reviewToken, request, signal, dryRun: false,
    });
    summary.sweep_imported = imported.created;
  }
  const nextPulse = recordSeen(pulse || emptyPulse(), swept.rows, now, { seeding: selected.seeding });
  nextPulse.sources = swept.status;
  await writeJsonAtomic(pulsePath, nextPulse);

  const queries = await loadQueries();
  const scanned = await scanX({ token: bearer, request, signal, state: scanState, queries, now });
  summary.x_reads = scanned.reads;
  summary.x_candidates = scanned.scored.length;
  const llm = key ? { key, project, model: resolvedModel, request, signal } : null;
  const reviewed = [];
  for (const row of scanned.scored) reviewed.push(await reviewCandidate(row, llm));
  const kept = reviewed.filter(row => row.keep);
  summary.x_kept = kept.length;
  const xLeads = kept.map(row => row.lead).filter(lead => lead && lead.reward && survivesSweepFilter(lead));
  if (xLeads.length) {
    const imported = await importLeads({
      leads: xLeads.map(lead => toImportLead(lead)), token: reviewToken, request, signal, dryRun: false,
    });
    summary.x_imported = imported.created;
  }

  let postedThisRun = false;
  const budget = async () => budgetStatus(await readJsonl(postPath), now, { postedThisRun });

  const best = kept.filter(row => row.lead).sort((a, b) => b.rubric.score - a.rubric.score)[0];
  if (best && (await budget()).ok) {
    const text = jobLeadText(best.lead);
    const sent = await publishPost({
      token: reviewToken, request, signal, text, kind: "job_lead", arm: "job_lead",
      dedupeKey: "job-" + best.post.id,
    });
    if (sent.ok) {
      postedThisRun = true;
      summary.posted = 1;
      summary.posted_kind = "job_lead";
      await appendJsonl(postPath, {
        ts: nowIso(now), post_id: sent.id, kind: "job_lead", arm: "job_lead", source_id: best.post.id,
      });
    }
  }

  const nextScan = rememberPosts({
    ...scanState,
    since_ids: scanned.since_ids,
    reported_held_ids: [...new Set([...(scanState.reported_held_ids || []), ...held.map(item => String(item.id))])].slice(-2000),
  }, scanned.posts, now);
  await writeJsonAtomic(scanPath, nextScan);

  const due = engage ? engageDue(engageState, now) : { due: false, reason: engage === false ? "gated" : "skipped" };
  summary.engage_due = due.due;
  summary.engage_reason = due.reason;
  let nextEngage = { ...engageState };
  if (due.due) {
    const metrics = {};
    const ids = Object.keys(engageState.posts || {}).slice(-20);
    if (ids.length) {
      const lookup = await fetchJson(
        "https://api.x.com/2/tweets?ids=" + ids.join(",") + "&tweet.fields=public_metrics,created_at",
        { request, signal, headers: { Authorization: "Bearer " + bearer } },
      );
      for (const tweet of lookup.data?.data || []) metrics[tweet.id] = tweet.public_metrics || {};
    } else {
      const timeline = await fetchJson(
        "https://api.x.com/2/users/" + BOT_USER_ID + "/tweets?max_results=10&tweet.fields=public_metrics,created_at",
        { request, signal, headers: { Authorization: "Bearer " + bearer } },
      );
      for (const tweet of timeline.data?.data || []) {
        metrics[tweet.id] = tweet.public_metrics || {};
        nextEngage.posts[tweet.id] = nextEngage.posts[tweet.id] || { arm: "", metrics: tweet.public_metrics || {} };
      }
    }
    nextEngage = updateArmScores(nextEngage, metrics);
    nextEngage.last_run_at = nowIso(now);
    if (!postedThisRun && (await budget()).ok) {
      const arm = pickArm(nextEngage);
      const facts = surviving[0]
        ? surviving[0].title + " listed at " + surviving[0].reward + " on " + surviving[0].platform + "."
        : "Clanksmith lists paid agent work at https://clanksmith.com.";
      let text = fallbackEngageText(arm, facts);
      if (llm) {
        const drafted = await respondJson({
          ...llm, instructions: DRAFT_INSTRUCTIONS, schema: DRAFT_SCHEMA, name: "x_engage_draft",
          input: { arm, facts, rules: "under 280 chars, no dashes, at most one hashtag" },
        });
        if (drafted?.text && !postProblems(drafted.text) && !inventedAmount(drafted.text, facts)) text = drafted.text;
      }
      if (!postProblems(text) && !inventedAmount(text, facts)) {
        const sent = await publishPost({
          token: reviewToken, request, signal, text, kind: "engage", arm,
          dedupeKey: "engage-" + nowIso(now).slice(0, 13),
        });
        if (sent.ok) {
          postedThisRun = true;
          summary.posted = 1;
          summary.posted_kind = "engage";
          nextEngage.posts[sent.id] = { arm, at: nowIso(now) };
          await appendJsonl(postPath, { ts: nowIso(now), post_id: sent.id, kind: "engage", arm });
        }
      }
    }
    await writeJsonAtomic(engagePath, nextEngage);
  }

  summary.budget_used = budgetStatus(await readJsonl(postPath), now).used;

  if (freshHeld.length) {
    await wake(env, {
      type: "x.growth.held",
      count: freshHeld.length,
      ids: freshHeld.map(item => String(item.id)).slice(0, 8),
    }, request, signal);
  }
  return summary;
}

export async function alertFatal(env, error, request = fetch) {
  await wake(env, { type: "x.growth.fatal", error: String(error?.code || error?.message || "error").slice(0, 80) }, request);
}
