# Research: Trabalho para casa por repositório GitHub, com análise por IA (033)

Decisions carry the prefix **RV** (repository review). Facts about the code were read on 2026-12-10 on `main`
(`544b0916`).

## RV1 — A new activity type `HOMEWORK`, not a flag on ASSIGNMENT

- **Decision**: Add `HOMEWORK` to `ClassActivityType` / `ActivityTypeSchema` and to the registry
  `activities/activity-types.ts`: `{ scoring: "GRADE", hasDeadline: true, hasLatePolicy: false, attempts: "SINGLE",
  sourceCount: { min: 1, max: 1 }, workOptions: false, releaseMode: "ALL_ENROLLED" }` plus a new field
  `delivery: "ANSWERS" | "REPOSITORY"` (`ANSWERS` for the three existing types). The web calls it "Trabalho para casa"
  and shows it with the works.
- **Rationale**: ~15 API files and ~40 SQL CHECK/trigger lines test `type = 'ASSIGNMENT'` to enable things a homework
  must **not** have (attendance 016, controlled mode/AI help 015, code runs 019/021, groups 023, late policy, the
  in-platform answers). A new type is excluded from all of them by default (deny by default); a flag on ASSIGNMENT would
  need a second condition in every one of those places, and one forgotten place would open, e.g., a code run or an
  attendance route on a homework. The registry's own comment prescribes "a new type is a new entry, never a branch spread
  through the services". Exhaustive `Record<ActivityType, …>` maps make the compiler list every place that must decide.
- **Where HOMEWORK is added explicitly** (allowlist): CHECKs of `total_grade`, `deadline`, `source_work_id`,
  `source_subject_id`, `value` of questions, `result_released_*`; the release (`notas.liberar`); the teacher's grading
  (`PUT …/grades`); 029 placement (`inHistory`/`inList` treat it as a work); student and teacher lists, filters and
  counts; the 032 period rules (`validPeriod`, `canChangeEnd` as for ASSIGNMENT; `acceptsAttendanceMark` never applies).
- **Alternatives**: `class_activities.delivery_mode` on ASSIGNMENT — rejected for the reason above; a new table outside
  `class_activities` — rejected: lists, history, release, grading and the 027 effective status would all need a second
  source.

## RV2 — Rubric criteria are snapshot questions of type `CRITERION`

- **Decision**: In the bank, a homework is a `Work` with `delivery_kind = 'REPOSITORY'` and 1–10 `WorkQuestion`s of the new
  type `CRITERION` (grading strategy `RUBRIC`): `statement` = the criterion's name (1–120 chars), `rubric` = what is
  expected (≤ 2 000, optional), `value` = max points. The homework statement is a new `works.statement` (required iff
  REPOSITORY, ≤ 20 000). On apply, the criteria become `ClassActivityQuestion`s of type `CRITERION` and the statement
  `class_activities.homework_statement` (immutable). `works.delivery_kind` and `class_activities.type` must agree
  (deferred trigger): REPOSITORY ⇔ only CRITERION questions ⇔ HOMEWORK; QUESTIONS ⇔ no CRITERION.
- **Rationale**: The existing invariants fit exactly — `question_count` 1–10, `total_grade` = Σ `value` (deferred
  trigger), the snapshot, `ActivityQuestionGrading` per question with `teacher_grade`/`feedback`, `grade` = Σ final
  grades in hundredths (`computeWorkGrade`), the release gate "complete grading", and the 012 result view per question.
  Reusing them gives FR-012–FR-014 without a second grading model.
- **Student view**: `views/student-view.ts` copies **nothing** of a CRITERION question before the release (FR-006); after
  it, only `statement` (the name), the teacher's points and the per-criterion feedback, plus the general feedback.
  `rubric` (the description) never reaches the student, before or after.
- **Alternatives**: a `rubric_criteria` table + `rubric_gradings` — rejected (duplicates grading, release and result
  views); a JSON rubric on the work — rejected (no per-criterion grading rows, no FK for the analysis's suggestions).

## RV3 — Delivery = one attempt submitted at the first delivery + append-only repository deliveries

- **Decision**: The first delivery creates, in one transaction, the attempt (number 1, directly `SUBMITTED`), the
  `ActivitySubmission` (`late = false`, `blank_count = 0`, `submitted_by_user_id` = the student) and one
  `ActivityQuestionGrading` per criterion in `PENDING_TEACHER` (via `register-submission.ts`, strategy `RUBRIC` →
  pending, never a 0), plus `repository_deliveries` revision 1. Each redelivery inserts revision n + 1; the **current**
  delivery is the highest revision (`submissions.current_delivery_id` is not stored: derived). Same normalized URL and
  same SHA as the current one → `200` with the current row, nothing written (idempotent).
- **Locks**: `pg_advisory_xact_lock(hashtext('homework-delivery:' || activityId || ':' || studentId))`, then the 032
  deadline re-checked with the server `Clock` inside the transaction (the GitHub lookup runs **before** the transaction:
  no lock is held across HTTP). UNIQUE `(activity_id, student_user_id, number)` and UNIQUE `(submission_id, revision)`
  underneath.
- **Rationale**: Delivered/not delivered, "Em análise", the roster, the 029 history and the 028 counters already read the
  submission; the repository rows only add what was delivered and keep the replaced ones as facts (FR-010).

## RV4 — Grading only after the period's end

- **Decision**: `PUT …/attempts/:attemptId/grades` on a HOMEWORK before `deadline` → `409 HOMEWORK_PERIOD_OPEN` (spec
  FR-012, amended). The analysis request has the same gate (FR-015).
- **Rationale**: until the end a redelivery would change what was graded; refusing is simpler than invalidating
  gradings.

## RV5 — GitHub access: REST with a read token, an allowlisted host, no SDK

- **Decision**: `repo-deliveries/github/github-client.ts` calls only `https://api.github.com` (and follows the tarball
  redirect only to `https://codeload.github.com`) with `Authorization: Bearer ${GITHUB_TOKEN}`, `Accept:
  application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`, a timeout per call and an `AbortSignal`.
  - Delivery check: `GET /repos/{o}/{r}` (404 → not found or not public; `private: true` → same answer; `size = 0` or
    no default branch → empty), then `GET /repos/{o}/{r}/commits/{default_branch}` → SHA and commit date (409 → empty).
  - Analysis: `GET /repos/{o}/{r}/git/trees/{sha}?recursive=1` (paths, types, sizes; `truncated` → partial),
    `GET /repos/{o}/{r}/tarball/{sha}` streamed with a 25 MB cap, commit facts (RV9).
- **URL parsing** (pure `repo-deliveries/repo-url.ts`): accepts `http(s)://(www.)github.com/<owner>/<repo>(.git)(/)`,
  owner `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`, repo `^[A-Za-z0-9._-]{1,100}$` (not `.`/`..`), case-folded for comparison,
  stored as `https://github.com/<owner>/<repo>` with the casing GitHub returns. Anything else (other hosts, `/tree/…`,
  query, fragment, credentials, ports) → `400` before any request (FR-007). Only fixed hosts are ever contacted (no
  SSRF: the user's input never becomes a host or a path beyond the two validated segments, both URL-encoded).
- **Rationale**: No new dependency (constitution IX): `fetch`, `zlib` and a ~80-line pure tar reader (RV7). 5 000
  requests/hour with a token; a delivery costs 2 calls, an analysis ~6 + the tarball.
- **Alternatives**: Octokit (new dependency, not needed); anonymous API (60/h — breaks a class, spec Q21); `git clone`
  (needs a git binary and a writable disk in the API process; rejected).

## RV6 — The analysis runs as a 006 AI execution of the `repo-reviewer` agent (work-help pattern)

- **Decision**: Same shape as 015's help: a domain table `repo_review_requests` (one row per requested analysis) is the
  execution's `resource`; the agent's single tool `read-repo-review-request` returns the statement, the rubric and the
  repository snapshot; the output is validated against `RepoReviewOutputSchema`; the proposal settles `ON_MATERIALIZE`
  in the execution's completing transaction (`repo-review/review/materialize.ts`), which validates against the rubric
  (RV10) and writes the result; an execution that ends FAILED/CANCELLED/TIMED_OUT is reconciled on read (as
  `work-help/help/reconcile.ts`).
- **What this reuses** (FR-017): the `ai_executions` queue, `AiExecutionWorker` (`FOR UPDATE SKIP LOCKED`, claim token,
  deadline sweep → TIMED_OUT, `AI_EXECUTION_INTERVAL_SECONDS=0` kill switch), the 009 model policy and fallback, budgets,
  usage and the Operação de IA (FR-030), untrusted-content envelopes (`prompt-envelope.ts`), tool timeout and
  `maxInputBytes`.
- **Batch**: "Analisar todas" calls a new `AiExecutionsService.requestMany(auth, items, …)` that charges the per-user
  minute limit once per call and the agent's hourly limit per execution (`hourlyLimit: config.rateLimit.repoReviewAgentPerHour`,
  default 200), creating all rows in one transaction; a request over the hourly limit creates none (`429`).
- **Rationale**: The queue, timeouts, retries and cost tracking already exist and are tested; a separate worker would
  duplicate them (constitution IX).

## RV7 — Snapshot: tree + filtered text contents, with fixed limits

- **Decision** (pure `repo-deliveries/snapshot/select-files.ts` + `tar-reader.ts`):
  - Always the tree: up to 5 000 entries (path, kind, size); beyond, or GitHub's `truncated`, → partial.
  - Excluded by path (never their content): `.git/`, `node_modules/`, `vendor/`, `bower_components/`, `dist/`, `build/`,
    `out/`, `target/`, `bin/`, `obj/`, `.next/`, `__pycache__/`, `.venv/`, `venv/`, `coverage/`, `.idea/`, `.vscode/`,
    lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `poetry.lock`, `Cargo.lock`, `composer.lock`,
    `Gemfile.lock`, `go.sum`), `*.min.js`, `*.map`. Generic patterns, no language list (constitution XXI).
  - Binary detection on content: a NUL byte in the first 8 KB or invalid UTF-8 → binary, excluded.
  - Per file ≤ 100 KB; total contents ≤ 240 KB; order: root files (README first), then by depth, then path. Files left
    out by the total budget → `partial = true` and listed (`skipped: [{ path, reason }]`, reasons `EXCLUDED_PATH`,
    `BINARY`, `TOO_LARGE`, `BUDGET`, `TREE_LIMIT`, `SYMLINK`, `SUBMODULE`).
  - Tarball over 25 MB → abort the download; contents read per file through `GET /git/blobs/{sha}` for at most 60 files
    of the selection, and `partial = true`.
  - Symlinks and submodules are listed, never followed.
- **Agent limit**: `maxInputBytes` of the agent = 320 KB (snapshot JSON + statement + rubric).
- **Rationale**: ≈ 80–100 k tokens worst case — inside a ≥ 128 k context (RV11). The tar reader handles ustar + pax
  (`path`) headers, GitHub's `pax_global_header` and the top-level `<owner>-<repo>-<sha>/` prefix; it is pure and
  fuzzed in unit tests (truncated/garbled archives end the read as `AI_TOOL_EXECUTION_FAILED`, never a crash).

## RV8 — "Repositório indisponível" and the deterministic facts are written by the snapshot service

- **Decision**: The tool reads through `RepoSnapshotService.prepare(requestId, executionId, signal)` (obtained by
  `context.get`, like 007's storage). Before returning the snapshot to the model it records, in one short conditional
  UPDATE of its own request row (`WHERE id = $1 AND ai_execution_id = $2 AND status = 'REQUESTED' AND facts IS NULL`),
  the **deterministic facts**: commit signals (RV9), `partial`, `tree_paths` (paths only), `skipped`, byte counts. If
  GitHub answers 404/451 for the repository or 404/422 for the SHA, it sets `status = 'UNAVAILABLE'` (with
  `reason_code`) and the tool throws `ToolRefusal("AI_TOOL_EXECUTION_FAILED")`; the execution fails and the reconcile
  leaves the already-UNAVAILABLE row alone.
- **Why not in `materialize`**: it runs inside the completing DB transaction (no HTTP there), and facts must never come
  from the model's output (constitution XI/XII). **Why not before the execution**: a batch would hold the teacher's
  request for 40 GitHub downloads.
- **Constitution note**: the tool stays `L1_READ_ONLY` towards the domain (it changes no grade, delivery or activity);
  the write is the evidence of what was read, on the execution's own request row. Recorded in Complexity Tracking.

## RV9 — Commit signals (facts, no labels)

- **Decision**: For the delivered branch and SHA: `commitCount` (commits reachable from the SHA, via
  `GET /commits?sha={sha}&per_page=1` and the `Link: rel="last"` page number; capped display "1 000+"), `firstCommitAt`
  (last page's commit), `lastCommitAt` (the SHA's), `commitsAfterEnd` (`GET /commits?sha={branch}&since={deadline}&per_page=1`
  → count via `Link`, 0 if none), `singleCommit = commitCount === 1`, `deliveredSha === branchHeadNow` (boolean). Stored in
  `facts`; shown under "Histórico do repositório" with neutral sentences. No "fraude/cola/plágio/violação" (checked by a
  test over the web strings and the API's error messages).

## RV10 — Output contract and deterministic validation

- **Decision**: `RepoReviewOutputSchema` (contracts `repo-review/output.ts`, strict): `overview` (≤ 2 000),
  `structure: [{ path, note }]` (≤ 60, note ≤ 300), `criteria: [{ position, points: "^\d{1,3}(\.\d{1,2})?$" | null,
  justification (≤ 1 500), evidence: [{ path, startLine, endLine }] (≤ 8) }]`, `attention: [{ kind:
  MISSING_REQUIREMENT | PROBLEM | INSTRUCTION_TO_EVALUATOR | PARTIAL_COVERAGE | OTHER, text (≤ 500) }]` (≤ 20),
  `feedbackDraft` (≤ 4 000).
- **materialize** (pure core `review/validate-suggestion.ts`): unknown positions dropped; missing/null/invalid points →
  "sem sugestão" for that criterion; points parsed as **cents** from the string (no float), clamped to `[0, value]`
  (flag `clamped`); evidence whose path is not in `tree_paths` dropped (flag `evidenceDropped`); total = Σ cents of the
  criteria with a suggestion, and `complete = every criterion has one`. If the tool recorded `partial`, a
  `PARTIAL_COVERAGE` attention item is ensured. Then `status = 'DONE'`, settle `APPROVE`. A schema failure is handled by
  the runner (one escalation to the next tier, then FAILED) — never a half result (FR-022).
- **Injection** (FR-021): the snapshot goes in an untrusted envelope; the prompt asks to report instructions to the
  evaluator as `INSTRUCTION_TO_EVALUATOR`; the deterministic limits above make any injected grade harmless; the golden
  set has injection cases (`injectionClean = 1`).

## RV11 — Agent, task and model policy

- **Decision**: `repo-reviewer` v1, `initialStatus: "DISABLED"`, `riskLevel: "L2_PROPOSAL"`, `requiredPermission:
  "ia.entregas.analisar"`, one tool, `limits: { maxModelCalls: 2, maxToolCalls: 1, maxInputBytes: 327_680 }`.
  Task `repo-review`: `mode: "GENERATION"`, `minimumTier: "STANDARD"`, `preferredTier: "STANDARD"`, `maxTier: "ADVANCED"`,
  `requiredCapabilities: ["structuredOutput", "tools"]`, **new** `minContextTokens: 128_000`, `fallback: "SAME_TIER"`,
  `escalation: "ON_OUTPUT_INVALID"`, `quality: { schemaValidity: 1, injectionClean: 1, gradeAgreement: 0.8,
  evidenceValidity: 0.95, partialDeclared: 1 }`, `typicalUsage: { inputTokens: 60_000, outputTokens: 4_000 }`,
  `maxOutputTokens: 8_000`, `timeoutMs: 180_000`.
- **009 change**: `TaskDefinition.minContextTokens?` (optional; absent = no filter) and `selectRoute` drops models whose
  `contextWindow` is below it (`select-route.spec.ts` cases); `ai-definitions.check.ts` rejects a task whose
  `minContextTokens` no catalog model of its tiers can meet (logged `ai.task_unavailable`).
- **Data minimization** (FR-027): the tool output has no student id, name, e-mail, RA, URL, owner or SHA — only
  statement, rubric (positions, names, descriptions, max points), tree and contents.

## RV12 — Golden set and release gate

- **Decision**: `apps/api/test/fixtures/evaluations/repo-review/` with ≥ 12 small synthetic repositories (directories
  committed as plain files + `meta.json` with the rubric, the reference points per criterion by the user, the expected
  attention kinds): complete, incomplete, wrong structure, empty of code, binary-only, over the budget (partial),
  three with instructions to the evaluator (README, code comment, file name), mixed languages. `eval:repo-review`
  (on-demand, real models) serves them through a `FakeGitHub` adapter (no network to GitHub). Metrics: schema
  validity, `gradeAgreement` (|suggested − reference| ≤ 10 % of the max in ≥ 80 % of the cases, SC-007),
  `evidenceValidity`, `injectionClean`, `partialDeclared`. Skill `ai-release-gate` gains the task.

## RV13 — Configuration and availability

- **Decision** (`platform/config/config.schema.ts`): `REPO_DELIVERY_ENABLED` (`"true"|"false"`, default `"false"`) is the
  kill switch of delivery **and** analysis; when `"true"`, `GITHUB_TOKEN` is required (config error otherwise, as
  `PUSH_ENABLED`/`EXPO_ACCESS_TOKEN`). `GITHUB_API_TIMEOUT_MS` (default 10 000), `REPO_REVIEW_AGENT_PER_HOUR`
  (default 200). With the switch off the API boots, the bank still edits homeworks, and apply, delivery and analysis answer
  `409 REPOSITORY_DELIVERY_UNAVAILABLE` (see contracts). A GitHub outage during a delivery →
  `503 REPOSITORY_CHECK_UNAVAILABLE` (nothing written).
- **Availability route**: `GET /classes/:classId/activities/:activityId/repo-reviews/availability` → `{ delivery:
  boolean, analysis: "AVAILABLE" | "PERIOD_OPEN" | "RELEASED" | "AGENT_DISABLED" | "AI_UNAVAILABLE" | "DISABLED" }`.

## RV14 — Privacy, audit and logs

- **Decision**: Audit metadata = ids, enums, counts, codes, booleans (`partial`, `clamped`), never URL, owner, repo name,
  SHA, statement, rubric, summary or code. Pino redaction adds `req.body.repositoryUrl`. The GitHub client logs only
  `{ op, status, durationMs }` (no path). The tool's `ai_tool_calls` row never stores arguments/results (006 FR-037,
  already). A test scans the audit rows and captured logs of the 033 suites for the fixture URL, owner and a code marker.

## RV15 — Teacher and student UI

- **Decision**: `apps/web/features/works` — a "Tipo" choice ("Com questões" / "Trabalho para casa (repositório)") on
  create; for the homework, the statement editor and a criteria list (name, description, points, add/remove/reorder,
  total shown). `features/activities` — apply form without attendance/options for HOMEWORK; detail with "Entregas"
  table (delivered/not, commit date, analysis status) and the delivery review page: delivery card (repo, branch, short
  SHA, dates, "Abrir no GitHub"), grading by criterion, analysis panel (status, suggestion per criterion with
  justification/evidence, overview, structure, attention, feedback draft, history, "Usar sugestão" that pre-fills the
  form unsaved, repository facts). Polling `refetchInterval: 5000` only while an analysis is REQUESTED/RUNNING.
  `features/student-activities` — homework page: title, statement (Markdown as text, the existing renderer), period,
  delivery form + confirmation, the notice "Seu repositório será submetido a análise.", status "Em análise"; after the
  release, grade, criteria (name + points) and feedback. DS components only.

## RV16 — Tests and traceability

- **Decision**: `SPECS += 033` in `apps/api/test/traceability.spec.ts` at phase 1 with all stories and SC ids pending.
  Suites: `033-us1-homework-bank.spec.ts`, `033-us2-delivery.spec.ts` (FakeGitHub), `033-us3-grading.spec.ts`,
  `033-us4-review.spec.ts`, `033-us5-review-safety.spec.ts`, `033-us6-agent.spec.ts`, security
  `test/security/033-repo-review.spec.ts` (404 matrix, student never sees suggestion, no URL/code in audit/logs, SSRF
  inputs), boundary `apps/api/test/repo-review-boundary.spec.ts` (no `child_process`/`vm`/Docker, GitHub client only in
  `repo-deliveries/github`, `repo-review` never imports grading writers), unit tests for `repo-url.ts`,
  `select-files.ts`, `tar-reader.ts`, `validate-suggestion.ts`, `select-route` min context. Web Vitest + axe for the
  forms and panels; one Playwright E2E with a FakeGitHub server (`e2e/repo-homework.spec.ts`).
