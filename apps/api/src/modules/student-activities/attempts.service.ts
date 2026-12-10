import { Inject, Injectable } from "@nestjs/common";
import type {
  ActivityStatus,
  ActivityType,
  ExecutionMode,
  LatePolicy,
  ReleaseMode,
  SaveAnswersRequest,
  SaveAnswersResult,
  StartAttemptRequest,
  StudentActivity,
  SubmitAttemptRequest,
  WorkQuestionType,
} from "@repo/contracts";
import { CLOCK, type Clock } from "../../platform/clock/clock";
import { APP_CONFIG } from "../../platform/config/config.module";
import type { AppConfig } from "../../platform/config/config.schema";
import { PrismaService } from "../../platform/database/prisma.service";
import type { Tx } from "../../platform/database/transaction";
import { AppException, notFound, rateLimited, validationError } from "../../platform/http/errors";
import { RateLimitService } from "../../platform/rate-limit/rate-limit.service";
import { AuditService } from "../audit/audit.service";
import { type ActivityFacts, assignmentSchedule, examTiming, homeworkDeadline } from "../activities/status/facts";
import { answerFits, answerOfRow, columnsOf, isBlankAnswer, progressAuditDue, sameAnswer } from "../activities/status/answers";
import { acceptsWrite, endsAt, startDeadline } from "../activities/status/exam-time";
import { decideOperation, type OperationRefusal, type StudentOperation, wouldBeLate } from "../activities/status/operations";
import { completeAttempt } from "../activities/results/complete-attempt";
import { AnswerSaveGuard, type GuardedAnswer, type GuardedAttempt } from "./answer-save-guard";
import { registerSubmission } from "../activities/submission/register-submission";
import { ExamSettlement } from "../activities/exam-settlement";
import { GroupSettlement } from "../activities/group-settlement";
import { canEdit } from "../activities/group/group-roles";
import { readGroup } from "../activities/group/settle-group";
import { eligibleClassmates, lockActivityGroups } from "./group-eligibility";
import { GroupRefused, recordGroupRefusal } from "./group-refusal";
import { MyActivitiesService } from "./my-activities.service";
import { releasedToSql, StudentActivityLoader } from "./student-activity-loader";

const MINUTE_SEC = 60;
const HOUR_SEC = 3_600;

/** The route patterns `student_access.denied` names (never the URL with its ids). */
const ROUTES: Record<StudentOperation, string> = {
  START: "/me/activities/:activityId/attempt",
  SAVE: "/me/activities/:activityId/attempt/answers",
  SUBMIT: "/me/activities/:activityId/attempt/submit",
  RETRY: "/me/activities/:activityId/attempts",
  COMPLETE: "/me/activities/:activityId/attempts/:number/complete",
};

/** The activity, in the student's context, under `FOR SHARE`: a teacher's close waits for it (research P9). */
interface ContextRow {
  class_id: string;
  type: ActivityType;
  /** 015: NORMAL or CONTROLLED (an EXERCISE is always NORMAL, CHECK). */
  execution_mode: ExecutionMode;
  status: ActivityStatus;
  /** The period's end, ASSIGNMENT and EXAM (032); null for EXERCISE (013 K1). */
  deadline: Date | null;
  late_policy: LatePolicy | null;
  /** 018: an EXAM's publication, duration and the period's end, close or cancellation that cap its end (research T4, 032 AP3). */
  publish_at: Date;
  duration_minutes: number | null;
  closed_at: Date | null;
  cancelled_at: Date | null;
  question_count: number;
  class_status: string;
  released: boolean;
  /** 016: a `PRESENT_ONLY` work is released only to the students marked present. */
  release_mode: ReleaseMode;
  /** 023: "Em grupo" with its maximum, or null. */
  group_size: number | null;
}

interface AttemptRow {
  id: string;
  number: number;
  status: "IN_PROGRESS" | "SUBMITTED";
  started_at: Date;
  last_progress_audited_at: Date | null;
}

/** Thrown inside the transaction when the activity is out of the student's context (→ 404 after the rollback). */
class OutOfContext extends Error {}

/**
 * A submission whose pending answers grew faster than typing allows (015/FR-013c, research F7): the
 * whole submit rolls back (422); the refusal is then recorded on its own by `record`.
 */
class TypingRefused extends Error {
  constructor(readonly record: (tx: Tx) => Promise<unknown>) {
    super("TYPING_LIMIT_EXCEEDED");
  }
}

/**
 * A rule refusal (409) of a start, save or submit, audited after the rollback (contracts/audit-events.md);
 * since 016 also a save or submit of a paused attempt (`ATTEMPT_PAUSED`, research M6).
 */
class Refused extends Error {
  constructor(readonly code: OperationRefusal | "ANSWER_CHANGED_ELSEWHERE" | "ATTEMPT_PAUSED" | "EXAM_TIME_OVER" | "EXAM_ATTEMPT_ON_HOLD") {
    super(code);
  }
}

/**
 * The student's attempt (012 US3, US4, research P7–P10, P18–P20): start (one attempt per student and
 * activity, `INSERT … ON CONFLICT DO NOTHING`), the answers' saves (one row per question with a
 * revision, under the attempt's row lock: SAVED / UNCHANGED / CONFLICT) and the single submission. Every query starts from the
 * session user's ACTIVE enrollment; out of context → 404 (and `student_access.denied` for an existing
 * activity); the operation rules of `status/operations.ts` with the server clock decide the rest. A
 * refusal writes `activity_submission.rejected` in its own transaction. Code is stored as text and
 * never executed (constitution IV).
 */
@Injectable()
export class AttemptsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly rateLimit: RateLimitService,
    private readonly loader: StudentActivityLoader,
    private readonly myActivities: MyActivitiesService,
    private readonly answerGuard: AnswerSaveGuard,
    private readonly examSettlement: ExamSettlement,
    private readonly groupSettlement: GroupSettlement,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Starts the attempt, or returns the existing one (no event); 409 when the rules refuse it. An EXAM
   * starts only with its rules accepted (`acceptRules: true`, else 400) and up to its start deadline
   * (018/FR-011, research T13). A group work (023 research U6) starts with the chosen classmates —
   * the attempt, their participations and the group led and edited by the caller, all at once under the
   * activity's advisory lock, each id re-checked (`409 GROUP_MEMBERS_UNAVAILABLE` with the ids, nothing
   * created) — or alone, as an individual attempt. A student who already takes part (theirs or their
   * group's) gets that attempt back (FR-010).
   */
  async start(studentUserId: string, activityId: string, body: StartAttemptRequest, requestId: string | null): Promise<StudentActivity> {
    await this.guarded("START", studentUserId, activityId, requestId, async (tx, now) => {
      const context = await lockContext(tx, studentUserId, activityId, now);
      if (context.type === "EXAM" && body.acceptRules !== true) throw validationError();
      assertStartFormat(context, body, studentUserId);
      await this.assertStartRate(tx, context, studentUserId);
      if (context.group_size !== null) await lockActivityGroups(tx, activityId);
      const attempt = await findAttempt(tx, activityId, studentUserId, false);
      const facts = factsOf(context, attempt, now);
      const outcome = decideOperation("START", facts);
      if (outcome.kind === "REFUSED") throw new Refused(outcome.code);
      if (outcome.kind === "REPEAT") return;

      const memberIds = body.memberIds ?? [];
      if (memberIds.length > 0) {
        const eligible = new Set((await eligibleClassmates(tx, activityId, studentUserId)).map((row) => row.id));
        const unavailableIds = memberIds.filter((id) => !eligible.has(id));
        if (unavailableIds.length > 0) throw new AppException("GROUP_MEMBERS_UNAVAILABLE", undefined, {}, { unavailableIds });
      }

      const inserted = await tx.activityAttempt.createMany({ data: [{ activityId, studentUserId, startedAt: now }], skipDuplicates: true });
      if (inserted.count === 0) return; // Another tab or click inserted it first: same attempt, no event.
      const created = await tx.activityAttempt.findFirstOrThrow({ where: { activityId, participants: { some: { studentUserId } }, number: 1 }, select: { id: true } });
      if (memberIds.length > 0) {
        // The group first: a member's participation needs it (trigger).
        await tx.attemptGroup.create({
          data: { attemptId: created.id, activityId, leaderUserId: studentUserId, editorUserId: studentUserId, createdAt: now },
        });
        await tx.attemptParticipant.createMany({
          data: memberIds.map((memberId) => ({
            attemptId: created.id,
            activityId,
            studentUserId: memberId,
            attemptNumber: 1,
            joinedAt: now,
            addedByUserId: studentUserId,
          })),
        });
      }
      await this.audit.record(tx, {
        type: "activity_attempt.started",
        actorType: "USER",
        actorUserId: studentUserId,
        targetType: "ACTIVITY_ATTEMPT",
        targetId: created.id,
        requestId,
        metadata: {
          activityId,
          classId: context.class_id,
          afterDeadline: facts.type === "ASSIGNMENT" && wouldBeLate(facts),
          attemptNumber: 1,
          ...(facts.type === "EXAM" ? { rulesAccepted: true } : {}),
          // 023: only on a group work, so an individual work's event reads as before (SC-007).
          ...(context.group_size !== null ? { group: memberIds.length > 0, memberCount: memberIds.length + 1 } : {}),
        },
      });
      if (memberIds.length > 0) await this.recordGroupCreated(tx, studentUserId, activityId, created.id, memberIds, requestId);
    });
    return this.myActivities.get(studentUserId, activityId, requestId);
  }

  /** 023 (contracts/audit-events.md): the group and one event per member brought in at the start. */
  private async recordGroupCreated(
    tx: Tx,
    leaderId: string,
    activityId: string,
    attemptId: string,
    memberIds: readonly string[],
    requestId: string | null,
  ): Promise<void> {
    const event = { actorType: "USER", actorUserId: leaderId, targetType: "ACTIVITY_ATTEMPT", targetId: attemptId, requestId } as const;
    await this.audit.record(tx, { ...event, type: "activity_group.created", metadata: { activityId, attemptId, memberCount: memberIds.length + 1 } });
    for (const memberId of memberIds) {
      await this.audit.record(tx, { ...event, type: "activity_group.member_added", metadata: { activityId, attemptId, memberId } });
    }
  }

  /**
   * Saves up to 10 answers (research P8), each on its own: equal content → UNCHANGED; `baseRevision`
   * equal to the stored one (or no row yet) → written with `revision + 1`, SAVED; otherwise CONFLICT
   * with the server's answer. Any answer that doesn't fit its question → 422 and nothing is written.
   * In a group (023 research U8) only the effective editor saves (`409 GROUP_NOT_EDITOR`).
   */
  async saveAnswers(studentUserId: string, activityId: string, body: SaveAnswersRequest, requestId: string | null): Promise<SaveAnswersResult> {
    await this.examSettlement.ofAttempt(studentUserId, activityId, this.clock.now(), requestId);
    await this.groupSettlement.ofStudent(studentUserId, activityId, this.clock.now(), requestId);
    return this.guarded("SAVE", studentUserId, activityId, requestId, async (tx, now) => {
      const context = await lockContext(tx, studentUserId, activityId, now);
      await this.assertRate(tx, "activity-saves", studentUserId, this.config.rateLimit.activitySavesPerMinute, MINUTE_SEC);
      const attempt = await findAttempt(tx, activityId, studentUserId, true);
      await assertNotPaused(tx, context, attempt, studentUserId);
      await assertNotHeld(tx, context, attempt);
      await assertExamTime(tx, context, attempt, now);
      const outcome = decideOperation("SAVE", factsOf(context, attempt, now));
      if (outcome.kind === "REFUSED") throw new Refused(outcome.code);
      await assertGroupWriter(tx, context, attempt!, activityId, studentUserId, "SAVE");
      const attemptId = attempt!.id;
      const guarded = guardedAttempt(context, attempt!, activityId, studentUserId);
      const guard = (items: GuardedAnswer[]) => this.answerGuard.check(tx, guarded, items, now);

      const { questions, stored, results, saved } = await writeAnswers(tx, { activityId, attemptId, savedByUserId: studentUserId, answers: body.answers, now, guard });
      if (saved > 0) await this.recordProgress(tx, { studentUserId, activityId, attempt: attempt!, context, questions, stored, now, requestId });
      return { savedAt: now.toISOString(), results };
    });
  }

  /**
   * Submits the attempt (FR-024, FR-025, research P9), all or nothing in one transaction: the activity
   * `FOR SHARE` (a close waits) and the attempt `FOR UPDATE`; an attempt already submitted returns its
   * submission (no event, nothing written); otherwise the rules, the pending answers under the save's
   * revision rule — a stale revision with other content aborts with `409 ANSWER_CHANGED_ELSEWHERE` —,
   * then the submission, its grading and `activity_submission.created`. In a group (023/FR-018) only the
   * leader submits (`409 GROUP_NOT_LEADER`), holding the editing (`409 GROUP_NOT_EDITOR`).
   */
  async submit(studentUserId: string, activityId: string, body: SubmitAttemptRequest, requestId: string | null): Promise<StudentActivity> {
    await this.examSettlement.ofAttempt(studentUserId, activityId, this.clock.now(), requestId);
    await this.groupSettlement.ofStudent(studentUserId, activityId, this.clock.now(), requestId);
    await this.guarded("SUBMIT", studentUserId, activityId, requestId, async (tx, now) => {
      const context = await lockContext(tx, studentUserId, activityId, now);
      await this.assertRate(tx, "activity-submits", studentUserId, this.config.rateLimit.activitySubmitsPerHour, HOUR_SEC);
      const attempt = await findAttempt(tx, activityId, studentUserId, true);
      await assertNotPaused(tx, context, attempt, studentUserId);
      await assertNotHeld(tx, context, attempt);
      await assertExamTime(tx, context, attempt, now);
      const facts = factsOf(context, attempt, now);
      const outcome = decideOperation("SUBMIT", facts);
      if (outcome.kind === "REFUSED") throw new Refused(outcome.code);
      if (outcome.kind === "REPEAT" || facts.type === "EXERCISE") return;
      await assertGroupWriter(tx, context, attempt!, activityId, studentUserId, "SUBMIT");
      const attemptId = attempt!.id;

      if (body.answers.length > 0) {
        const guarded = guardedAttempt(context, attempt!, activityId, studentUserId);
        const guard = (items: GuardedAnswer[]) => this.answerGuard.check(tx, guarded, items, now);
        const { results, saved } = await writeAnswers(tx, { activityId, attemptId, savedByUserId: studentUserId, answers: body.answers, now, guard });
        if (results.some((result) => result.outcome === "CONFLICT")) throw new Refused("ANSWER_CHANGED_ELSEWHERE");
        const refused = body.answers.filter((item) => results.some((result) => result.questionId === item.questionId && result.outcome === "TYPING_LIMIT_EXCEEDED"));
        if (refused.length > 0) throw new TypingRefused((recordTx) => this.recordTypingRefusal(recordTx, guarded, refused, now));
        if (saved > 0) await tx.activityAttempt.update({ where: { id: attemptId }, data: { lastSavedAt: now } });
      }
      // An EXAM is never late: its period's end only caps its time, checked above (018 research T4, 032 AP3).
      const late = facts.type === "ASSIGNMENT" && wouldBeLate(facts);
      const endReason = facts.type === "EXAM" ? ("STUDENT_SUBMITTED" as const) : undefined;
      const submission = await registerSubmission(tx, { attemptId, activityId, submittedByUserId: studentUserId, now, late, endReason });
      await this.audit.record(tx, {
        type: "activity_submission.created",
        actorType: "USER",
        actorUserId: studentUserId,
        targetType: "ACTIVITY_SUBMISSION",
        targetId: submission.submissionId,
        requestId,
        metadata: {
          activityId,
          attemptId,
          late,
          blankCount: submission.blankCount,
          questionCount: submission.questionCount,
          pendingTeacherCount: submission.pendingTeacherCount,
          ...(endReason ? { endReason } : {}),
          // 023/FR-018: who submitted for the group; left out of other works' events (SC-007).
          ...(context.group_size !== null ? { submittedById: studentUserId } : {}),
        },
      });
    });
    return this.myActivities.get(studentUserId, activityId, requestId);
  }

  /**
   * "Refazer" (013/FR-005, research K4): attempt `afterNumber + 1`, blank, only after attempt
   * `afterNumber` — the latest — is concluded. A repeat (double click, a retried request) finds that
   * attempt already open and returns it with no event; concurrent requests insert it once
   * (`ON CONFLICT DO NOTHING` over the number and the one-open-attempt UNIQUE).
   */
  async retry(studentUserId: string, activityId: string, afterNumber: number, requestId: string | null): Promise<StudentActivity> {
    await this.guarded("RETRY", studentUserId, activityId, requestId, async (tx, now) => {
      const context = await lockContext(tx, studentUserId, activityId, now);
      if (context.type === "EXERCISE") await this.assertStartRate(tx, context, studentUserId);
      const attempt = await findAttempt(tx, activityId, studentUserId, true);
      const outcome = decideOperation("RETRY", factsOf(context, attempt, now), afterNumber);
      if (outcome.kind === "REFUSED") throw new Refused(outcome.code);
      if (outcome.kind === "REPEAT") return;

      const number = afterNumber + 1;
      const inserted = await tx.activityAttempt.createMany({ data: [{ activityId, studentUserId, number, startedAt: now }], skipDuplicates: true });
      if (inserted.count === 0) return; // Another tab or click created it first: same attempt, no event.
      const created = await tx.activityAttempt.findFirstOrThrow({ where: { activityId, participants: { some: { studentUserId } }, number }, select: { id: true } });
      await this.audit.record(tx, {
        type: "activity_attempt.started",
        actorType: "USER",
        actorUserId: studentUserId,
        targetType: "ACTIVITY_ATTEMPT",
        targetId: created.id,
        requestId,
        metadata: { activityId, classId: context.class_id, afterDeadline: false, attemptNumber: number },
      });
    });
    return this.myActivities.get(studentUserId, activityId, requestId);
  }

  /**
   * "Concluir exercícios" (013/FR-007–FR-010a, research K5): in one transaction under the 012 locks
   * (activity `FOR SHARE`, attempt `FOR UPDATE`), the pending answers by the save's revision rule — a
   * stale revision with other content aborts with `409 ANSWER_CHANGED_ELSEWHERE` —, then the
   * conclusion with its results and `exercise_attempt.completed`. Concluding an attempt already
   * concluded returns it as it is (no event, nothing written).
   */
  async complete(
    studentUserId: string,
    activityId: string,
    number: number,
    body: SubmitAttemptRequest,
    requestId: string | null,
  ): Promise<StudentActivity> {
    await this.guarded("COMPLETE", studentUserId, activityId, requestId, async (tx, now) => {
      const context = await lockContext(tx, studentUserId, activityId, now);
      if (context.type === "EXERCISE") await this.assertStartRate(tx, context, studentUserId);
      const attempt = await findAttempt(tx, activityId, studentUserId, true);
      const outcome = decideOperation("COMPLETE", factsOf(context, attempt, now), number);
      if (outcome.kind === "REFUSED") throw new Refused(outcome.code);
      if (outcome.kind === "REPEAT") return;
      const attemptId = attempt!.id;

      if (body.answers.length > 0) {
        const { results, saved } = await writeAnswers(tx, { activityId, attemptId, savedByUserId: studentUserId, answers: body.answers, now });
        if (results.some((result) => result.outcome === "CONFLICT")) throw new Refused("ANSWER_CHANGED_ELSEWHERE");
        if (saved > 0) await tx.activityAttempt.update({ where: { id: attemptId }, data: { lastSavedAt: now } });
      }
      const completed = await completeAttempt(tx, {
        attemptId,
        attemptNumber: attempt!.number,
        activityId,
        classId: context.class_id,
        studentUserId,
        now,
      });
      await this.audit.record(tx, {
        type: "exercise_attempt.completed",
        actorType: "USER",
        actorUserId: studentUserId,
        targetType: "ACTIVITY_ATTEMPT",
        targetId: attemptId,
        requestId,
        metadata: { activityId, classId: context.class_id, attemptNumber: attempt!.number, ...completed },
      });
    });
    return this.myActivities.get(studentUserId, activityId, requestId);
  }

  /** `last_saved_at`, and `activity_attempt.progress_saved` once per 15 minutes with counts only (research P19). */
  private async recordProgress(
    tx: Tx,
    input: {
      studentUserId: string;
      activityId: string;
      attempt: AttemptRow;
      context: ContextRow;
      questions: Map<string, Question>;
      stored: Map<string, { questionType: WorkQuestionType; text: string | null; alternativeId: string | null; source: string | null }>;
      now: Date;
      requestId: string | null;
    },
  ): Promise<void> {
    const { attempt, now } = input;
    const audit = progressAuditDue(attempt.last_progress_audited_at, now);
    await tx.activityAttempt.update({
      where: { id: attempt.id },
      data: { lastSavedAt: now, ...(audit ? { lastProgressAuditedAt: now } : {}) },
    });
    if (!audit) return;
    const answeredCount = [...input.stored.entries()].filter(([questionId, row]) => {
      const question = input.questions.get(questionId);
      return question !== undefined && !isBlankAnswer(question, answerOfRow(row));
    }).length;
    await this.audit.record(tx, {
      type: "activity_attempt.progress_saved",
      actorType: "USER",
      actorUserId: input.studentUserId,
      targetType: "ACTIVITY_ATTEMPT",
      targetId: attempt.id,
      requestId: input.requestId,
      metadata: { activityId: input.activityId, answeredCount, questionCount: input.context.question_count },
    });
  }

  /**
   * Runs one operation in a transaction with the server clock; after the rollback, an activity out of
   * context answers 404 (auditing `student_access.denied` when it exists) and a rule refusal writes
   * `activity_submission.rejected` before its 409, each in its own write (no domain change to commit with).
   */
  private async guarded<T>(
    operation: StudentOperation,
    studentUserId: string,
    activityId: string,
    requestId: string | null,
    fn: (tx: Tx, now: Date) => Promise<T>,
  ): Promise<T> {
    const now = this.clock.now();
    try {
      return await this.prisma.runInTransaction((tx) => fn(tx, now));
    } catch (error) {
      if (error instanceof OutOfContext) {
        const reason = await this.loader.deniedReason(studentUserId, activityId, now);
        if (reason) {
          await this.audit.record(this.prisma, {
            type: "student_access.denied",
            actorType: "USER",
            actorUserId: studentUserId,
            targetType: "CLASS_ACTIVITY",
            targetId: activityId,
            requestId,
            metadata: { route: ROUTES[operation], reason },
          });
        }
        throw notFound();
      }
      if (error instanceof TypingRefused) {
        await this.prisma.runInTransaction((tx) => error.record(tx));
        throw new AppException("TYPING_LIMIT_EXCEEDED");
      }
      if (error instanceof GroupRefused) throw await recordGroupRefusal(this.prisma, this.audit, studentUserId, error, requestId);
      if (error instanceof Refused) {
        await this.audit.record(this.prisma, {
          type: "activity_submission.rejected",
          actorType: "USER",
          actorUserId: studentUserId,
          targetType: "CLASS_ACTIVITY",
          targetId: activityId,
          requestId,
          metadata: { operation, code: error.code },
        });
        throw new AppException(error.code);
      }
      throw error;
    }
  }

  /**
   * Records a submit's typing refusal after its rollback (015/FR-013c): the guard checks the refused
   * answers again under the attempt's lock, still open, and writes their `TYPING_LIMIT_EXCEEDED` events.
   */
  private async recordTypingRefusal(tx: Tx, attempt: GuardedAttempt, answers: readonly GuardedAnswer[], now: Date): Promise<void> {
    const current = await findAttempt(tx, attempt.activityId, attempt.studentUserId, true);
    if (current?.id !== attempt.id || current.status !== "IN_PROGRESS") return;
    await this.answerGuard.check(tx, attempt, answers, now);
  }

  /**
   * Starts count with the submissions of an ASSIGNMENT (012, research P20) and with the practice
   * attempts of an EXERCISE (013 K16), per student and hour.
   */
  private assertStartRate(tx: Tx, context: ContextRow, studentUserId: string): Promise<void> {
    return context.type === "EXERCISE"
      ? this.assertRate(tx, "exercise-attempts", studentUserId, this.config.rateLimit.exerciseAttemptsPerHour, HOUR_SEC)
      : this.assertRate(tx, "activity-submits", studentUserId, this.config.rateLimit.activitySubmitsPerHour, HOUR_SEC);
  }

  /**
   * Per student (research P20): saves per minute; starts and submissions per hour. On the
   * operation's `tx`, which holds the attempt's locks: from the pool, 10 concurrent starts filled it
   * and each waited for a second connection until the transaction timed out.
   */
  private async assertRate(tx: Tx, scope: string, studentUserId: string, limit: number, windowSec: number): Promise<void> {
    const state = await this.rateLimit.hit(scope, studentUserId, { limit, windowSec }, tx);
    if (state.blocked) throw rateLimited(state.retryAfterSec);
  }
}

/**
 * Published, not cancelled, of a class where the student is ACTIVE (research P18), released to them
 * (016 research M4: every enrollment, or marked present); else `OutOfContext`. A `PRESENT_ONLY` work
 * also takes the student's presence `FOR SHARE` (016 research M5, T022): an unmark holding it `FOR
 * UPDATE` is waited for, and once it commits the presence is gone and the answer is the same 404, never
 * the start trigger's refusal of an attempt without a presence.
 */
async function lockContext(tx: Tx, studentUserId: string, activityId: string, now: Date): Promise<ContextRow> {
  const rows = await tx.$queryRaw<ContextRow[]>`
    SELECT ca.class_id, ca.type::text AS type, ca.execution_mode::text AS execution_mode, ca.status::text AS status, ca.deadline, ca.late_policy::text AS late_policy,
           ca.publish_at, ca.duration_minutes, ca.closed_at, ca.cancelled_at, ca.question_count,
           class_effective_status(c.id)::text AS class_status, (ca.result_released_at IS NOT NULL) AS released, ca.release_mode::text AS release_mode,
           ca.group_size
    FROM class_activities ca
    JOIN classes c ON c.id = ca.class_id
    WHERE ca.id = ${activityId}::uuid
      AND ca.status <> 'CANCELLED'
      AND ca.publish_at <= ${now}
      AND EXISTS (SELECT 1 FROM class_enrollments e WHERE e.class_id = ca.class_id AND e.student_user_id = ${studentUserId}::uuid AND e.status = 'ACTIVE')
      AND ${releasedToSql(studentUserId)}
    FOR SHARE OF ca`;
  const context = rows[0];
  if (!context) throw new OutOfContext();
  if (context.release_mode === "PRESENT_ONLY") {
    const presence = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM activity_attendances
      WHERE activity_id = ${activityId}::uuid AND student_user_id = ${studentUserId}::uuid
      FOR SHARE`;
    if (presence.length === 0) throw new OutOfContext();
  }
  return context;
}

/**
 * 023 research U6: a group work starts with `memberIds` (1 to `groupSize − 1`, never the caller) or
 * `alone`; any other work takes neither. The body's shape is the contract's; its fit to the format is here (400).
 */
function assertStartFormat(context: ContextRow, body: StartAttemptRequest, studentUserId: string): void {
  if (context.group_size === null) {
    if (body.memberIds !== undefined || body.alone !== undefined) throw validationError();
    return;
  }
  if (body.alone === true) return;
  const memberIds = body.memberIds;
  if (!memberIds || memberIds.length > context.group_size - 1 || memberIds.includes(studentUserId)) throw validationError();
}

/**
 * 016/FR-013 (research M6): a save or submit of a paused attempt — IN_PROGRESS with a pause not
 * released while the activity is ACTIVE — is refused. Read after the attempt's `FOR UPDATE`, which the
 * pause also takes: whatever reached the lock before the pause committed was accepted (US3-9).
 */
async function assertNotPaused(tx: Tx, context: ContextRow, attempt: AttemptRow | null, studentUserId: string): Promise<void> {
  if (context.release_mode !== "PRESENT_ONLY" || context.status !== "ACTIVE" || attempt?.status !== "IN_PROGRESS") return;
  // 023/FR-023: the writer's own pause; another group member's pause doesn't stop them.
  const open = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM attempt_pauses
    WHERE attempt_id = ${attempt.id}::uuid AND student_user_id = ${studentUserId}::uuid AND released_at IS NULL`;
  if (open.length > 0) throw new Refused("ATTEMPT_PAUSED");
}

/**
 * 023/FR-012, FR-018 (research U8): in a group attempt only the editor writes answers, and only the leader
 * submits, holding the editing — both as stored (the answer and submission triggers check those) and as
 * effective now (not paused, still in the class). Read under the attempt's `FOR UPDATE`, which the editing
 * changes also take: a save that reaches the lock after "Retomar a edição" is refused.
 */
async function assertGroupWriter(
  tx: Tx,
  context: ContextRow,
  attempt: AttemptRow,
  activityId: string,
  studentUserId: string,
  operation: "SAVE" | "SUBMIT",
): Promise<void> {
  if (context.group_size === null) return;
  const group = await readGroup(tx, attempt.id);
  if (!group) return;
  if (operation === "SUBMIT" && (group.leaderId !== studentUserId || group.roles.leaderId !== studentUserId)) {
    throw new GroupRefused(operation, "NOT_LEADER", activityId, attempt.id);
  }
  if (group.editorId !== studentUserId || !canEdit(group.roles, studentUserId)) throw new GroupRefused(operation, "NOT_EDITOR", activityId, attempt.id);
}

/**
 * 018/FR-018 (research T8): a save or submit of an exam attempt on hold ("Encerrada por avisos") is
 * refused, whatever its time: the hold waits for the teacher, and settlement skips it. Read after the
 * attempt's `FOR UPDATE`, which the events batch that opens the hold also takes.
 */
async function assertNotHeld(tx: Tx, context: ContextRow, attempt: AttemptRow | null): Promise<void> {
  if (context.type !== "EXAM" || attempt?.status !== "IN_PROGRESS") return;
  const open = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM exam_attempt_holds WHERE attempt_id = ${attempt.id}::uuid AND resolution IS NULL`;
  if (open.length > 0) throw new Refused("EXAM_ATTEMPT_ON_HOLD");
}

/**
 * 018/FR-013 (research T4, T5): an EXAM's save or submit is accepted until the attempt's end plus
 * the 2 s grace. Called after the attempt's `FOR UPDATE` and after the settlement of the touch: an
 * attempt the time ended is SUBMITTED by then (`EXAM_TIME_OVER`; `ACTIVITY_CLOSED` when the close
 * ended it), and one still IN_PROGRESS past its end is refused all the same. The submission's end is
 * read in its own statement after the lock (READ COMMITTED sees the row committed while it waited).
 */
async function assertExamTime(tx: Tx, context: ContextRow, attempt: AttemptRow | null, now: Date): Promise<void> {
  if (context.type !== "EXAM" || !attempt) return;
  if (attempt.status === "SUBMITTED") {
    const rows = await tx.$queryRaw<{ end_reason: string | null }[]>`
      SELECT end_reason::text AS end_reason FROM activity_submissions WHERE attempt_id = ${attempt.id}::uuid`;
    const endReason = rows[0]?.end_reason;
    if (endReason === "TIME_EXPIRED") throw new Refused("EXAM_TIME_OVER");
    if (endReason === "ACTIVITY_CLOSED") throw new Refused("ACTIVITY_CLOSED");
    return;
  }
  const timing = examTiming({
    publishAt: context.publish_at,
    durationMinutes: context.duration_minutes,
    deadline: context.deadline,
    closedAt: context.closed_at,
    cancelledAt: context.cancelled_at,
  });
  if (!acceptsWrite(now, endsAt(timing, attempt.started_at))) throw new Refused("EXAM_TIME_OVER");
}

/**
 * The student's latest attempt (number 1 of an ASSIGNMENT; the open or latest practice attempt of an
 * EXERCISE, 013 K3) — the one they take part in, theirs or their group's (023 research U5) —, `FOR UPDATE`
 * when the answers change (research P8). Its own `status` says
 * whether it was submitted (the submission is written in the same transaction): after waiting for the
 * lock, READ COMMITTED returns the row's latest version, while a subquery on another table would still
 * read the statement's older snapshot.
 */
async function findAttempt(tx: Tx, activityId: string, studentUserId: string, lock: boolean): Promise<AttemptRow | null> {
  const rows = lock
    ? await tx.$queryRaw<AttemptRow[]>`
        SELECT a.id, a.number, a.status::text AS status, a.started_at, a.last_progress_audited_at
        FROM activity_attempts a
        JOIN attempt_participants p ON p.attempt_id = a.id
        WHERE a.activity_id = ${activityId}::uuid AND p.student_user_id = ${studentUserId}::uuid
        ORDER BY a.number DESC LIMIT 1
        FOR UPDATE OF a`
    : await tx.$queryRaw<AttemptRow[]>`
        SELECT a.id, a.number, a.status::text AS status, a.started_at, a.last_progress_audited_at
        FROM activity_attempts a
        JOIN attempt_participants p ON p.attempt_id = a.id
        WHERE a.activity_id = ${activityId}::uuid AND p.student_user_id = ${studentUserId}::uuid
        ORDER BY a.number DESC LIMIT 1`;
  return rows[0] ?? null;
}

type StoredAnswer = { questionId: string; questionType: WorkQuestionType; text: string | null; alternativeId: string | null; source: string | null; revision: number };

/**
 * Writes answers under the revision rule (research P8), each on its own: equal content → UNCHANGED;
 * `baseRevision` equal to the stored one (or no row yet) → written with `revision + 1`, SAVED;
 * otherwise CONFLICT with the server's answer. Any answer that doesn't fit its question → 422 before
 * anything is written. Since 015 the answers about to be written first pass the `guard` (the
 * `AnswerSaveGuard` hook): a refused one keeps the stored answer and its revision, TYPING_LIMIT_EXCEEDED
 * (research F7). The attempt is locked by the caller.
 */
async function writeAnswers(
  tx: Tx,
  input: {
    activityId: string;
    attemptId: string;
    /** 023: the session student, who wrote these revisions (`activity_answer_saves`, research U8). */
    savedByUserId: string;
    answers: SaveAnswersRequest["answers"];
    now: Date;
    guard?: (answers: GuardedAnswer[]) => Promise<("OK" | "TYPING_LIMIT_EXCEEDED")[]>;
  },
): Promise<{ questions: Map<string, Question>; stored: Map<string, StoredAnswer>; results: SaveAnswersResult["results"]; saved: number }> {
  const { activityId, attemptId, savedByUserId, now } = input;
  const questions = await loadQuestions(tx, activityId);
  for (const item of input.answers) {
    const question = questions.get(item.questionId);
    if (!question || !answerFits(question, item.answer)) throw new AppException("INVALID_ANSWER");
  }
  const stored = new Map(
    (
      await tx.activityAnswer.findMany({
        where: { attemptId },
        select: { questionId: true, questionType: true, text: true, alternativeId: true, source: true, revision: true },
      })
    ).map((row): [string, StoredAnswer] => [row.questionId, row]),
  );
  const writable = input.answers.filter((item) => {
    const current = stored.get(item.questionId);
    return !current || (!sameAnswer(answerOfRow(current), item.answer) && current.revision === item.baseRevision);
  });
  const verdicts = input.guard && writable.length > 0 ? await input.guard(writable.map(({ questionId, answer }) => ({ questionId, answer }))) : [];
  const refused = new Set(writable.filter((_, index) => verdicts[index] === "TYPING_LIMIT_EXCEEDED").map((item) => item.questionId));
  const results: SaveAnswersResult["results"] = [];
  let saved = 0;
  for (const item of input.answers) {
    const current = stored.get(item.questionId);
    const question = questions.get(item.questionId)!;
    if (current && sameAnswer(answerOfRow(current), item.answer)) {
      results.push({ questionId: item.questionId, outcome: "UNCHANGED", revision: current.revision });
    } else if (current && current.revision !== item.baseRevision) {
      results.push({ questionId: item.questionId, outcome: "CONFLICT", revision: current.revision, answer: answerOfRow(current) });
    } else if (refused.has(item.questionId)) {
      results.push({ questionId: item.questionId, outcome: "TYPING_LIMIT_EXCEEDED", revision: current?.revision ?? 0 });
    } else {
      const revision = (current?.revision ?? 0) + 1;
      const columns = columnsOf(item.answer);
      await tx.activityAnswer.upsert({
        where: { attemptId_questionId: { attemptId, questionId: item.questionId } },
        create: { attemptId, activityId, questionId: item.questionId, questionType: question.type, ...columns, revision, savedAt: now, savedByUserId },
        update: { ...columns, revision, savedAt: now, savedByUserId },
      });
      stored.set(item.questionId, { questionId: item.questionId, questionType: question.type, ...columns, revision });
      results.push({ questionId: item.questionId, outcome: "SAVED", revision });
      saved += 1;
    }
  }
  return { questions, stored, results, saved };
}

/** The attempt as the `AnswerSaveGuard` sees it (015 research F7). */
function guardedAttempt(context: ContextRow, attempt: AttemptRow, activityId: string, studentUserId: string): GuardedAttempt {
  return { id: attempt.id, activityId, studentUserId, executionMode: context.execution_mode, startedAt: attempt.started_at };
}

/** The facts the operation rules read; a submission's grading and the results don't matter to them. */
function factsOf(context: ContextRow, attempt: AttemptRow | null, now: Date): ActivityFacts {
  const classActive = context.class_status === "ACTIVE";
  // 033: every in-platform operation of a homework is refused (`decideOperation`), whatever the rest.
  if (context.type === "HOMEWORK") {
    return {
      type: "HOMEWORK",
      activityStatus: context.status,
      deadline: homeworkDeadline(context),
      classActive,
      submission: attempt?.status === "SUBMITTED" ? { gradingComplete: false } : null,
      released: context.released,
      now,
    };
  }
  if (context.type === "EXERCISE") {
    return {
      type: "EXERCISE",
      activityStatus: context.status,
      classActive,
      latestAttempt: attempt && { number: attempt.number, status: attempt.status },
      awaitingCorrection: false,
      now,
    };
  }
  if (context.type === "EXAM") {
    if (context.deadline === null) throw new Error("an EXAM has a period's end (CHECK)");
    return {
      type: "EXAM",
      activityStatus: context.status,
      startDeadline: startDeadline({ deadline: context.deadline }),
      classActive,
      attempt: attempt && { status: attempt.status },
      submission: attempt?.status === "SUBMITTED" ? { endReason: null, gradingComplete: false } : null,
      released: context.released,
      now,
    };
  }
  return {
    type: "ASSIGNMENT",
    activityStatus: context.status,
    ...assignmentSchedule({ deadline: context.deadline, latePolicy: context.late_policy }),
    classActive,
    attempt: attempt && { status: attempt.status },
    submission: attempt?.status === "SUBMITTED" ? { late: false, gradingComplete: false } : null,
    released: context.released,
    now,
  };
}

interface Question {
  type: WorkQuestionType;
  starterCode: string | null;
  alternativeIds: string[];
}

/** The snapshot questions of the activity: an id of another activity is simply absent (→ 422). */
async function loadQuestions(tx: Tx, activityId: string): Promise<Map<string, Question>> {
  const rows = await tx.classActivityQuestion.findMany({
    where: { activityId },
    select: { id: true, type: true, starterCode: true, alternatives: { select: { id: true } } },
  });
  return new Map(
    rows.map((row) => [row.id, { type: row.type, starterCode: row.starterCode, alternativeIds: row.alternatives.map((alternative) => alternative.id) }]),
  );
}
