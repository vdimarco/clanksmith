// One Durable Object for the guild queue.
// A claim has to win or lose against every other member, so the queue is one coordination point.
// GuildBook serializes mutations and commits the changed SQLite rows together.
import { DurableObject } from "cloudflare:workers";
import { buildGuildJobs, sweepAutoReview } from "../guild.mjs";
import { runNexusBatch } from "./nexus-queue.mjs";
import { AiUsage } from "../ai-usage.mjs";
import { StateStore } from "../state-store.mjs";
import { GuildBook, emptyBook, loadBook } from "./book.mjs";

const METHODS = new Set([
  "importWaitlist",
  "upsertJoin",
  "saveLink",
  "finishHandoff",
  "trackSetup",
  "consumeLink",
  "recordSignupLead",
  "recordSignupStep",
  "recordLanding",
  "verificationHealth",
  "leaseConversions",
  "finishConversion",
  "claimDueSignupAlerts",
  "finishSignupAlert",
  "readSession",
  "revokeSession",
  "takeReveal",
  "issueDoctorToken",
  "saveConnectorCode",
  "redeemConnectorCode",
  "removeConnector",
  "rotateToken",
  "updateProfile",
  "setSampleLimit",
  "sampleJob",
  "findMemberByTokenHash",
  "readMemberByTokenHash",
  "readSessionMember",
  "doctorStatus",
  "doctorWebStatus",
  "doctorIdleCheck",
  "doctorControl",
  "doctorRetryNow",
  "doctorStart",
  "doctorWorkspace",
  "setMemberCapacity",
  "recordHeartbeat",
  "findWorker",
  "acknowledgeAgentAdded",
  "takeSignupAttribution",
  "checkinMeasurement",
  "commission",
  "setPrizeProject",
  "setWorkLimit",
  "setNudges",
  "onboardingState",
  "queueOnboardingPractice",
  "approveDoctorPractice",
  "startDoctorPractice",
  "doctorWorkerStatus",
  "nextWork",
  "finishWork",
  "declineWork",
  "checkWork",
  "updateWorkerDraft",
  "nextDraftReview",
  "saveDraftReview",
  "claim",
  "noteServe",
  "submit",
  "recordUpstreamLink",
  "review",
  "markPaid",
  "recordPayoutOutcome",
  "claimDuePayoutNotes",
  "finishPayoutNote",
  "setSplit",
  "dueSoon",
  "dashboard",
  "dashboardActivity",
  "workerOverview",
  "feedPlan",
  "coordinateFeed",
  "enqueueNexus",
  "nexusStatus",
  "pastCalls",
  "agentView",
  "adminState",
  "signupRoster",
  "returnToRework",
  "repairSubmissions",
  "removeMember",
  "reinstateMember",
  "claimDueNudges",
  "consumeHoldLink",
  "finishNudge",
  "leaseAnalytics",
  "finishAnalytics",
  "saveGrade",
  "attachWriteupGrade",
  "recordKernel",
  "listProximityPending",
  "recordProximityVerdict",
  "recordPublishIntent",
  "recordPalomarLookup",
  "claimsToRegrade",
  "leaseAutoRegrade",
  "hourlyReview",
  "autoReviewQueue",
  "applyAutoReview",
  "undoAutoReview",
  "lookupMember",
  "setPayoutWallet",
  "watchJobs",
  "closeDeadJobs",
  "reopenJob",
  "clearFailureHold",
  "clearPaidDraftPause",
  "reopenDraftCloses",
  "settleStaleHolds",
]);

export class GuildDesk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.usage = new AiUsage(ctx.storage.sql);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const sql = this.ctx.storage.sql;
      const store = new StateStore(this.ctx.storage, emptyBook, () => loadBook(sql));
      this.book = new GuildBook(store.state, { persist: state => store.save(state) });
      await this.book.repairSubmissions({ now: Date.now() });
      await this.book.settleStaleHolds({ now: Date.now() });
      await this.book.reopenDraftCloses({ now: Date.now() });
    });
    // Finish startup before contacting a grader. The scheduled sweep also retries
    // pending work if this instance stops before its background review completes.
    ctx.waitUntil(this.ready.then(async () => {
      if (!this.book.reviewCandidates({ resubmissionsOnly: true, limit: 1 }).length) return;
      await sweepAutoReview({ ...env, GUILD_BOOK: this.book, AI_USAGE: this.usage }, { resubmissionsOnly: true });
    }));
  }

  async alarm() {
    await this.ready;
    await runNexusBatch(this.book, { ...this.env, AI_USAGE: this.usage }, at => this.ctx.storage.setAlarm(at));
  }

  recordAiUsage(row) {
    this.usage.recordAiUsage(row);
  }

  aiUsage() {
    return this.usage.aiUsage();
  }

  // The catalog comes from KV and the job inbox. It does not read or change the book.
  catalog() {
    return buildGuildJobs(this.env);
  }

  async run(method, args) {
    await this.ready;
    if (!METHODS.has(method)) throw new Error("unknown guild method");
    const result = await this.book[method](args || {});
    if (method === "enqueueNexus" && (result.queued || result.running)) {
      await this.ctx.storage.setAlarm(Date.now() + 100);
    }
    return result;
  }
}
