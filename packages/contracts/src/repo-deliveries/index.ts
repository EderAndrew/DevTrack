import { z } from "zod";
import { IsoDateTimeSchema } from "../common/primitives.js";

// The student's repository delivery of a homework (033 contracts/http-api.md, research RV3–RV5). The URL is checked and
// normalized on the server (`repo-url.ts`); the body here only bounds it. The student sees the short commit; the
// teacher, the whole SHA and a link to browse it.

/** The longest address the body takes, before the server's format check (`400 REPOSITORY_URL_INVALID`). */
export const REPOSITORY_URL_INPUT_MAX = 300;

/** `PUT /me/activities/:activityId/repository-delivery`: only the address; never a SHA, branch, time or student. */
export const RepositoryDeliveryRequestSchema = z.strictObject({
  repositoryUrl: z.string().max(REPOSITORY_URL_INPUT_MAX),
});
export type RepositoryDeliveryRequest = z.infer<typeof RepositoryDeliveryRequestSchema>;

const RevisionSchema = z.int().min(1);
const ShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

/** The current delivery as its student sees it (033/FR-009): the commit by its first 7 characters. */
export const RepositoryDeliverySchema = z.strictObject({
  repositoryUrl: z.string(),
  defaultBranch: z.string(),
  commitShortSha: z.string().regex(/^[0-9a-f]{7}$/),
  committedAt: IsoDateTimeSchema,
  deliveredAt: IsoDateTimeSchema,
  revision: RevisionSchema,
});
export type RepositoryDelivery = z.infer<typeof RepositoryDeliverySchema>;

/** The current delivery for the teacher (033/FR-012); `browseUrl` = `${repositoryUrl}/tree/${commitSha}`, built by the server. */
export const TeacherRepositoryDeliverySchema = z.strictObject({
  repositoryUrl: z.string(),
  defaultBranch: z.string(),
  commitSha: ShaSchema,
  committedAt: IsoDateTimeSchema,
  deliveredAt: IsoDateTimeSchema,
  revision: RevisionSchema,
  browseUrl: z.string(),
});
export type TeacherRepositoryDelivery = z.infer<typeof TeacherRepositoryDeliverySchema>;

/** An earlier delivery of the same submission (033/FR-010), newest first. */
export const PreviousRepositoryDeliverySchema = z.strictObject({
  revision: RevisionSchema,
  repositoryUrl: z.string(),
  commitSha: ShaSchema,
  committedAt: IsoDateTimeSchema,
  deliveredAt: IsoDateTimeSchema,
});
export type PreviousRepositoryDelivery = z.infer<typeof PreviousRepositoryDeliverySchema>;
