# Audit events: 033

Metadata carries ids, enums, counts, codes and booleans only. **Never**: repository URL, owner, repository name, branch,
SHA, statement, rubric, criterion names, summary, feedback draft, evidence paths or code (RV14).

| Event | Actor | Target | Metadata |
|-------|-------|--------|----------|
| `repository_delivery.submitted` | USER (student) | ACTIVITY_SUBMISSION | `activityId`, `attemptId`, `deliveryId`, `revision: 1` |
| `repository_delivery.replaced` | USER (student) | ACTIVITY_SUBMISSION | `activityId`, `attemptId`, `deliveryId`, `revision` |
| `repository_delivery.rate_limited` | USER (student) | — | `activityId` (own transaction) |
| `repo_review.requested` | USER (teacher) | REPO_REVIEW_REQUEST | `activityId`, `attemptId`, `submissionId`, `executionId`, `batch: boolean` |
| `repo_review.batch_requested` | USER (teacher) | CLASS_ACTIVITY | `created`, `skippedInProgress`, `skippedUpToDate`, `skippedLimit` |
| `repo_review.completed` | SYSTEM | REPO_REVIEW_REQUEST | `attemptId`, `executionId`, `criteriaCount`, `suggestedCount`, `complete`, `partial`, `clampedCount`, `evidenceDropped`, `injectionReported` |
| `repo_review.unavailable` | SYSTEM | REPO_REVIEW_REQUEST | `attemptId`, `executionId`, `reasonCode` |
| `repo_review.failed` | SYSTEM | REPO_REVIEW_REQUEST | `attemptId`, `executionId`, `errorCode` (once: by the reconcile for a FAILED/CANCELLED/TIMED_OUT execution, or by `materialize` with `ACTIVITY_CANCELLED`) |

## Changed

| Type | Metadata added |
|------|----------------|
| `work.created` | `deliveryKind` (QUESTIONS or REPOSITORY) |
| `work.edited` | `deliveryKind` |
| `activity.published` | `criteriaCount`, only for a HOMEWORK (whose `type` is HOMEWORK) |

Grading and release keep their 011/012 events. Using the suggestion has no event of its own (it is a pre-fill; the
grading save is the act). Refusals (`409`/`422`/`400`) are not audited, like the 012 refusals; rate limits are.
