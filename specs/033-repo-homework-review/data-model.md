# Data Model: Trabalho para casa por repositório GitHub, com análise por IA (033)

One migration: `apps/api/prisma/migrations/<ts>_033_repo_homework/migration.sql`. Enum values are added in their own
migration step before use (PostgreSQL: `ALTER TYPE … ADD VALUE` cannot be used in the same transaction), so the
migration is split: `<ts>_033_repo_homework_enums` then `<ts+1>_033_repo_homework`.

## Enums (changed)

| Enum | Added value | Notes |
|------|-------------|-------|
| `class_activity_type` | `HOMEWORK` | research RV1 |
| `activity_question_type` | `CRITERION` | snapshot of a rubric criterion (RV2) |
| `work_question_type` | `CRITERION` | bank criterion |
| `work_grading_strategy` | `RUBRIC` | fixed for CRITERION (CHECK pairs extended: CRITERION ↔ RUBRIC) |

New enums: `work_delivery_kind` (`QUESTIONS`, `REPOSITORY`), `repo_review_status` (`REQUESTED`, `DONE`, `UNAVAILABLE`,
`FAILED`).

## `works` (changed)

| Column | Change |
|--------|--------|
| `delivery_kind` | **new** `work_delivery_kind NOT NULL DEFAULT 'QUESTIONS'`; immutable after creation (trigger) |
| `statement` | **new** `text NULL`; required iff `REPOSITORY` (CHECK), 1–20 000 chars |

- Deferred trigger `works_delivery_kind_questions()`: a REPOSITORY work has only CRITERION questions; a QUESTIONS work
  has none. `question_count` 1–10 and Σ `value` = `total_grade` keep their existing triggers.
- `origin = 'AI_GENERATED'` ⇒ `delivery_kind = 'QUESTIONS'` (CHECK): no AI generation of homeworks (spec out of scope).

## `work_questions` (changed)

- `type = 'CRITERION'`: `statement` = criterion name (1–120, CHECK by type), `rubric` = expected (≤ 2 000, optional),
  `value` 0.01–100.00 as today; `expected_answer`, `instructions`, `starter_code`, `language_id`,
  `expected_solution`, `explanation` NULL; no alternatives or test cases (existing deferred triggers by type extended).
  Topics (`work_question_topics`) allowed as for any question.

## `class_activities` (changed)

| Column | Change |
|--------|--------|
| `type` | may be `HOMEWORK` |
| `homework_statement` | **new** `text NULL`; set iff `HOMEWORK` (CHECK); immutable (added to `class_activities_fixed_columns()`) |

CHECKs updated (each currently lists `ASSIGNMENT`):

- `type_fields_chk`: `total_grade` iff type ≠ EXERCISE (HOMEWORK included); `deadline` iff type IN (ASSIGNMENT, EXAM,
  HOMEWORK); `late_policy` iff ASSIGNMENT (HOMEWORK has none); no release on EXERCISE.
- `source_work_id` iff type IN (ASSIGNMENT, HOMEWORK); `source_subject_id` NULL iff EXERCISE.
- HOMEWORK: `execution_mode = 'NORMAL'`, `ai_help_allowance = 0`, `release_mode = 'ALL_ENROLLED'`,
  `code_execution_allowed = false`, `group_size IS NULL`, `duration_minutes`/`inactivity_limit_seconds` NULL (CHECK).
- Deferred trigger on questions: HOMEWORK ⇔ every question CRITERION; ASSIGNMENT/EXAM/EXERCISE never CRITERION.

## `class_activity_questions` (changed)

- `type = 'CRITERION'`, `grading_strategy = 'RUBRIC'`: `statement` (name), `rubric` (description), `value`; every
  answer-key column NULL. Immutable as today.
- `activity_answers`: a CRITERION question never has an answer (trigger refuses the insert).

## `activity_attempts` / `activity_submissions` (unchanged columns)

- A HOMEWORK attempt is created directly `SUBMITTED` with its submission in the first delivery's transaction (RV3);
  `late = false`, `blank_count = 0`, `submitted_by_user_id` = the student, `end_reason` NULL, `accepted_by_id` NULL.
- `activity_question_gradings`: one row per criterion, `PENDING_TEACHER` at the delivery; `DECIDED` with
  `teacher_grade` by the teacher (`HUMAN_DECISION`); `grade` = Σ final grades in hundredths (existing).

## `repository_deliveries` (new, append-only)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `submission_id` | uuid NOT NULL | FK `(submission_id, activity_id)` → `activity_submissions(id, activity_id)` |
| `activity_id` | uuid NOT NULL | |
| `student_user_id` | uuid NOT NULL | |
| `revision` | int NOT NULL | 1, 2, …; UNIQUE `(submission_id, revision)` |
| `repository_url` | text NOT NULL | normalized `https://github.com/<owner>/<repo>`, ≤ 160 (CHECK on the pattern) |
| `default_branch` | text NOT NULL | ≤ 255 |
| `commit_sha` | char(40) NOT NULL | `^[0-9a-f]{40}$` (CHECK) |
| `committed_at` | timestamptz NOT NULL | the commit's date (GitHub) |
| `delivered_at` | timestamptz NOT NULL | server clock |
| `created_at` | timestamptz NOT NULL DEFAULT now() | |

- Current delivery = `max(revision)` per submission (derived, never stored).
- Triggers: no UPDATE/DELETE (append-only); INSERT only for a HOMEWORK activity whose `deadline` is not passed is the
  service's rule (injected `Clock`), not the trigger's (no `now()` in triggers, 032 convention).
- Index `(activity_id, student_user_id)`.

## `repo_review_requests` (new)

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | the AI execution's resource id |
| `activity_id` | uuid NOT NULL | |
| `submission_id` | uuid NOT NULL | FK `(submission_id, activity_id)` |
| `delivery_id` | uuid NOT NULL | FK → `repository_deliveries(id)`: the current delivery when requested |
| `teacher_user_id` | uuid NOT NULL | who asked; the execution's workspace |
| `status` | `repo_review_status` NOT NULL DEFAULT 'REQUESTED' | |
| `ai_execution_id` | uuid NULL UNIQUE | FK → `ai_executions(id)` **`ON DELETE SET NULL`**: the 006 job `ai-records` purges finished executions after `AI_RECORD_RETENTION_DAYS`; the analysis keeps its `status`, `facts` and `result`, which never depend on the execution row (U1) |
| `requested_at` | timestamptz NOT NULL | server clock |
| `resolved_at` | timestamptz NULL | set iff status ≠ REQUESTED (CHECK) |
| `reason_code` | text NULL | set iff UNAVAILABLE/FAILED (CHECK): `REPO_NOT_FOUND`, `COMMIT_NOT_FOUND`, `ACTIVITY_CANCELLED`, `AI_*` codes |
| `facts` | jsonb NULL | written once by the snapshot service (RV8): `{ commitCount, commitCountCapped, firstCommitAt, lastCommitAt, commitsAfterEnd, singleCommit, deliveredIsHead, partial, treeEntryCount, readFileCount, readBytes, skipped: [{path, reason}] (≤ 500), treePaths: [path] (≤ 5 000) }` |
| `result` | jsonb NULL | set iff DONE (CHECK): `{ overview, structure, criteria: [{ questionId, suggestedCents | null, clamped, justification, evidence }], attention, feedbackDraft, evidenceDropped }` |
| `suggested_cents` | int NULL | set iff DONE: Σ suggested cents (computed in code) |
| `suggestion_complete` | boolean NULL | set iff DONE |

- Partial UNIQUE `(submission_id) WHERE status = 'REQUESTED'`: one analysis in progress per delivery (FR-016).
- The limit of 3 (DONE + UNAVAILABLE per submission) is checked under the submission's `FOR UPDATE`, and a trigger
  refuses a 4th such row (defense in depth).
- Transitions (trigger + pure `review/review-state.ts`): REQUESTED → DONE | UNAVAILABLE | FAILED; final states never
  change; `facts` only from NULL to a value while REQUESTED; `result` only with the transition to DONE.
- Index `(activity_id, requested_at DESC)`, `(submission_id, requested_at DESC)`.
- The transition trigger allows `ai_execution_id` to go from a value to NULL (purge) and nothing else after it is set.
- Note (outside 033): `work_help_requests.ai_execution_id` (015) is `ON DELETE RESTRICT`, which makes the `ai-records`
  purge fail once a help execution passes the retention; to be checked and fixed in its own change, not in this
  feature.

### Activity closed, released or cancelled during an analysis (spec Edge Cases)

- `materialize` locks the activity row first. CANCELLED → the request ends `FAILED` with `ACTIVITY_CANCELLED`, settle
  `REJECT`, `repo_review.failed`. CLOSED or result released → the analysis completes normally (`DONE`); it never touches
  a grading. New requests after the release keep being refused (FR-015).

### Derived (on read)

| Value | Rule |
|-------|------|
| "Em andamento" vs "Na fila" | REQUESTED + the execution's status (`QUEUED` → na fila; `RUNNING`/`WAITING_TOOL`/`VALIDATING_OUTPUT` → em andamento) |
| FAILED by reconciliation | REQUESTED whose execution ended FAILED/CANCELLED/TIMED_OUT → FAILED with the execution's code (conditional UPDATE, audited once) |
| Analyses left | 3 − count(DONE, UNAVAILABLE) for the submission |
| Analysis availability | period ended (`deadline ≤ clock.now()`), result not released, feature on, agent enabled with a usable route |
| Student status | delivered → `SUBMITTED` (web label "Em análise" for HOMEWORK) until the release; released → `GRADED` |

## Permissions (seed in the migration)

- New `ia.entregas.analisar` → role TEACHER (request and read analyses; also the tool's permission).

## Nothing stored

- No repository content, file, diff or snippet; no GitHub token; no owner/repo outside `repository_deliveries`.
