-- 033 — Trabalho para casa entregue por repositório GitHub: the enum values (data-model.md).
-- PostgreSQL cannot use a value added by ALTER TYPE … ADD VALUE in the transaction that adds it ("unsafe use of new
-- value"), and the CHECKs and triggers of 20261210120100_033_repo_homework name them; so the values come first, alone.

-- The homework: a work delivered as a repository, graded by rubric criterion (research RV1).
ALTER TYPE "class_activity_type" ADD VALUE 'HOMEWORK';

-- A rubric criterion: in the bank and in the activity's snapshot (research RV2).
ALTER TYPE "work_question_type" ADD VALUE 'CRITERION';
ALTER TYPE "activity_question_type" ADD VALUE 'CRITERION';

-- Fixed for CRITERION (CHECK pair CRITERION ↔ RUBRIC): always the teacher's decision.
ALTER TYPE "work_grading_strategy" ADD VALUE 'RUBRIC';

-- What a work of the bank asks for: questions answered in the platform, or a repository (immutable).
CREATE TYPE "work_delivery_kind" AS ENUM ('QUESTIONS', 'REPOSITORY');

-- An analysis by the `repo-reviewer` agent (research RV6, RV8).
CREATE TYPE "repo_review_status" AS ENUM ('REQUESTED', 'DONE', 'UNAVAILABLE', 'FAILED');
