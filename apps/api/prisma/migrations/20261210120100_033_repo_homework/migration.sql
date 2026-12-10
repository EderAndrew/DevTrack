-- 033 — Trabalho para casa entregue por repositório GitHub, com análise por IA (data-model.md, research RV1–RV8).
-- The enum values come from 20261210120000_033_repo_homework_enums. A homework is a work of the bank with
-- `delivery_kind = 'REPOSITORY'`, a statement and 1–10 rubric criteria (questions of type CRITERION); applied, it is a
-- class activity of type HOMEWORK whose criteria are snapshot questions. HOMEWORK is a new type, so every rule that
-- tests `type = 'ASSIGNMENT'` (attendance, controlled mode, AI help, code runs, groups, late policy) leaves it out by
-- default (RV1); only the rules below name it.

-- ── works: what the work asks for, and the homework's statement ────────────────────────────────────────────────────

ALTER TABLE "works"
  ADD COLUMN "delivery_kind" "work_delivery_kind" NOT NULL DEFAULT 'QUESTIONS',
  ADD COLUMN "statement" TEXT;

ALTER TABLE "works"
  ADD CONSTRAINT "works_statement_chk" CHECK (
    ("delivery_kind" = 'REPOSITORY') = ("statement" IS NOT NULL)
    AND ("statement" IS NULL OR char_length("statement") BETWEEN 1 AND 20000)
  ),
  -- No AI generation of homeworks (spec, out of scope).
  ADD CONSTRAINT "works_delivery_kind_origin_chk" CHECK ("origin" <> 'AI_GENERATED' OR "delivery_kind" = 'QUESTIONS');

-- The origin and the delivery kind never change.
CREATE OR REPLACE FUNCTION "works_origin_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."origin" IS DISTINCT FROM OLD."origin" THEN
    RAISE EXCEPTION 'work origin is immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."delivery_kind" IS DISTINCT FROM OLD."delivery_kind" THEN
    RAISE EXCEPTION 'work delivery kind is immutable'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The deferred check of a work (011) also checks its kind: a REPOSITORY work has only CRITERION questions, a QUESTIONS
-- work none.
CREATE OR REPLACE FUNCTION "works_valid"() RETURNS trigger AS $$
DECLARE
  target UUID;
  work_row RECORD;
  total INTEGER;
  max_position INTEGER;
  value_sum NUMERIC;
  topic_count INTEGER;
  criteria INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'works' THEN
    target := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    target := OLD."work_id";
  ELSE
    target := NEW."work_id";
  END IF;

  SELECT "question_count", "total_grade", "syllabus_revision_id", "delivery_kind" INTO work_row FROM "works" WHERE "id" = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*), max("position"), coalesce(sum("value"), 0), count(*) FILTER (WHERE "type" = 'CRITERION')
    INTO total, max_position, value_sum, criteria
    FROM "work_questions" WHERE "work_id" = target;
  IF total <> work_row."question_count" OR max_position IS DISTINCT FROM total - 1 THEN
    RAISE EXCEPTION 'work % needs % questions at contiguous positions, has %', target, work_row."question_count", total
      USING ERRCODE = 'check_violation';
  END IF;
  IF value_sum <> work_row."total_grade" THEN
    RAISE EXCEPTION 'the question values of work % add up to %, not %', target, value_sum, work_row."total_grade"
      USING ERRCODE = 'check_violation';
  END IF;
  IF (work_row."delivery_kind" = 'REPOSITORY' AND criteria <> total)
     OR (work_row."delivery_kind" = 'QUESTIONS' AND criteria > 0) THEN
    RAISE EXCEPTION 'work % of kind % has % criteria among % questions', target, work_row."delivery_kind", criteria, total
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT count(*) INTO topic_count FROM "work_topics" WHERE "work_id" = target;
  IF topic_count > 10 OR (topic_count > 0) <> (work_row."syllabus_revision_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'work % needs 0 to 10 topics, with a revision iff it has one', target
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- ── work_questions / exam_questions: the criterion ─────────────────────────────────────────────────────────────────

ALTER TABLE "work_questions"
  DROP CONSTRAINT "work_questions_grading_strategy_chk",
  ADD CONSTRAINT "work_questions_grading_strategy_chk" CHECK (
    ("type" = 'MULTIPLE_CHOICE') = ("grading_strategy" = 'EXACT_MATCH')
    AND ("type" = 'CODE') = ("grading_strategy" = 'TEST_CASES')
    AND ("type" = 'OPEN_ANSWER') = ("grading_strategy" = 'AI_REVIEW')
    AND ("type" = 'CRITERION') = ("grading_strategy" = 'RUBRIC')
  ),
  DROP CONSTRAINT "work_questions_open_answer_chk",
  ADD CONSTRAINT "work_questions_open_answer_chk" CHECK (
    ("type" = 'OPEN_ANSWER') = ("expected_answer" IS NOT NULL)
    AND ("rubric" IS NULL OR "type" IN ('OPEN_ANSWER', 'CRITERION'))
  ),
  -- The criterion: its name (1–120), what is expected (≤ 2 000, optional), its points; nothing of an answer key.
  ADD CONSTRAINT "work_questions_criterion_chk" CHECK (
    "type" <> 'CRITERION'
    OR (char_length("statement") <= 120 AND ("rubric" IS NULL OR char_length("rubric") <= 2000) AND "explanation" IS NULL)
  );

-- An exam (018) never has a criterion.
ALTER TABLE "exam_questions"
  ADD CONSTRAINT "exam_questions_no_criterion_chk" CHECK ("type" <> 'CRITERION' AND "grading_strategy" <> 'RUBRIC');

-- ── class_activities: the HOMEWORK type ────────────────────────────────────────────────────────────────────────────

ALTER TABLE "class_activities" ADD COLUMN "homework_statement" TEXT;

ALTER TABLE "class_activities"
  DROP CONSTRAINT "class_activities_type_fields_chk",
  ADD CONSTRAINT "class_activities_type_fields_chk" CHECK (
    ("type" <> 'EXERCISE') = ("total_grade" IS NOT NULL)
    AND ("type" IN ('ASSIGNMENT', 'EXAM', 'HOMEWORK')) = ("deadline" IS NOT NULL)
    AND ("type" = 'ASSIGNMENT') = ("late_policy" IS NOT NULL)
    AND ("type" <> 'EXERCISE' OR "result_released_at" IS NULL)
  ),
  DROP CONSTRAINT "class_activities_source_chk",
  ADD CONSTRAINT "class_activities_source_chk" CHECK (
    ("type" IN ('ASSIGNMENT', 'HOMEWORK')) = ("source_work_id" IS NOT NULL)
    AND ("type" = 'EXAM') = ("source_exam_id" IS NOT NULL)
    AND ("type" <> 'EXERCISE') = ("source_subject_id" IS NOT NULL)
  ),
  -- The homework's statement (snapshot of the work's) and its fixed options: no controlled mode, AI help, attendance,
  -- code runs, group or exam timing (RV1; most are already refused by the ASSIGNMENT-only CHECKs, said again here).
  ADD CONSTRAINT "class_activities_homework_chk" CHECK (
    ("type" = 'HOMEWORK') = ("homework_statement" IS NOT NULL)
    AND ("homework_statement" IS NULL OR char_length("homework_statement") BETWEEN 1 AND 20000)
    AND (
      "type" <> 'HOMEWORK'
      OR ("execution_mode" = 'NORMAL' AND "ai_help_allowance" = 0 AND "release_mode" = 'ALL_ENROLLED'
          AND NOT "code_execution_allowed" AND "group_size" IS NULL
          AND "duration_minutes" IS NULL AND "inactivity_limit_seconds" IS NULL)
    )
  );

-- The homework's statement joins the immutable columns of an activity.
CREATE OR REPLACE FUNCTION "class_activities_fixed_columns"() RETURNS trigger AS $$
BEGIN
  IF NEW."class_id" IS DISTINCT FROM OLD."class_id"
     OR NEW."teacher_id" IS DISTINCT FROM OLD."teacher_id"
     OR NEW."type" IS DISTINCT FROM OLD."type"
     OR NEW."total_grade" IS DISTINCT FROM OLD."total_grade"
     OR NEW."question_count" IS DISTINCT FROM OLD."question_count"
     OR NEW."source_work_id" IS DISTINCT FROM OLD."source_work_id"
     OR NEW."source_exam_id" IS DISTINCT FROM OLD."source_exam_id"
     OR NEW."duration_minutes" IS DISTINCT FROM OLD."duration_minutes"
     OR NEW."inactivity_limit_seconds" IS DISTINCT FROM OLD."inactivity_limit_seconds"
     OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
     OR NEW."release_mode" IS DISTINCT FROM OLD."release_mode"
     OR NEW."homework_statement" IS DISTINCT FROM OLD."homework_statement" THEN
    RAISE EXCEPTION 'the class, type, grade, source, exam timing, release mode and homework statement of activity % are immutable', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW."execution_mode" IS DISTINCT FROM OLD."execution_mode"
      OR NEW."ai_help_allowance" IS DISTINCT FROM OLD."ai_help_allowance")
     AND EXISTS (SELECT 1 FROM "activity_attempts" WHERE "activity_id" = OLD."id") THEN
    RAISE EXCEPTION 'the mode and AI help of activity % are fixed once a student started', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."type" = 'EXAM' AND NEW."deadline" < OLD."deadline"
     AND EXISTS (SELECT 1 FROM "activity_attempts" WHERE "activity_id" = OLD."id") THEN
    RAISE EXCEPTION 'the end of exam % only moves later once a student started', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."status" = 'CANCELLED' AND NEW."status" <> 'CANCELLED'
     OR OLD."status" = 'CLOSED' AND NEW."status" = 'ACTIVE' THEN
    RAISE EXCEPTION 'activity % cannot go from % to %', OLD."id", OLD."status", NEW."status"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- The deferred check of an activity's snapshot (012) knows the homework: its criteria carry values that add up to the
-- grade, and HOMEWORK ⇔ every question is a CRITERION ⇔ the source work is REPOSITORY.
CREATE OR REPLACE FUNCTION "class_activities_valid"() RETURNS trigger AS $$
DECLARE
  target UUID;
  activity_row RECORD;
  total INTEGER;
  max_position INTEGER;
  value_sum NUMERIC;
  misplaced INTEGER;
  criteria INTEGER;
  source_kind "work_delivery_kind";
BEGIN
  IF TG_TABLE_NAME = 'class_activities' THEN
    target := NEW."id";
  ELSE
    target := NEW."activity_id";
  END IF;

  SELECT "type", "question_count", "total_grade", "source_work_id" INTO activity_row FROM "class_activities" WHERE "id" = target;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT count(*), max("position"), coalesce(sum("value"), 0), count(*) FILTER (WHERE "type" = 'CRITERION')
    INTO total, max_position, value_sum, criteria
    FROM "class_activity_questions" WHERE "activity_id" = target;
  IF total <> activity_row."question_count" OR max_position IS DISTINCT FROM total - 1 THEN
    RAISE EXCEPTION 'activity % needs % questions at contiguous positions, has %', target, activity_row."question_count", total
      USING ERRCODE = 'check_violation';
  END IF;

  IF (activity_row."type" = 'HOMEWORK') <> (criteria = total) OR (activity_row."type" <> 'HOMEWORK' AND criteria > 0) THEN
    RAISE EXCEPTION 'activity % of type % has % criteria among % questions', target, activity_row."type", criteria, total
      USING ERRCODE = 'check_violation';
  END IF;
  IF activity_row."source_work_id" IS NOT NULL THEN
    SELECT "delivery_kind" INTO source_kind FROM "works" WHERE "id" = activity_row."source_work_id";
    IF (activity_row."type" = 'HOMEWORK') <> (source_kind = 'REPOSITORY') THEN
      RAISE EXCEPTION 'activity % of type % cannot come from a work of kind %', target, activity_row."type", source_kind
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF activity_row."type" IN ('ASSIGNMENT', 'EXAM', 'HOMEWORK') THEN
    SELECT count(*) INTO misplaced FROM "class_activity_questions"
      WHERE "activity_id" = target
        AND ("value" IS NULL OR "difficulty" IS NOT NULL OR "points" IS NOT NULL OR "source_exercise_id" IS NOT NULL
             OR ("exam_difficulty" IS NULL) = (activity_row."type" = 'EXAM'));
    IF misplaced > 0 THEN
      RAISE EXCEPTION 'the questions of % % need a value and no difficulty, points or exercise, with an exam difficulty iff EXAM',
        lower(activity_row."type"::text), target
        USING ERRCODE = 'check_violation';
    END IF;
    IF value_sum <> activity_row."total_grade" THEN
      RAISE EXCEPTION 'the question values of activity % add up to %, not %', target, value_sum, activity_row."total_grade"
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT count(*) INTO misplaced FROM "class_activity_questions"
      WHERE "activity_id" = target
        AND ("value" IS NOT NULL OR "difficulty" IS NULL OR "points" IS NULL OR "source_exercise_id" IS NULL
             OR "exam_difficulty" IS NOT NULL);
    IF misplaced > 0 THEN
      RAISE EXCEPTION 'the questions of exercise activity % need an exercise, its difficulty and points, and no value', target
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- ── class_activity_questions / activity_answers: the snapshot of a criterion ───────────────────────────────────────

ALTER TABLE "class_activity_questions"
  DROP CONSTRAINT "class_activity_questions_grading_strategy_chk",
  ADD CONSTRAINT "class_activity_questions_grading_strategy_chk" CHECK (
    ("type" = 'MULTIPLE_CHOICE') = ("grading_strategy" = 'EXACT_MATCH')
    AND ("type" = 'CODE') = ("grading_strategy" = 'TEST_CASES')
    AND ("type" = 'OPEN_ANSWER') = ("grading_strategy" = 'AI_REVIEW')
    AND ("type" = 'CRITERION') = ("grading_strategy" = 'RUBRIC')
  ),
  DROP CONSTRAINT "class_activity_questions_open_answer_chk",
  ADD CONSTRAINT "class_activity_questions_open_answer_chk" CHECK (
    ("type" = 'OPEN_ANSWER') = ("expected_answer" IS NOT NULL)
    AND ("rubric" IS NULL OR "type" IN ('OPEN_ANSWER', 'CRITERION'))
  ),
  ADD CONSTRAINT "class_activity_questions_criterion_chk" CHECK (
    "type" <> 'CRITERION'
    OR (char_length("statement") <= 120 AND ("rubric" IS NULL OR char_length("rubric") <= 2000) AND "explanation" IS NULL)
  );

-- A criterion is never answered in the platform: the delivery is the repository.
ALTER TABLE "activity_answers"
  DROP CONSTRAINT "activity_answers_shape_chk",
  ADD CONSTRAINT "activity_answers_shape_chk" CHECK (
    CASE "question_type"
      WHEN 'OPEN_ANSWER' THEN "text" IS NOT NULL AND "alternative_id" IS NULL AND "source" IS NULL
      WHEN 'MULTIPLE_CHOICE' THEN "text" IS NULL AND "source" IS NULL
      WHEN 'CODE' THEN "source" IS NOT NULL AND "text" IS NULL AND "alternative_id" IS NULL
      WHEN 'CRITERION' THEN FALSE
      ELSE NULL
    END
  );

-- ── repository_deliveries: what the student delivered, append-only (research RV3) ─────────────────────────────────

CREATE TABLE "repository_deliveries" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "submission_id" UUID NOT NULL,
  "activity_id" UUID NOT NULL,
  "student_user_id" UUID NOT NULL,
  "revision" INTEGER NOT NULL,
  "repository_url" TEXT NOT NULL,
  "default_branch" TEXT NOT NULL,
  "commit_sha" CHAR(40) NOT NULL,
  "committed_at" TIMESTAMPTZ(6) NOT NULL,
  "delivered_at" TIMESTAMPTZ(6) NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "repository_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repository_deliveries_revision_chk" CHECK ("revision" >= 1),
  -- The normalized URL of repo-url.ts (RV5): only github.com, an owner and a repository.
  CONSTRAINT "repository_deliveries_url_chk" CHECK (
    char_length("repository_url") <= 160
    AND "repository_url" ~ '^https://github\.com/[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9._-]{1,100}$'
    AND "repository_url" !~ '/\.{1,2}$'
  ),
  CONSTRAINT "repository_deliveries_branch_chk" CHECK (char_length("default_branch") BETWEEN 1 AND 255),
  CONSTRAINT "repository_deliveries_sha_chk" CHECK ("commit_sha" ~ '^[0-9a-f]{40}$'),
  CONSTRAINT "repository_deliveries_submission_fkey" FOREIGN KEY ("submission_id", "activity_id")
    REFERENCES "activity_submissions"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "repository_deliveries_submission_id_revision_key" ON "repository_deliveries"("submission_id", "revision");
-- Target of the analyses' composite FK: the analysed delivery is one of the submission's.
CREATE UNIQUE INDEX "repository_deliveries_id_submission_id_key" ON "repository_deliveries"("id", "submission_id");
CREATE INDEX "repository_deliveries_activity_id_student_user_id_idx" ON "repository_deliveries"("activity_id", "student_user_id");

-- A delivery is a fact: never changed or removed.
CREATE FUNCTION "repository_deliveries_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'repository delivery % is a fact: it cannot be % ', OLD."id", lower(TG_OP)
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "repository_deliveries_append_only"
  BEFORE UPDATE OR DELETE ON "repository_deliveries"
  FOR EACH ROW EXECUTE FUNCTION "repository_deliveries_append_only"();

-- Only a HOMEWORK's submission, of the same student, with the next revision. The deadline is the service's rule (the
-- injected Clock, 032 convention: no now() in triggers).
CREATE FUNCTION "repository_deliveries_insert_valid"() RETURNS trigger AS $$
DECLARE
  submission RECORD;
  last_revision INTEGER;
BEGIN
  SELECT s."student_user_id", a."type" INTO submission
    FROM "activity_submissions" s JOIN "class_activities" a ON a."id" = s."activity_id"
    WHERE s."id" = NEW."submission_id" AND s."activity_id" = NEW."activity_id";
  IF NOT FOUND OR submission."type" <> 'HOMEWORK' OR submission."student_user_id" <> NEW."student_user_id" THEN
    RAISE EXCEPTION 'repository delivery: submission % is not a homework submission of student %', NEW."submission_id", NEW."student_user_id"
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max("revision"), 0) INTO last_revision FROM "repository_deliveries" WHERE "submission_id" = NEW."submission_id";
  IF NEW."revision" <> last_revision + 1 THEN
    RAISE EXCEPTION 'repository delivery % of submission % must be %', NEW."revision", NEW."submission_id", last_revision + 1
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "repository_deliveries_insert_valid"
  BEFORE INSERT ON "repository_deliveries"
  FOR EACH ROW EXECUTE FUNCTION "repository_deliveries_insert_valid"();

-- ── repo_review_requests: one analysis by the `repo-reviewer` agent (research RV6, RV8) ────────────────────────────

CREATE TABLE "repo_review_requests" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "activity_id" UUID NOT NULL,
  "submission_id" UUID NOT NULL,
  "delivery_id" UUID NOT NULL,
  "teacher_user_id" UUID NOT NULL,
  "status" "repo_review_status" NOT NULL DEFAULT 'REQUESTED',
  "ai_execution_id" UUID,
  "requested_at" TIMESTAMPTZ(6) NOT NULL,
  "resolved_at" TIMESTAMPTZ(6),
  "reason_code" TEXT,
  "facts" JSONB,
  "result" JSONB,
  "suggested_cents" INTEGER,
  "suggestion_complete" BOOLEAN,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "repo_review_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repo_review_requests_resolved_chk" CHECK (("status" = 'REQUESTED') = ("resolved_at" IS NULL)),
  CONSTRAINT "repo_review_requests_reason_chk" CHECK (
    ("status" IN ('UNAVAILABLE', 'FAILED')) = ("reason_code" IS NOT NULL)
    AND ("reason_code" IS NULL OR "reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$')
  ),
  CONSTRAINT "repo_review_requests_result_chk" CHECK (
    ("status" = 'DONE') = ("result" IS NOT NULL)
    AND ("status" = 'DONE') = ("suggested_cents" IS NOT NULL)
    AND ("status" = 'DONE') = ("suggestion_complete" IS NOT NULL)
    AND ("suggested_cents" IS NULL OR "suggested_cents" BETWEEN 0 AND 10000)
  ),
  CONSTRAINT "repo_review_requests_json_chk" CHECK (
    ("facts" IS NULL OR jsonb_typeof("facts") = 'object') AND ("result" IS NULL OR jsonb_typeof("result") = 'object')
  ),
  CONSTRAINT "repo_review_requests_submission_fkey" FOREIGN KEY ("submission_id", "activity_id")
    REFERENCES "activity_submissions"("id", "activity_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repo_review_requests_delivery_fkey" FOREIGN KEY ("delivery_id", "submission_id")
    REFERENCES "repository_deliveries"("id", "submission_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "repo_review_requests_teacher_user_id_fkey" FOREIGN KEY ("teacher_user_id")
    REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  -- The 006 job `ai-records` purges finished executions; the analysis keeps its status, facts and result (U1).
  CONSTRAINT "repo_review_requests_ai_execution_id_fkey" FOREIGN KEY ("ai_execution_id")
    REFERENCES "ai_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "repo_review_requests_ai_execution_id_key" ON "repo_review_requests"("ai_execution_id");
-- One analysis in progress per delivery (FR-016).
CREATE UNIQUE INDEX "repo_review_requests_one_requested_key" ON "repo_review_requests"("submission_id") WHERE "status" = 'REQUESTED';
CREATE INDEX "repo_review_requests_activity_id_requested_at_idx" ON "repo_review_requests"("activity_id", "requested_at" DESC);
CREATE INDEX "repo_review_requests_submission_id_requested_at_idx" ON "repo_review_requests"("submission_id", "requested_at" DESC);

-- The life of an analysis: born REQUESTED with nothing read; REQUESTED → DONE | UNAVAILABLE | FAILED; a final state
-- never changes, except the purge of its execution (value → NULL); `facts` only from NULL to a value while REQUESTED;
-- the execution only from NULL to a value while REQUESTED; the request's keys never change; at most 3 results
-- (DONE + UNAVAILABLE) per submission (the service checks it under the submission's lock first); never deleted.
CREATE FUNCTION "repo_review_requests_guard"() RETURNS trigger AS $$
DECLARE
  results INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'analysis % cannot be deleted', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'REQUESTED' OR NEW."facts" IS NOT NULL THEN
      RAISE EXCEPTION 'an analysis is born REQUESTED with no facts'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."activity_id" IS DISTINCT FROM OLD."activity_id"
     OR NEW."submission_id" IS DISTINCT FROM OLD."submission_id"
     OR NEW."delivery_id" IS DISTINCT FROM OLD."delivery_id"
     OR NEW."teacher_user_id" IS DISTINCT FROM OLD."teacher_user_id"
     OR NEW."requested_at" IS DISTINCT FROM OLD."requested_at"
     OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'the keys of analysis % are immutable', OLD."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."ai_execution_id" IS DISTINCT FROM OLD."ai_execution_id"
     AND NEW."ai_execution_id" IS NOT NULL
     AND NOT (OLD."ai_execution_id" IS NULL AND OLD."status" = 'REQUESTED') THEN
    RAISE EXCEPTION 'the execution of analysis % is set once, while requested', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" <> 'REQUESTED' THEN
    IF NEW."status" IS DISTINCT FROM OLD."status"
       OR NEW."resolved_at" IS DISTINCT FROM OLD."resolved_at"
       OR NEW."reason_code" IS DISTINCT FROM OLD."reason_code"
       OR NEW."facts" IS DISTINCT FROM OLD."facts"
       OR NEW."result" IS DISTINCT FROM OLD."result"
       OR NEW."suggested_cents" IS DISTINCT FROM OLD."suggested_cents"
       OR NEW."suggestion_complete" IS DISTINCT FROM OLD."suggestion_complete" THEN
      RAISE EXCEPTION 'analysis % is % and final', OLD."id", OLD."status"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."facts" IS NOT NULL AND NEW."facts" IS DISTINCT FROM OLD."facts" THEN
    RAISE EXCEPTION 'the facts of analysis % are written once', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."status" IN ('DONE', 'UNAVAILABLE') THEN
    SELECT count(*) INTO results FROM "repo_review_requests"
      WHERE "submission_id" = OLD."submission_id" AND "id" <> OLD."id" AND "status" IN ('DONE', 'UNAVAILABLE');
    IF results >= 3 THEN
      RAISE EXCEPTION 'submission % already has 3 analyses with a result', OLD."submission_id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "repo_review_requests_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "repo_review_requests"
  FOR EACH ROW EXECUTE FUNCTION "repo_review_requests_guard"();

-- ── Permission (contracts/permissions.md) ──────────────────────────────────────────────────────────────────────────

INSERT INTO "permissions" ("key", "description") VALUES
  ('ia.entregas.analisar', 'Pedir e ler a análise por IA das entregas de um Trabalho para casa')
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM (VALUES
  ('TEACHER', 'ia.entregas.analisar')
) AS seed ("role_key", "permission_key")
JOIN "roles" r ON r."key" = seed."role_key"
JOIN "permissions" p ON p."key" = seed."permission_key"
ON CONFLICT DO NOTHING;
