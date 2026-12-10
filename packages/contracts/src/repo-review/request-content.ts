import { z } from "zod";

// What the `read-repo-review-request` tool hands the model (033 contracts/repo-reviewer.md, research RV7, RV8): the
// teacher's statement and rubric and the repository's tree and selected files. Never the student, the URL, the owner,
// the repository's name, the SHA or any date (033/FR-027).

export const RepoTreeEntryKindSchema = z.enum(["file", "dir", "symlink", "submodule"]);
export type RepoTreeEntryKind = z.infer<typeof RepoTreeEntryKindSchema>;

/** Why a file of the tree was not read (RV8). */
export const RepoSkipReasonSchema = z.enum(["EXCLUDED_PATH", "BINARY", "TOO_LARGE", "BUDGET", "TREE_LIMIT", "SYMLINK", "SUBMODULE"]);
export type RepoSkipReason = z.infer<typeof RepoSkipReasonSchema>;

export const RepoReviewRequestContentSchema = z.strictObject({
  statement: z.string(),
  criteria: z.array(
    z.strictObject({
      position: z.int().min(0),
      name: z.string(),
      description: z.string().nullable(),
      /** The criterion's value as text with two decimals ("20.00"). */
      maxPoints: z.string().regex(/^\d{1,3}\.\d{2}$/),
    }),
  ),
  tree: z.array(z.strictObject({ path: z.string(), kind: RepoTreeEntryKindSchema, size: z.int().min(0).nullable() })),
  files: z.array(z.strictObject({ path: z.string(), content: z.string() })),
  skipped: z.array(z.strictObject({ path: z.string(), reason: RepoSkipReasonSchema })),
  partial: z.boolean(),
});
export type RepoReviewRequestContent = z.infer<typeof RepoReviewRequestContentSchema>;
