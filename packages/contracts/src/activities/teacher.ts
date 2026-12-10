import { z } from "zod";
import { ReleaseModeSchema } from "../attendance/enums.js";
import { CodeHighlightSchema } from "../common/code-highlight.js";
import { EnrollmentStatusSchema } from "../classes/enrollments.js";
import { IsoDateTimeSchema, UuidSchema } from "../common/primitives.js";
import { ExamCoverageSchema } from "../exams/coverage.js";
import { ExamHoldResolutionSchema } from "../exam-sessions/holds.js";
import { ExerciseDifficultySchema } from "../exercises/enums.js";
import { TestCaseVisibilitySchema } from "../common/test-cases.js";
import { WorkGradingStrategySchema, WorkQuestionTypeSchema } from "../works/enums.js";
import { GRADE_MAX_CENTS, GradeOutputSchema, gradeToCents } from "../works/grade.js";
import { AnswerSchema, GradingNatureSchema, PendingReasonSchema } from "../works/grading.js";
import {
  AI_HELP_ALLOWANCE,
  ActivityGradingStatusSchema,
  ActivityStatusSchema,
  ActivityTypeSchema,
  AiHelpAllowanceSchema,
  AttemptStatusSchema,
  EXAM_DURATION_MINUTES_MAX,
  EXAM_DURATION_MINUTES_MIN,
  EXAM_INACTIVITY_SECONDS_DEFAULT,
  EXAM_INACTIVITY_SECONDS_MAX,
  EXAM_INACTIVITY_SECONDS_MIN,
  ExamEndReasonSchema,
  ExamOccurrenceViewSchema,
  ExecutionModeSchema,
  ExerciseResultSchema,
  LatePolicySchema,
  PublicationPhaseSchema,
  RosterStatusSchema,
} from "./enums.js";
import { AttemptParticipantSchema, GroupSizeSchema } from "./group.js";
import { PointsSchema } from "./points.js";
import { PreviousRepositoryDeliverySchema, TeacherRepositoryDeliverySchema } from "../repo-deliveries/index.js";
import { RosterRepoReviewSchema } from "../repo-review/index.js";

// The teacher's side of class activities (012 contracts/http-api.md, "Teacher routes"). Grades use
// the 011 arithmetic: integer hundredths in code, "0.50" strings on the wire (011 research W3).
// Since 013 an EXERCISE activity has no grade, deadline, late policy or release: those fields are
// null for it, and its questions carry the exercise's difficulty and fixed points (013 research K1, K2).

export const ACTIVITY_EXERCISES_MIN = 1;
export const ACTIVITY_EXERCISES_MAX = 10;
export const ACTIVITY_TITLE_MAX = 200;
export const ACTIVITY_INSTRUCTIONS_MAX = 10_000;
export const ACTIVITY_FEEDBACK_MAX = 5_000;

/** The bank items to apply (research P2): one work, or 1–10 distinct exercises in the chosen order. */
const AssignmentSourceSchema = z.strictObject({ type: z.literal("ASSIGNMENT"), workId: UuidSchema });
const ExerciseSourceSchema = z.strictObject({
  type: z.literal("EXERCISE"),
  exerciseIds: z
    .array(UuidSchema)
    .min(ACTIVITY_EXERCISES_MIN)
    .max(ACTIVITY_EXERCISES_MAX)
    .refine((ids) => new Set(ids).size === ids.length, "DUPLICATE_EXERCISE"),
});
/** An approved exam of the teacher's Banco de Provas (018 research T3). */
const ExamSourceSchema = z.strictObject({ type: z.literal("EXAM"), examId: UuidSchema });
/** An approved REPOSITORY work of the bank, a "Trabalho para casa" (033 research RV1). */
const HomeworkSourceSchema = z.strictObject({ type: z.literal("HOMEWORK"), workId: UuidSchema });
export const ActivitySourceSchema = z.discriminatedUnion("type", [
  AssignmentSourceSchema,
  ExerciseSourceSchema,
  ExamSourceSchema,
  HomeworkSourceSchema,
]);
export type ActivitySource = z.infer<typeof ActivitySourceSchema>;

/**
 * Topics of the source outside the class's taught scope (FR-005a, research P5), and for an EXAM
 * its coverage per topic and per difficulty (018 research T15); `coverage` is null for the others.
 */
export const ScopeCheckSchema = z.strictObject({
  hasPlan: z.boolean(),
  outOfScope: z.array(
    z.strictObject({ syllabusItemId: UuidSchema, title: z.string(), questionPositions: z.array(z.int().min(0)) }),
  ),
  coverage: ExamCoverageSchema.nullable(),
});
export type ScopeCheck = z.infer<typeof ScopeCheckSchema>;

const TitleSchema = z.string().trim().min(1).max(ACTIVITY_TITLE_MAX);
const InstructionsSchema = z.string().max(ACTIVITY_INSTRUCTIONS_MAX);

/**
 * 012/FR-005, 032/FR-002: the period's end comes after its start (a null publication is "now", checked on
 * the server with its clock).
 */
const deadlineAfterPublication = (body: { publishAt?: string | null; deadline?: string }) =>
  !body.publishAt || !body.deadline || Date.parse(body.deadline) > Date.parse(body.publishAt);

/** 032/FR-002: an exam's period holds at least its duration (checked again on the server, also for "now"). */
const examPeriodHoldsDuration = (body: { publishAt?: string | null; deadline: string; durationMinutes: number }) =>
  !body.publishAt || Date.parse(body.deadline) - Date.parse(body.publishAt) >= body.durationMinutes * 60_000;

const createCommon = {
  idempotencyKey: UuidSchema,
  title: TitleSchema,
  instructions: InstructionsSchema.nullish(),
  /** Null: now, by the server clock. */
  publishAt: IsoDateTimeSchema.nullable(),
  acknowledgeOutOfScope: z.boolean(),
};

/**
 * An ASSIGNMENT keeps its work's grade (012), applied for a period: `publishAt` → `deadline` (032). Since
 * 032 the body takes no late policy (strict → 400): the server stores `REJECT` (research AP2). Since 015
 * the teacher also picks the mode and the AI help (015/FR-001, FR-003): NORMAL and none by default.
 */
export const CreateAssignmentRequestSchema = z
  .strictObject({
    ...createCommon,
    source: AssignmentSourceSchema,
    /** The period's end (032). */
    deadline: IsoDateTimeSchema,
    executionMode: ExecutionModeSchema.default("NORMAL"),
    aiHelpAllowance: AiHelpAllowanceSchema.default(0),
    /**
     * "Permitir executar o código" (021 research Y10): off by default; `true` on a work with no
     * eligible CODE question → `422 CODE_EXECUTION_NOT_ELIGIBLE`. EXERCISE and EXAM refuse it (strict).
     */
    codeExecution: z.boolean().default(false),
    /**
     * 023 "Formato" (FR-001): `null` (default) is "Individual"; 2–5 is "Em grupo" with that maximum,
     * the leader included. EXERCISE and EXAM refuse it (strict).
     */
    groupSize: GroupSizeSchema.nullable().default(null),
  })
  .refine(deadlineAfterPublication, { path: ["deadline"], message: "INVALID_SCHEDULE" });
export type CreateAssignmentRequest = z.infer<typeof CreateAssignmentRequestSchema>;

/**
 * An EXERCISE is practice (013/FR-001): strict, so a `totalGrade`, `deadline` or `latePolicy` in the
 * body is refused (400), and so are `executionMode` and `aiHelpAllowance` (015/FR-002). The points
 * come from the exercises' difficulty, never from the request.
 */
export const CreateExerciseActivityRequestSchema = z.strictObject({
  ...createCommon,
  source: ExerciseSourceSchema,
});
export type CreateExerciseActivityRequest = z.infer<typeof CreateExerciseActivityRequestSchema>;

/**
 * An EXAM (018 research T3): the server sets CONTROLLED, no AI help and `PRESENT_ONLY` and pins
 * them in the database, so `executionMode`, `aiHelpAllowance` and `releaseMode` are refused here
 * (strict → 400), and so is `latePolicy`. Since 032 it is applied for a period (`publishAt` →
 * `deadline`, at least the duration long) and the start window is gone (`startWindowMinutes` → 400):
 * a present student starts any time in the period, and each attempt ends at the earlier of their
 * start + duration and the period's end (research AP3). The grade is the exam's.
 */
export const CreateExamActivityRequestSchema = z
  .strictObject({
    ...createCommon,
    source: ExamSourceSchema,
    /** The period's end (032). */
    deadline: IsoDateTimeSchema,
    durationMinutes: z.int().min(EXAM_DURATION_MINUTES_MIN).max(EXAM_DURATION_MINUTES_MAX),
    inactivityLimitSeconds: z.int().min(EXAM_INACTIVITY_SECONDS_MIN).max(EXAM_INACTIVITY_SECONDS_MAX).default(EXAM_INACTIVITY_SECONDS_DEFAULT),
  })
  .refine(deadlineAfterPublication, { path: ["deadline"], message: "INVALID_SCHEDULE" })
  .refine(examPeriodHoldsDuration, { path: ["deadline"], message: "INVALID_SCHEDULE" });
export type CreateExamActivityRequest = z.infer<typeof CreateExamActivityRequestSchema>;

/**
 * A HOMEWORK (033 research RV1): only the title, instructions and the 032 period. The server sets `ALL_ENROLLED`,
 * NORMAL and no AI help; `executionMode`, `aiHelpAllowance`, `codeExecution`, `groupSize`, `latePolicy`,
 * `durationMinutes`, `inactivityLimitSeconds` and `releaseMode` are refused (strict → 400). The grade is the work's.
 */
export const CreateHomeworkActivityRequestSchema = z
  .strictObject({
    ...createCommon,
    source: HomeworkSourceSchema,
    /** The period's end (032), required. */
    deadline: IsoDateTimeSchema,
  })
  .refine(deadlineAfterPublication, { path: ["deadline"], message: "INVALID_SCHEDULE" });
export type CreateHomeworkActivityRequest = z.infer<typeof CreateHomeworkActivityRequestSchema>;

/** `POST /classes/:classId/activities`: a union by `source.type` (013 contracts/http-api.md). */
export const CreateActivityRequestSchema = z.union([
  CreateAssignmentRequestSchema,
  CreateExerciseActivityRequestSchema,
  CreateExamActivityRequestSchema,
  CreateHomeworkActivityRequestSchema,
]);
export type CreateActivityRequest = z.infer<typeof CreateActivityRequestSchema>;

export const UpdateActivityRequestSchema = z
  .strictObject({
    version: z.int().min(1),
    title: TitleSchema.optional(),
    instructions: InstructionsSchema.nullable().optional(),
    /** Only while scheduled (`422 ALREADY_PUBLISHED`). */
    publishAt: IsoDateTimeSchema.optional(),
    /**
     * The period's end, ASSIGNMENT and EXAM (032/FR-012): a published exam's end only moves later; an
     * EXERCISE has none, so the service answers 400 to it (013/FR-004). No late policy since 032 (strict → 400).
     */
    deadline: IsoDateTimeSchema.optional(),
    /**
     * ASSIGNMENT only, like the deadline (015/FR-002); only while no student started it (`409
     * ACTIVITY_ALREADY_STARTED`, 015/FR-005).
     */
    executionMode: ExecutionModeSchema.optional(),
    aiHelpAllowance: AiHelpAllowanceSchema.optional(),
    /** ASSIGNMENT only, fixed like the mode once a student starts (015/FR-002, 021 research Y10). */
    codeExecution: z.boolean().optional(),
    /**
     * 023: ASSIGNMENT only, fixed like the mode once a student starts (FR-002); only on a work that
     * takes attendance (`422 GROUP_NEEDS_ATTENDANCE`).
     */
    groupSize: GroupSizeSchema.nullable().optional(),
  })
  .refine(deadlineAfterPublication, { path: ["deadline"], message: "INVALID_SCHEDULE" });
export type UpdateActivityRequest = z.infer<typeof UpdateActivityRequestSchema>;

export const RosterCountsSchema = z.strictObject({
  enrolled: z.int().min(0),
  inProgress: z.int().min(0),
  submitted: z.int().min(0),
  submittedLate: z.int().min(0),
  missed: z.int().min(0),
  pendingGrading: z.int().min(0),
});
export type RosterCounts = z.infer<typeof RosterCountsSchema>;

/**
 * EXERCISE only (013 contracts/web-ui.md, "Concluíram: 12 de 30", "Aguardando correção: 3"): the
 * students with an ACTIVE enrollment who concluded attempt 1, and the students whose attempt 1 has
 * an answer waiting for the teacher's mark. The 012 counts stay as they are for both types.
 */
export const ExerciseRosterCountsSchema = z.strictObject({
  completed: z.int().min(0),
  pendingMarks: z.int().min(0),
});
export type ExerciseRosterCounts = z.infer<typeof ExerciseRosterCountsSchema>;

/** The activity's AI help (015/FR-006): the allowance per student, 0 when off and always 0 for EXERCISE. */
export const ActivityAiHelpSchema = z.strictObject({ allowance: AiHelpAllowanceSchema });
export type ActivityAiHelp = z.infer<typeof ActivityAiHelpSchema>;

/** The attendance of a `PRESENT_ONLY` work (016 research M9): "Aguardando chamada" while `present` is 0. */
export const ActivityAttendanceCountsSchema = z.strictObject({ present: z.int().min(0), enrolled: z.int().min(0) });
export type ActivityAttendanceCounts = z.infer<typeof ActivityAttendanceCountsSchema>;

/**
 * An EXAM's timing (018 research T3, T4) and the holds waiting for the teacher's decision. Derived on
 * read, never stored. Since 032 there is no start window: `startDeadline` and `closesAt` both = the
 * period's end (`deadline`), kept on the wire for compatibility (research AP4).
 */
export const ActivityExamSchema = z.strictObject({
  durationMinutes: z.int().min(EXAM_DURATION_MINUTES_MIN).max(EXAM_DURATION_MINUTES_MAX),
  inactivityLimitSeconds: z.int().min(EXAM_INACTIVITY_SECONDS_MIN).max(EXAM_INACTIVITY_SECONDS_MAX),
  /** = deadline desde a 032 (AP4). */
  startDeadline: IsoDateTimeSchema,
  /** = deadline desde a 032 (AP4). */
  closesAt: IsoDateTimeSchema,
  pendingDecisions: z.int().min(0),
});
export type ActivityExam = z.infer<typeof ActivityExamSchema>;

export const TeacherActivitySummarySchema = z.strictObject({
  id: UuidSchema,
  type: ActivityTypeSchema,
  /** NORMAL, or CONTROLLED for a work (015/FR-006); always NORMAL for EXERCISE. */
  executionMode: ExecutionModeSchema,
  aiHelp: ActivityAiHelpSchema,
  /** "Permitir executar o código" (021); always false for EXERCISE and EXAM. */
  codeExecution: z.boolean(),
  /** 023: "Em grupo" with this maximum (leader included), or null for "Individual"; always null for EXERCISE and EXAM. */
  groupSize: GroupSizeSchema.nullable(),
  /** Set by the server (016 research M2): `PRESENT_ONLY` for every work applied since 016. */
  releaseMode: ReleaseModeSchema,
  /** `PRESENT_ONLY` only; null for `ALL_ENROLLED`. */
  attendance: ActivityAttendanceCountsSchema.nullable(),
  title: z.string(),
  status: ActivityStatusSchema,
  /** Only for an ACTIVE activity. */
  phase: PublicationPhaseSchema.nullable(),
  publishAt: IsoDateTimeSchema,
  /** The period's end of an ASSIGNMENT or EXAM (032); null for EXERCISE (013/FR-013). */
  deadline: IsoDateTimeSchema.nullable(),
  /** ASSIGNMENT only, read only: `ACCEPT_MARKED` only on works applied before 032 (AP2). */
  latePolicy: LatePolicySchema.nullable(),
  totalGrade: GradeOutputSchema.nullable(),
  /** EXERCISE only: the sum of its exercises' points (013/FR-003); null for ASSIGNMENT. */
  possiblePoints: PointsSchema.nullable(),
  resultReleasedAt: IsoDateTimeSchema.nullable(),
  counts: RosterCountsSchema,
  /** EXERCISE only; null for ASSIGNMENT. */
  exerciseCounts: ExerciseRosterCountsSchema.nullable(),
  /** EXAM only (018); null for the others. */
  exam: ActivityExamSchema.nullable(),
  /** 033: HOMEWORK only, the students with a current repository delivery ("Entregas: X de Y"); absent for the others. */
  deliveredCount: z.int().min(0).optional(),
});
export type TeacherActivitySummary = z.infer<typeof TeacherActivitySummarySchema>;

/** 033: the homework's statement and rubric criteria, copied at application (the snapshot). */
export const TeacherHomeworkSchema = z.strictObject({
  statement: z.string(),
  criteria: z.array(
    z.strictObject({
      id: UuidSchema,
      position: z.int().min(0),
      name: z.string(),
      description: z.string().nullable(),
      value: GradeOutputSchema,
    }),
  ),
});
export type TeacherHomework = z.infer<typeof TeacherHomeworkSchema>;

/** `GET /classes/:classId/activities`: every status, by deadline (latest first). */
export const TeacherActivityListSchema = z.strictObject({ items: z.array(TeacherActivitySummarySchema) });
export type TeacherActivityList = z.infer<typeof TeacherActivityListSchema>;

/** The full snapshot question, with its answer key: teacher routes only. */
export const TeacherQuestionSchema = z.strictObject({
  id: UuidSchema,
  position: z.int().min(0),
  type: WorkQuestionTypeSchema,
  gradingStrategy: WorkGradingStrategySchema,
  /** ASSIGNMENT only; null for EXERCISE. */
  value: GradeOutputSchema.nullable(),
  /** EXERCISE only: the exercise's difficulty and fixed points, copied at application (013/FR-002). */
  difficulty: ExerciseDifficultySchema.nullable(),
  points: PointsSchema.nullable(),
  statement: z.string(),
  instructions: z.string().nullable(),
  starterCode: z.string().nullable(),
  language: z.strictObject({ id: UuidSchema, name: z.string(), highlight: CodeHighlightSchema }).nullable(),
  expectedAnswer: z.string().nullable(),
  rubric: z.string().nullable(),
  expectedSolution: z.string().nullable(),
  explanation: z.string().nullable(),
  isTrickQuestion: z.boolean(),
  alternatives: z.array(z.strictObject({ id: UuidSchema, position: z.int().min(0), text: z.string(), isCorrect: z.boolean() })),
  testCases: z.array(
    z.strictObject({ position: z.int().min(0), input: z.string(), expectedOutput: z.string(), visibility: TestCaseVisibilitySchema }),
  ),
  topics: z.array(z.strictObject({ syllabusItemId: UuidSchema, title: z.string() })),
});
export type TeacherQuestion = z.infer<typeof TeacherQuestionSchema>;

export const RosterEntrySchema = z.strictObject({
  studentUserId: UuidSchema,
  name: z.string(),
  enrollment: EnrollmentStatusSchema,
  status: RosterStatusSchema,
  attemptId: UuidSchema.nullable(),
  submittedAt: IsoDateTimeSchema.nullable(),
  grade: GradeOutputSchema.nullable(),
  gradePartial: z.boolean().nullable(),
  /** EXERCISE only: the points of the student's attempt 1 (013/FR-016); null for ASSIGNMENT. */
  pointsEarned: PointsSchema.nullable(),
  /** EXERCISE only: answers of attempt 1 waiting for the teacher's mark; null for ASSIGNMENT. */
  pendingMarks: z.int().min(0).nullable(),
  /** ASSIGNMENT only: the AI helps delivered to the student ("2 de 3", 015/FR-024); null for EXERCISE. */
  aiHelpUsed: z.int().min(0).max(AI_HELP_ALLOWANCE).nullable(),
  /** When the student was marked present (016/FR-019); null when not marked or `ALL_ENROLLED`. */
  markedAt: IsoDateTimeSchema.nullable(),
  /** The student's room exits (016/FR-019): how many, the derived time away, and whether one is open. */
  pauses: z.strictObject({ count: z.int().min(0), secondsAway: z.int().min(0), open: z.boolean() }),
  /** EXAM only: the attempt's occurrences (018/FR-018), 0 without an attempt; null for the others. */
  occurrenceCount: z.int().min(0).nullable(),
  /** 023: the attempt's participants, leader first (the owner alone for an individual attempt); empty without one. */
  participants: z.array(AttemptParticipantSchema).max(5),
  /** 023: the attempt is a group's. */
  group: z.boolean(),
  /** 033: HOMEWORK only (absent for the others), the current delivery, or null before one. */
  delivery: z.strictObject({ revision: z.int().min(1), deliveredAt: IsoDateTimeSchema, committedAt: IsoDateTimeSchema }).nullable().optional(),
  /** 033: HOMEWORK only, the latest AI analysis of the delivery, or null. */
  review: RosterRepoReviewSchema.nullable().optional(),
});
export type RosterEntry = z.infer<typeof RosterEntrySchema>;

export const TeacherActivitySchema = TeacherActivitySummarySchema.extend({
  instructions: z.string().nullable(),
  version: z.int().min(1),
  outOfScopeTopicCount: z.int().min(0),
  source: z.union([
    z.strictObject({ workId: UuidSchema }),
    z.strictObject({ exerciseIds: z.array(UuidSchema) }),
    z.strictObject({ examId: UuidSchema }),
  ]),
  /** In position order. */
  questions: z.array(TeacherQuestionSchema),
  roster: z.array(RosterEntrySchema),
  /** 033: HOMEWORK only; absent for the others. */
  homework: TeacherHomeworkSchema.optional(),
});
export type TeacherActivity = z.infer<typeof TeacherActivitySchema>;

export const QuestionGradingViewSchema = z.strictObject({
  questionId: UuidSchema,
  status: ActivityGradingStatusSchema,
  nature: GradingNatureSchema.exclude(["SUGGESTION"]).nullable(),
  finalGrade: GradeOutputSchema.nullable(),
  teacherGrade: GradeOutputSchema.nullable(),
  pendingReason: PendingReasonSchema.nullable(),
  feedback: z.string().nullable(),
});
export type QuestionGradingView = z.infer<typeof QuestionGradingViewSchema>;

/** One exercise of a concluded EXERCISE attempt, for the teacher (013 contracts/http-api.md). */
export const TeacherExerciseResultSchema = z.strictObject({
  questionId: UuidSchema,
  result: ExerciseResultSchema,
  points: PointsSchema,
  /** The row that counts for this exercise in the class (attempt 1, slot free). */
  scoring: z.boolean(),
  /** Attempt 1, but the exercise already scored in another activity of the class (013/FR-010a). */
  alreadyScored: z.boolean(),
  nature: GradingNatureSchema.exclude(["SUGGESTION"]).nullable(),
  comment: z.string().nullable(),
  decidedAt: IsoDateTimeSchema.nullable(),
});
export type TeacherExerciseResult = z.infer<typeof TeacherExerciseResultSchema>;

/**
 * EXAM only (018/FR-031): the attempt's end, why it ended, each occurrence and each decision on a hold,
 * with its author and time. The pauses are the 016 route's (`…/attempts/:attemptId/pauses`).
 */
export const TeacherAttemptExamSchema = z.strictObject({
  /** The start plus the duration, capped by the close or the cancellation. */
  endsAt: IsoDateTimeSchema,
  /** When it ended (the submission's time); null while in progress or on hold. */
  endedAt: IsoDateTimeSchema.nullable(),
  endReason: ExamEndReasonSchema.nullable(),
  occurrences: z.array(ExamOccurrenceViewSchema),
  decisions: z.array(
    z.strictObject({
      holdId: UuidSchema,
      occurrenceOrdinal: z.int().min(1),
      openedAt: IsoDateTimeSchema,
      resolution: ExamHoldResolutionSchema.nullable(),
      resolvedAt: IsoDateTimeSchema.nullable(),
      resolvedBy: z.strictObject({ name: z.string() }).nullable(),
    }),
  ),
});
export type TeacherAttemptExam = z.infer<typeof TeacherAttemptExamSchema>;

export const TeacherAttemptSchema = z.strictObject({
  id: UuidSchema,
  student: z.strictObject({ userId: UuidSchema, name: z.string() }),
  /** 023: leader first, then by `joinedAt` (the owner alone for an individual attempt). */
  participants: z.array(AttemptParticipantSchema).min(1).max(5),
  /** 023: the attempt is a group's; its facts are at `…/attempts/:attemptId/group`. */
  group: z.boolean(),
  status: AttemptStatusSchema,
  startedAt: IsoDateTimeSchema,
  lastSavedAt: IsoDateTimeSchema.nullable(),
  answers: z.array(z.strictObject({ questionId: UuidSchema, answer: AnswerSchema, savedAt: IsoDateTimeSchema })),
  submission: z
    .strictObject({
      id: UuidSchema,
      submittedAt: IsoDateTimeSchema,
      late: z.boolean(),
      acceptedByTeacher: z.boolean(),
      blankCount: z.int().min(0),
      grade: GradeOutputSchema,
      gradePartial: z.boolean(),
      generalFeedback: z.string().nullable(),
      version: z.int().min(1),
      gradings: z.array(QuestionGradingViewSchema),
    })
    .nullable(),
  /** EXERCISE only: the concluded attempt's number, time and results; null otherwise (013/FR-016). */
  exercise: z
    .strictObject({ number: z.int().min(1), completedAt: IsoDateTimeSchema, results: z.array(TeacherExerciseResultSchema) })
    .nullable(),
  /** EXAM only (018/FR-031); null for the others. */
  exam: TeacherAttemptExamSchema.nullable(),
  /** 033: HOMEWORK only (absent for the others), the current delivery, or null before one. */
  repositoryDelivery: TeacherRepositoryDeliverySchema.nullable().optional(),
  /** 033: HOMEWORK only, the earlier deliveries of the submission, newest first. */
  previousDeliveries: z.array(PreviousRepositoryDeliverySchema).optional(),
});
export type TeacherAttempt = z.infer<typeof TeacherAttemptSchema>;

/**
 * A question's grade decided by the teacher: 0.00 up to 100.00 with at most two decimals (unlike
 * a total grade, 0 is valid). The range against the question's value is the server's rule
 * (`422 GRADE_OUT_OF_RANGE`, 011 `decideByTeacher`).
 */
export const QuestionScoreInputSchema = z
  .string()
  .regex(/^\d{1,3}(\.\d{1,2})?$/)
  .refine((grade) => gradeToCents(grade) <= GRADE_MAX_CENTS, "GRADE_OUT_OF_RANGE");
export type QuestionScoreInput = z.infer<typeof QuestionScoreInputSchema>;

export const GradeSubmissionRequestSchema = z.strictObject({
  version: z.int().min(1),
  decisions: z
    .array(
      z.strictObject({
        questionId: UuidSchema,
        grade: QuestionScoreInputSchema,
        feedback: z.string().max(ACTIVITY_FEEDBACK_MAX).nullish(),
      }),
    )
    .max(ACTIVITY_EXERCISES_MAX)
    .refine((decisions) => new Set(decisions.map((d) => d.questionId)).size === decisions.length, "DUPLICATE_QUESTION"),
  generalFeedback: z.string().max(ACTIVITY_FEEDBACK_MAX).nullish(),
});
export type GradeSubmissionRequest = z.infer<typeof GradeSubmissionRequestSchema>;

export const EXERCISE_COMMENT_MAX = 2_000;

/**
 * `PUT …/attempts/:attemptId/marks` (013/FR-017, research K8): the teacher marks open answers and
 * code of attempt 1 right or wrong — the absolute result, never a grade — with an optional comment.
 */
export const MarkExerciseResultsRequestSchema = z.strictObject({
  marks: z
    .array(
      z.strictObject({
        questionId: UuidSchema,
        result: z.enum(["CORRECT", "WRONG"]),
        comment: z.string().max(EXERCISE_COMMENT_MAX).nullish(),
      }),
    )
    .min(1)
    .max(ACTIVITY_EXERCISES_MAX)
    .refine((marks) => new Set(marks.map((mark) => mark.questionId)).size === marks.length, "DUPLICATE_QUESTION"),
});
export type MarkExerciseResultsRequest = z.infer<typeof MarkExerciseResultsRequestSchema>;
