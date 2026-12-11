// One Durable Object for the guild queue.
// A claim has to win or lose against every other member, so the queue is one coordination point.
// GuildBook serializes mutations and commits the changed SQLite rows together.
import { DurableObject } from "cloudflare:workers";
import { StateStore } from "../state-store.mjs";
import { GuildBook, emptyBook, loadBook } from "./book.mjs";

const METHODS = new Set([
  "importWaitlist",
  "upsertJoin",
  "saveLink",
  "consumeLink",
  "claimDueSignupAlerts",
  "finishSignupAlert",
  "readSession",
  "revokeSession",
  "takeReveal",
  "rotateToken",
  "updateProfile",
  "setSampleLimit",
  "sampleJob",
  "findMemberByTokenHash",
  "findWorker",
  "acknowledgeAgentAdded",
  "takeSignupAttribution",
  "checkinMeasurement",
  "commission",
  "setWorkLimit",
  "onboardingState",
  "queueOnboardingPractice",
  "nextWork",
  "finishWork",
  "checkWork",
  "updateWorkerDraft",
  "nextDraftReview",
  "saveDraftReview",
  "claim",
  "submit",
  "review",
  "markPaid",
  "setSplit",
  "dashboard",
  "agentView",
  "adminState",
  "returnToRework",
  "repairSubmissions",
  "removeMember",
  "reinstateMember",
  "claimDueNudges",
  "consumeHoldLink",
  "finishNudge",
  "takeAnalytics",
  "saveGrade",
  "attachWriteupGrade",
  "recordKernel",
  "recordPublishIntent",
  "recordPalomarLookup",
  "claimsToRegrade",
  "autoReviewQueue",
  "applyAutoReview",
  "undoAutoReview",
  "lookupMember",
  "setPayoutWallet",
  "watchJobs",
  "closeDeadJobs",
  "reopenJob",
  "reopenDraftCloses",
  "settleStaleHolds",
]);

export class GuildDesk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const sql = this.ctx.storage.sql;
      const store = new StateStore(this.ctx.storage, emptyBook, () => loadBook(sql));
      this.book = new GuildBook(store.state, { persist: state => store.save(state) });
      await this.book.repairSubmissions({ now: Date.now() });
      await this.book.settleStaleHolds({ now: Date.now() });
      await this.book.reopenDraftCloses({ now: Date.now() });
    });
  }

  async run(method, args) {
    await this.ready;
    if (!METHODS.has(method)) throw new Error("unknown guild method");
    return this.book[method](args || {});
  }
}
