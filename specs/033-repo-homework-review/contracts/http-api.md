# HTTP API: 033

Schemas live in `packages/contracts`: `works` (bank), `activities` (apply, teacher and student shapes), new
`repo-deliveries` (student delivery) and new `repo-review` (requests, results, model output). Every route is catalogued
in `endpoints.ts`. Unsafe methods need `Origin` + `Content-Type: application/json` as always.

## Bank (`works`, changed)

### `POST /works`, `PUT /works/:workId`

- New `deliveryKind: "QUESTIONS" | "REPOSITORY"` (create only; default `QUESTIONS`; on update must equal the stored one,
  else `409 WORK_DELIVERY_KIND_FIXED`).
- `REPOSITORY`: `statement` (1–20 000, required), `questions` = 1–10 items `{ type: "CRITERION", statement (name, 1–120),
  rubric (≤ 2 000, optional), value (0.01–100.00, string with ≤ 2 decimals as today) }`, `totalGrade` = Σ `value`
  (existing rule). Any other question type, alternatives, test cases or answer-key fields → `400`.
- `QUESTIONS`: as today; a `CRITERION` question or `statement` → `400`.
- Shapes `WorkSummary`/`WorkDetail` gain `deliveryKind`, and `statement` (detail, REPOSITORY).
- `POST /works/generation-requests` (011 AI): unchanged, always QUESTIONS.

## Apply (`activities`, changed)

### `POST /classes/:classId/activities` — new variant `HOMEWORK`

```jsonc
{ "source": { "type": "HOMEWORK", "workId": "uuid" }, "title": "…", "instructions": "…|null",
  "publishAt": "ISO|null", "deadline": "ISO", "idempotencyKey": "uuid", "acknowledgeOutOfScope": false }
```

Like the other three bodies, the variant is chosen by `source.type` (`CreateHomeworkActivityRequestSchema`, a member
of `CreateActivityRequestSchema`); the scope check (`POST …/scope-check`) takes the same `source`.

- Strict: `executionMode`, `aiHelpAllowance`, `codeExecution`, `groupSize`, `latePolicy`, `durationMinutes`,
  `inactivityLimitSeconds`, `releaseMode` → `400`.
- The work must be the teacher's, APPROVED, of the class's subject and `deliveryKind = REPOSITORY` (else `422
  WORK_NOT_HOMEWORK`); an `ASSIGNMENT` body with a REPOSITORY work → `422 WORK_IS_HOMEWORK`.
- 032 period rules (`422 INVALID_SCHEDULE`).
- Repository delivery off (RV13) → `409 REPOSITORY_DELIVERY_UNAVAILABLE`, nothing created.
- `PATCH`: title, instructions, `publishAt` (scheduled), `deadline` as an ASSIGNMENT (032); nothing else.

### Teacher shapes

- `TeacherActivitySummary`/detail: `type` may be `HOMEWORK`; detail gains `homework: { statement, criteria: [{ id,
  position, name, description, value }] }` and the summary `deliveredCount`. Both are present only on a HOMEWORK and
  absent on the other types, so their shapes read exactly as before (SC-008, the 023 `groupSize` pattern); the same
  holds for every HOMEWORK field below (`delivery`, `review`, `repositoryDelivery`, `previousDeliveries`,
  `homeworkStatement`, `homeworkResult`).
- Roster/attempt list (`GET …/attempts` existing list of the activity): HOMEWORK rows carry `delivery: { revision,
  deliveredAt, committedAt } | null` and `review: { status: "QUEUED" | "RUNNING" | "DONE" | "UNAVAILABLE" | "FAILED",
  analysesLeft } | null` (latest request).

### `GET /classes/:classId/activities/:activityId/attempts/:attemptId` (existing review)

For HOMEWORK adds `repositoryDelivery: { repositoryUrl, defaultBranch, commitSha, committedAt, deliveredAt, revision,
browseUrl }` (`browseUrl` = `${repositoryUrl}/tree/${commitSha}`, built by the server) and `previousDeliveries:
[{ revision, commitSha, committedAt, deliveredAt, repositoryUrl }]`. The questions are the criteria (`type:
"CRITERION"`, name, description, value) with their gradings as today.

### `PUT /classes/:classId/activities/:activityId/attempts/:attemptId/grades` (existing)

- HOMEWORK before `deadline` → `409 HOMEWORK_PERIOD_OPEN`. After: per criterion `teacherGrade` 0…value (2 decimals) and
  `feedback`, plus `generalFeedback`, as for open answers today.

## Student delivery (`repo-deliveries`, new)

### `PUT /me/activities/:activityId/repository-delivery`

`@RequirePermissions("atividades.proprias.responder")`. Body (strict): `{ "repositoryUrl": "string ≤ 300" }`.

| Case | Answer |
|------|--------|
| Not a HOMEWORK of an ACTIVE enrollment, scheduled, cancelled, closed, other class | `404` (`student_access.denied` as 012) |
| URL not in the accepted format | `400 REPOSITORY_URL_INVALID` (no GitHub call) |
| Feature off | `409 REPOSITORY_DELIVERY_UNAVAILABLE` |
| `deadline` passed (checked before and inside the transaction) | `409 DEADLINE_PASSED` |
| Repository missing or private | `422 REPOSITORY_NOT_FOUND` (same body for both) |
| Repository without commits | `422 REPOSITORY_EMPTY` |
| GitHub error/timeout/rate limit | `503 REPOSITORY_CHECK_UNAVAILABLE` (nothing written) |
| Same normalized URL and SHA as the current delivery | `200`, current delivery, nothing written |
| Accepted | `200` `RepositoryDeliverySchema` |

`RepositoryDeliverySchema` (student): `{ repositoryUrl, defaultBranch, commitShortSha (7), committedAt, deliveredAt,
revision }`. Rate limit: 10 deliveries per student per minute (`429`, audited `repository_delivery.rate_limited`).

### Student activity shape (`GET /me/activities/:id`, changed)

HOMEWORK: `{ type: "HOMEWORK", title, instructions, homeworkStatement, publishAt, deadline, status, delivery:
RepositoryDelivery | null, homeworkResult }`, with `questions: []` and `result: null` (the 012 `result` keeps its
per-question shape for the other types). Before the release: no criterion, no rubric, no points, no grade, no analysis
field of any kind (allowlist in `views/student-view.ts`). After the release (`notas.proprias.visualizar`):
`homeworkResult: { grade, totalGrade, criteria: [{ name, points, value, feedback }], generalFeedback }`
(`StudentHomeworkResultSchema`).

## Analyses (`repo-review`, new)

All under `/classes/:classId/activities/:activityId`, `@RequirePermissions("ia.entregas.analisar")`, the teacher of the
class subject (else `404`), HOMEWORK only (else `404`).

### `GET …/repo-reviews/availability`

`{ delivery: boolean, analysis: "AVAILABLE" | "PERIOD_OPEN" | "RELEASED" | "AGENT_DISABLED" | "AI_UNAVAILABLE" |
"DISABLED" }`.

### `POST …/attempts/:attemptId/repo-reviews`

Body `{ "idempotencyKey": "uuid" }`.

| Case | Answer |
|------|--------|
| No delivery for the attempt | `404` |
| Period not ended | `409 HOMEWORK_PERIOD_OPEN` |
| Result released | `409 RESULT_ALREADY_RELEASED` |
| 3 analyses with a result already | `409 REPO_REVIEW_LIMIT_REACHED` |
| Agent disabled / no route / feature off | `409 AI_AGENT_DISABLED` / `409 AI_UNAVAILABLE` / `409 REPOSITORY_DELIVERY_UNAVAILABLE` |
| One already REQUESTED for this submission | `200` with it (no new execution) |
| Rate limits (006 per user, agent per hour) | `429` with `Retry-After` |
| Created | `201` `RepoReviewSummarySchema` |

### `POST …/repo-reviews` ("Analisar todas")

Body `{ "idempotencyKey": "uuid" }`. Same gates as above at the activity level. Creates one request for each delivered
submission that has no REQUESTED request, no DONE request for its current delivery and fewer than 3 results. Answer
`200 { created: n, skipped: { inProgress, upToDate, limitReached } }`. All-or-nothing on the hourly limit (`429`).

### `GET …/repo-reviews`

Latest request per delivered submission: `[{ attemptId, requestId, status, analysesLeft, requestedAt, resolvedAt }]`
(the web polls it every 5 s while any is QUEUED/RUNNING).

### `GET …/attempts/:attemptId/repo-reviews`

Newest first: `RepoReviewSchema[]` = `{ id, status, requestedAt, resolvedAt, reasonCode (`REPO_NOT_FOUND` | `COMMIT_NOT_FOUND` | `ACTIVITY_CANCELLED` | an
`AI_*` error code of 006 | null), deliveryRevision, facts:
{ commitCount, commitCountCapped, firstCommitAt, lastCommitAt, commitsAfterEnd, singleCommit, deliveredIsHead, partial,
readFileCount, skipped: [{ path, reason }] } | null, result: { overview, structure: [{ path, note }], criteria:
[{ questionId, position, name, suggestedPoints: string | null, value, clamped, justification, evidence: [{ path,
startLine, endLine, url }] }], suggestedGrade: string, complete, attention: [{ kind, text }], feedbackDraft } | null }`.
`evidence.url` = `${repositoryUrl}/blob/${commitSha}/${path}#L{start}-L{end}` (server-built, path URL-encoded).
Reading reconciles failed executions first (RV6).

## Model output (`repo-review/output.ts`)

`RepoReviewOutputSchema` as research RV10; never on the wire to the browser as such (the API maps it to
`RepoReviewSchema`).

## Errors (new codes, `platform/http/errors.ts`)

`REPOSITORY_URL_INVALID` 400, `REPOSITORY_NOT_FOUND` 422, `REPOSITORY_EMPTY` 422, `REPOSITORY_CHECK_UNAVAILABLE` 503,
`REPOSITORY_DELIVERY_UNAVAILABLE` 409, `HOMEWORK_PERIOD_OPEN` 409, `REPO_REVIEW_LIMIT_REACHED` 409, `WORK_NOT_HOMEWORK`
422, `WORK_IS_HOMEWORK` 422, `WORK_DELIVERY_KIND_FIXED` 409. Messages in Portuguese in the API errors table; none names
the repository.
