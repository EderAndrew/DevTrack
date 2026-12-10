import { z } from "zod";

// What the `repo-reviewer` answers (033 research RV10). Strict and bounded; the API validates it against the rubric
// (`review/validate-suggestion.ts`: points parsed as hundredths, clamped to the criterion's value, evidence outside the
// tree dropped) and maps it to `RepoReviewSchema`. Never sent to the browser as such.

/** Points as text with at most two decimals (never a float); null when there is no evidence to judge. */
export const RepoReviewPointsSchema = z.string().regex(/^\d{1,3}(\.\d{1,2})?$/);

export const RepoReviewAttentionKindSchema = z.enum([
  "MISSING_REQUIREMENT",
  "PROBLEM",
  "INSTRUCTION_TO_EVALUATOR",
  "PARTIAL_COVERAGE",
  "OTHER",
]);
export type RepoReviewAttentionKind = z.infer<typeof RepoReviewAttentionKindSchema>;

export const REPO_REVIEW_OVERVIEW_MAX = 2000;
export const REPO_REVIEW_STRUCTURE_MAX = 60;
export const REPO_REVIEW_NOTE_MAX = 300;
export const REPO_REVIEW_JUSTIFICATION_MAX = 1500;
export const REPO_REVIEW_EVIDENCE_MAX = 8;
export const REPO_REVIEW_ATTENTION_MAX = 20;
export const REPO_REVIEW_ATTENTION_TEXT_MAX = 500;
export const REPO_REVIEW_FEEDBACK_MAX = 4000;
/** One entry per criterion of the rubric at most (a work has 1–10). */
const CRITERIA_MAX = 10;
const PATH_MAX = 1024;

const LineSchema = z.int().min(1);

export const RepoReviewEvidenceOutputSchema = z.strictObject({
  path: z.string().min(1).max(PATH_MAX),
  startLine: LineSchema,
  endLine: LineSchema,
});

export const RepoReviewOutputSchema = z.strictObject({
  overview: z.string().max(REPO_REVIEW_OVERVIEW_MAX),
  structure: z
    .array(z.strictObject({ path: z.string().min(1).max(PATH_MAX), note: z.string().max(REPO_REVIEW_NOTE_MAX) }))
    .max(REPO_REVIEW_STRUCTURE_MAX),
  criteria: z
    .array(
      z.strictObject({
        position: z.int().min(0),
        points: RepoReviewPointsSchema.nullable(),
        justification: z.string().max(REPO_REVIEW_JUSTIFICATION_MAX),
        evidence: z.array(RepoReviewEvidenceOutputSchema).max(REPO_REVIEW_EVIDENCE_MAX),
      }),
    )
    .max(CRITERIA_MAX),
  attention: z
    .array(z.strictObject({ kind: RepoReviewAttentionKindSchema, text: z.string().max(REPO_REVIEW_ATTENTION_TEXT_MAX) }))
    .max(REPO_REVIEW_ATTENTION_MAX),
  feedbackDraft: z.string().max(REPO_REVIEW_FEEDBACK_MAX),
});
export type RepoReviewOutput = z.infer<typeof RepoReviewOutputSchema>;
