# Implementation Plan: Trabalho para casa entregue por repositório GitHub, com análise por IA

**Branch**: `033-repo-homework-review` | **Date**: 2026-12-10 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/033-repo-homework-review/spec.md`

## Summary

A new activity type **HOMEWORK** ("Trabalho para casa", RV1): released to every ACTIVE enrollment, with the 032 period,
individual, no attendance or 015/016/019/021/023 options. In the bank it is a `Work` with `delivery_kind = REPOSITORY`, a
statement and 1–10 rubric criteria stored as questions of the new type `CRITERION` (RV2), so the existing snapshot,
per-question grading, sum in hundredths, release and result view are reused. The student delivers a public GitHub URL:
the server checks it on GitHub and freezes branch + SHA in an append-only `repository_deliveries` row; the first delivery
creates the attempt/submission with pending criterion gradings, redeliveries add revisions until the period ends (RV3).
The teacher grades by criterion only after the end (RV4). Analyses are teacher-triggered 006 AI executions of the new
`repo-reviewer` agent (DISABLED, STANDARD with ≥ 128 k context, RV6, RV11), following the 015 work-help pattern: a
`repo_review_requests` row per analysis, one L1 tool that reads the statement, rubric and a filtered snapshot of the
repository at the frozen SHA via GitHub REST + a pure tar reader (RV5, RV7), deterministic facts recorded by the
snapshot service (RV8, RV9), output validated against the rubric with cents arithmetic and clamping in `materialize`
(RV10). The suggestion never reaches the student; "Usar sugestão" only pre-fills the teacher's form.

## Technical Context

**Language/Version**: TypeScript 7 on Node.js 24 LTS (API, contracts, web)
**Primary Dependencies**: no new dependency — NestJS + Prisma (API), native `fetch` + `node:zlib` (GitHub REST and
tarball), the 006–009 AI foundation (queue, worker, gateway, policy), Next.js 16 + React 19 + React Hook Form + TanStack
Query + shadcn/ui (web), Zod (contracts)
**Storage**: PostgreSQL 17 — two migrations `…_033_repo_homework_enums` (enum values) and `…_033_repo_homework` (columns
`works.delivery_kind`, `works.statement`, `class_activities.homework_statement`; tables `repository_deliveries`,
`repo_review_requests`; CHECKs and triggers listing ASSIGNMENT extended for HOMEWORK; permission `ia.entregas.analisar`)
**Testing**: Vitest (API unit + integration on `postgres-test` with `FakeGitHub` and the fake AI provider, security,
boundary), contracts tests, web Vitest + RTL + vitest-axe, one Playwright E2E (local) with a fake GitHub server, on-demand
`eval:repo-review` (real models, fixtures)
**Target Platform**: web (desktop and phone); API on Node (Hostinger VPS); mobile app untouched
**Project Type**: web application (monorepo `apps/api`, `apps/web`, `packages/contracts`)
**Performance Goals**: delivery check ≤ 2 GitHub calls (< 3 s p95); analysis ≤ 3 min after leaving the queue (p95);
40 deliveries analysed in ≤ 30 min with the worker's 2 concurrent executions (SC-006)
**Constraints**: `GITHUB_API_BASE_URL` (fake GitHub of the E2E) accepted only with `NODE_ENV=test`; no student code executed (static only); no repository content stored or logged; GitHub token
required only when the switch is on; 5 000 GitHub requests/hour; model input ≤ 320 KB; server clock only; existing
works, exams and exercises unchanged (SC-008)
**Scale/Scope**: classes of ~50 students (pilot 2026-11-26); ~20 API files touched (lists, views, history, grading,
release), 2 new API modules, 3 web features

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

- [x] **I. Security**: ✅ strict bodies; the URL parsed by a pure strict parser before any network call; only two fixed
  GitHub hosts contacted (no SSRF); GitHub and model responses validated by schemas; tarball size capped and parsed by a
  bounded pure reader; repository content treated as untrusted data; texts rendered as text; token only in config.
- [x] **II. RBAC**: ✅ every route lists its permission (contracts/permissions.md), new `ia.entregas.analisar` for
  TEACHER; teacher of the class subject / ACTIVE enrollment, else `404`.
- [x] **III. Server authority**: ✅ period, delivery acceptance, grading gate, analysis availability and limits use the
  injected `Clock` and DB state; SHA frozen by the server from GitHub, never sent by the browser.
- [x] **IV. Untrusted code**: ✅ the repository is never executed, installed or compiled; no `child_process`, `vm`,
  Docker or git binary (boundary test).
- [x] **V. Data integrity**: ✅ migrations only; FKs, UNIQUEs (`(submission_id, revision)`, partial one REQUESTED per
  submission), CHECKs by type and state, append-only and transition triggers, the 3-results cap trigger.
- [x] **VI. Audit & logs**: ✅ deliveries, requests and outcomes audited in their transactions (contracts/audit-events.md);
  never URL, SHA, names, summary or code; pino redaction of `repositoryUrl` and the token.
- [x] **VII. Tests**: ✅ written first per user story; pure units (URL, file selection, tar reader, suggestion validation,
  review state, min-context routing); integration, security, boundary, web a11y; `SPECS += 033`.
- [x] **VIII. Layering**: ✅ thin controllers; services own rules; pure modules for URL, selection, tar, validation and
  state; GitHub behind an injectable client; no rules in React components (web schemas and hooks).
- [x] **IX. Simplicity**: ✅ no new dependency or infra; reuses the AI queue/worker, the work-help request pattern, the
  work bank, snapshot, grading and release. One justified addition to 009 (`minContextTokens`) and one to 006
  (`requestMany`) — see Complexity Tracking.
- [x] **X. Evidence**: ✅ deliveries and commit signals are FACTs with their sources (`deliveryId`, `requestId`,
  `executionId`); partial reading is represented explicitly; "sem sugestão" where there is no evidence.
- [x] **XI. Human oversight**: ✅ the grade is always the teacher's `HUMAN_DECISION`; suggestions are `SUGGESTION`; no
  label ("fraude/cola/plágio/violação") anywhere.
- [x] **XII. Determinism first**: ✅ URL validity, repository existence, SHA, commit facts, file filtering, limits,
  clamping and sums are code; the AI only interprets the project against the rubric.
- [x] **XIII. Risk level**: ✅ agent L2 (suggestion), tool L1; nothing reaches the student; the teacher saves the grade.
- [x] **XIV–XV. AI governance**: ✅ one least-privilege tool with strict schemas, permission, timeout and ownership;
  data minimized (no student identity, URL or SHA to the model); content as untrusted envelope; evidence paths verified
  against the tree; uncertainty declared.
- [x] **XVI. Explicit states**: ✅ `repo_review_status` with trigger-checked transitions; derived queue/running/
  availability; delivery revisions instead of flags.
- [x] **XVII. Idempotency**: ✅ same URL+SHA delivery is a no-op; one REQUESTED per submission (partial UNIQUE); request
  idempotency keys derived as in 015; the worker's claim token; conditional reconcile UPDATE.
- [x] **XVIII. Safe interruption**: ✅ tool and task timeouts, execution deadline sweep → TIMED_OUT, cancellation signal
  to GitHub calls, `REPO_DELIVERY_ENABLED` and `AI_EXECUTION_INTERVAL_SECONDS=0` kill switches; a failed analysis is
  recoverable (not counted, can be re-requested).
- [x] **XIX. AI evals**: ✅ versioned golden set of synthetic repositories with reference points and injection cases;
  release gate before enabling (RV12).
- [x] **XX. Pedagogy**: ✅ commit facts only, shown to the teacher; no monitoring of the student's environment.
- [x] **XXI. Configurable domain**: ✅ no language/technology in code; expectations are the teacher's statement and
  rubric; exclusion patterns are generic.
- [x] **XXII. Personalization & accessibility**: ✅ no individual-needs data touched; accessible forms and live status.
- [x] **XXIII. Curricular traceability**: ✅ the homework may carry syllabus topics like any work; snapshot on apply; the
  AI evaluates only against the statement and rubric; no AI generation of homeworks.
- [x] **XXIV. Academic isolation**: ✅ class-subject scoping on every route and in the tool (request ↔ teacher ↔
  execution); students see only their own delivery and released result.
- [x] **XXV. Privileged provisioning**: N/A.
- [x] **XXVI. Shared contracts**: ✅ all bodies, shapes, enums and the model output in `packages/contracts`
  (`works`, `activities`, new `repo-deliveries`, `repo-review`), catalogued in `endpoints.ts`; messages only in API
  errors and web.
- [x] **Frontend stack**: ✅ DS components, React Hook Form + Zod, TanStack Query (`refetchInterval` while pending),
  `features/works`, `features/activities`, `features/student-activities`.
- [x] **Mobile stack**: N/A (no mobile change).

Post-design re-check: ✅ no violation; the two foundation additions are tracked below.

## Project Structure

### Documentation (this feature)

```text
specs/033-repo-homework-review/
├── spec.md
├── plan.md              # this file
├── research.md          # RV1–RV16
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── http-api.md
│   ├── permissions.md
│   ├── audit-events.md
│   ├── repo-reviewer.md     # agent, task, tool, prompt outline, golden set
│   ├── configuration.md
│   └── web-ui.md
├── checklists/requirements.md
└── tasks.md             # /speckit-tasks
```

### Source Code (repository root)

```text
packages/contracts/src/
├── activities/enums.ts, teacher.ts, student.ts   # HOMEWORK, CRITERION, apply body, shapes (homework, delivery, result)
├── works/enums.ts, works.ts                      # deliveryKind, statement, CRITERION questions
├── repo-deliveries/                              # NEW: RepositoryDeliveryRequest/Schema, URL limits
├── repo-review/                                  # NEW: RepoReview*, availability, batch, RepoReviewOutputSchema, request content
└── endpoints.ts

apps/api/
├── prisma/schema.prisma + migrations/…_033_repo_homework_enums/, …_033_repo_homework/
├── src/platform/config/config.schema.ts          # REPO_DELIVERY_ENABLED, GITHUB_TOKEN, GITHUB_API_TIMEOUT_MS, REPO_REVIEW_AGENT_PER_HOUR
├── src/platform/http/errors.ts                   # new codes
├── src/modules/activities/
│   ├── activity-types.ts                         # HOMEWORK entry, `delivery`
│   ├── activities.service.ts, snapshot/*         # apply HOMEWORK (statement + criteria snapshot), availability gate
│   ├── grading/*, submission/register-submission.ts   # RUBRIC → PENDING_TEACHER
│   ├── attempts-review.service.ts                # HOMEWORK_PERIOD_OPEN, delivery in the review shape
│   ├── views/student-view.ts, teacher-view.ts    # allowlists
│   └── roster.ts, activity-query.ts, status/*    # lists, counts, period
├── src/modules/works/…                           # deliveryKind, statement, CRITERION validation
├── src/modules/student-activities/…              # loader, history (029), dashboard counts, HOMEWORK view
├── src/modules/repo-deliveries/                  # NEW
│   ├── repo-url.ts (+ .spec.ts)                  # pure parser/normalizer
│   ├── github/github-client.ts, github.types.ts  # REST, allowlisted hosts, timeouts
│   ├── snapshot/select-files.ts, tar-reader.ts (+ specs), repo-snapshot.service.ts
│   ├── repository-delivery.service.ts, .controller.ts   # PUT /me/activities/:id/repository-delivery
│   └── repo-deliveries.module.ts
├── src/modules/repo-review/                      # NEW
│   ├── definitions/repo-reviewer.ts, read-repo-review-request.tool.ts, repo-review.prompt.ts, request-content.ts, request.ownership.ts
│   ├── review/materialize.ts, validate-suggestion.ts (+ spec), review-state.ts (+ spec), reconcile.ts, views.ts
│   ├── repo-review.service.ts, repo-review.controller.ts, repo-review.module.ts
│   └── repo-review.definitions.ts
├── src/modules/ai/policy/select-route.ts, definitions/types.ts, registry/ai-definitions.check.ts   # minContextTokens
├── src/modules/ai/execution/ai-executions.service.ts                                              # requestMany
├── src/modules/audit/audit-event-types.ts
├── test/helpers/fake-github.ts
├── test/integration/033-*.spec.ts, test/security/033-repo-review.spec.ts, test/repo-review-boundary.spec.ts
├── test/eval/repo-review.eval.ts + test/fixtures/evaluations/repo-review/**
└── test/traceability.spec.ts                     # SPECS += 033

apps/web/features/
├── works/…                                       # type choice, statement, rubric editor
├── activities/…                                  # apply HOMEWORK, deliveries table, delivery review, analysis panel
└── student-activities/…                          # homework page, delivery form, "Em análise", result by criterion

docs/deploy/hostinger.md, apps/api/.env.example, .claude/skills/ai-release-gate (task added)
```

**Structure Decision**: Two new API modules — `repo-deliveries` (GitHub, URL, snapshot, student delivery) and
`repo-review` (agent, requests, results) — so the student's path never imports the AI module and the AI tool reaches
GitHub only through `RepoSnapshotService`. Everything else extends existing modules.

## Complexity Tracking

| Addition | Why needed | Simpler alternative rejected because |
|----------|------------|--------------------------------------|
| `TaskDefinition.minContextTokens` + filter in `selectRoute` (009) | The spec requires long context (FR-028); tiers alone don't guarantee a window ≥ 128 k | Relying on the tier: a STANDARD model with a small window would be picked and fail on every large repository |
| `AiExecutionsService.requestMany` (006) | "Analisar todas" creates up to ~50 executions in one teacher action; the per-user minute limit (`aiExecutionsPerMinute`) would block it | Calling `request` in a loop: blocked after the minute limit, and not all-or-nothing |
| The tool's snapshot service writes `facts`/`UNAVAILABLE` on its own request row (RV8) | Commit signals and partial reading must be deterministic facts, not model output, and HTTP can't run inside `materialize`'s transaction | A pre-step before enqueueing would hold the teacher's request for N downloads; a separate worker duplicates the 006 queue |
| A new activity type instead of an ASSIGNMENT flag (RV1) | Default-deny for attendance, options, code runs, groups and answers | A flag would need a second condition in ~15 files and ~40 SQL lines; one miss opens a route on a homework |
