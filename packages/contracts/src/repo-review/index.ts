import { z } from "zod";
import { IsoDateTimeSchema, UuidSchema } from "../common/primitives.js";
import { GradeOutputSchema } from "../works/grade.js";
import { RepoReviewAttentionKindSchema } from "./output.js";
import { RepoSkipReasonSchema } from "./request-content.js";

export * from "./output.js";
export * from "./request-content.js";

// The teacher's AI analyses of homework deliveries (033 contracts/http-api.md § Analyses, research RV6). A suggestion
// for the teacher only: no shape here ever reaches the student (033/FR-006, FR-014).

/** At most 3 analyses that ended with a result (DONE or UNAVAILABLE) per delivered submission (033/FR-016). */
export const REPO_REVIEW_MAX_RESULTS = 3;

/** The stored state (`repo_review_requests.status`). */
export const RepoReviewStatusSchema = z.enum(["REQUESTED", "DONE", "UNAVAILABLE", "FAILED"]);
export type RepoReviewStatus = z.infer<typeof RepoReviewStatusSchema>;

/** On the wire a REQUESTED analysis reads as its execution's QUEUED or RUNNING (derived on read). */
export const RepoReviewViewStatusSchema = z.enum(["QUEUED", "RUNNING", "DONE", "UNAVAILABLE", "FAILED"]);
export type RepoReviewViewStatus = z.infer<typeof RepoReviewViewStatusSchema>;

/** `GET …/repo-reviews/availability`. */
export const RepoReviewAvailabilitySchema = z.strictObject({
  delivery: z.boolean(),
  analysis: z.enum(["AVAILABLE", "PERIOD_OPEN", "RELEASED", "AGENT_DISABLED", "AI_UNAVAILABLE", "DISABLED"]),
});
export type RepoReviewAvailability = z.infer<typeof RepoReviewAvailabilitySchema>;

/** `POST …/attempts/:attemptId/repo-reviews` and `POST …/repo-reviews` ("Analisar todas"). */
export const RepoReviewRequestBodySchema = z.strictObject({ idempotencyKey: UuidSchema });
export type RepoReviewRequestBody = z.infer<typeof RepoReviewRequestBodySchema>;

const AnalysesLeftSchema = z.int().min(0).max(REPO_REVIEW_MAX_RESULTS);

/** The latest analysis of one submission (the request's answer and the activity's list, polled every 5 s). */
export const RepoReviewSummarySchema = z.strictObject({
  attemptId: UuidSchema,
  requestId: UuidSchema,
  status: RepoReviewViewStatusSchema,
  analysesLeft: AnalysesLeftSchema,
  requestedAt: IsoDateTimeSchema,
  resolvedAt: IsoDateTimeSchema.nullable(),
});
export type RepoReviewSummary = z.infer<typeof RepoReviewSummarySchema>;

export const RepoReviewListSchema = z.strictObject({ items: z.array(RepoReviewSummarySchema) });
export type RepoReviewList = z.infer<typeof RepoReviewListSchema>;

const CountSchema = z.int().min(0);

/** "Analisar todas": what was created and why the rest was skipped. */
export const RepoReviewBulkResultSchema = z.strictObject({
  created: CountSchema,
  skipped: z.strictObject({ inProgress: CountSchema, upToDate: CountSchema, limitReached: CountSchema }),
});
export type RepoReviewBulkResult = z.infer<typeof RepoReviewBulkResultSchema>;

/** The row of the roster (`GET …/attempts`): the latest analysis of the attempt, or null. */
export const RosterRepoReviewSchema = z.strictObject({ status: RepoReviewViewStatusSchema, analysesLeft: AnalysesLeftSchema });
export type RosterRepoReview = z.infer<typeof RosterRepoReviewSchema>;

/** The commit signals and coverage recorded by the snapshot (research RV8, RV9): facts, never labels. */
export const RepoReviewFactsSchema = z.strictObject({
  commitCount: CountSchema,
  commitCountCapped: z.boolean(),
  firstCommitAt: IsoDateTimeSchema.nullable(),
  lastCommitAt: IsoDateTimeSchema.nullable(),
  commitsAfterEnd: CountSchema,
  singleCommit: z.boolean(),
  deliveredIsHead: z.boolean(),
  partial: z.boolean(),
  readFileCount: CountSchema,
  skipped: z.array(z.strictObject({ path: z.string(), reason: RepoSkipReasonSchema })),
});
export type RepoReviewFacts = z.infer<typeof RepoReviewFactsSchema>;

export const RepoReviewResultSchema = z.strictObject({
  overview: z.string(),
  structure: z.array(z.strictObject({ path: z.string(), note: z.string() })),
  criteria: z.array(
    z.strictObject({
      questionId: UuidSchema,
      position: z.int().min(0),
      name: z.string(),
      /** Null: no suggestion for this criterion. */
      suggestedPoints: GradeOutputSchema.nullable(),
      value: GradeOutputSchema,
      /** The model's points were outside 0…value and were limited to it. */
      clamped: z.boolean(),
      justification: z.string(),
      /** `url` = `${repositoryUrl}/blob/${commitSha}/${path}#L{start}-L{end}`, built by the server. */
      evidence: z.array(z.strictObject({ path: z.string(), startLine: z.int().min(1), endLine: z.int().min(1), url: z.string() })),
    }),
  ),
  /** Σ of the criteria with a suggestion. */
  suggestedGrade: GradeOutputSchema,
  /** Every criterion has a suggestion. */
  complete: z.boolean(),
  attention: z.array(z.strictObject({ kind: RepoReviewAttentionKindSchema, text: z.string() })),
  feedbackDraft: z.string(),
});
export type RepoReviewResult = z.infer<typeof RepoReviewResultSchema>;

/** One analysis of a submission (`GET …/attempts/:attemptId/repo-reviews`, newest first). */
export const RepoReviewSchema = z.strictObject({
  id: UuidSchema,
  status: RepoReviewViewStatusSchema,
  requestedAt: IsoDateTimeSchema,
  resolvedAt: IsoDateTimeSchema.nullable(),
  /** `REPO_NOT_FOUND`, `COMMIT_NOT_FOUND`, `ACTIVITY_CANCELLED` or an `AI_*` code of 006; null otherwise. */
  reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/).nullable(),
  deliveryRevision: z.int().min(1),
  facts: RepoReviewFactsSchema.nullable(),
  result: RepoReviewResultSchema.nullable(),
});
export type RepoReview = z.infer<typeof RepoReviewSchema>;

export const RepoReviewHistorySchema = z.strictObject({ items: z.array(RepoReviewSchema) });
export type RepoReviewHistory = z.infer<typeof RepoReviewHistorySchema>;
