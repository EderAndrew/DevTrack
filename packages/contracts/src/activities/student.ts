import { z } from "zod";
import { StudentPauseSchema } from "../attendance/pauses.js";
import { CodeHighlightSchema } from "../common/code-highlight.js";
import { IsoDateTimeSchema, UuidSchema } from "../common/primitives.js";
import { QuestionExecutionSchema } from "../code-runs/execution.js";
import { WorkQuestionTypeSchema } from "../works/enums.js";
import { GradeOutputSchema } from "../works/grade.js";
import { AnswerSchema } from "../works/grading.js";
import { EXAM_WARNINGS } from "../exam-sessions/holds.js";
import { DashboardRankingSchema } from "../ranking/index.js";
import {
  AI_HELP_ALLOWANCE,
  ActivityTypeSchema,
  AiHelpAllowanceSchema,
  EXAM_DURATION_MINUTES_MAX,
  EXAM_DURATION_MINUTES_MIN,
  EXAM_INACTIVITY_SECONDS_MAX,
  EXAM_INACTIVITY_SECONDS_MIN,
  ExecutionModeSchema,
  LatePolicySchema,
  StudentActivityFilterSchema,
  StudentActivityStatusSchema,
  ExamOccurrenceViewSchema,
  StudentExamEndReasonSchema,
  StudentHistorySituationSchema,
} from "./enums.js";
import { StudentExerciseAttemptSchema } from "./exercise-results.js";
import { GroupMemberIdsSchema, GroupPersonSchema, GroupSizeSchema, StudentGroupSchema } from "./group.js";
import { PointsSchema } from "./points.js";
import { RepositoryDeliverySchema } from "../repo-deliveries/index.js";
import { ACTIVITY_EXERCISES_MAX, ActivityAiHelpSchema } from "./teacher.js";

// The student's side (012 contracts/http-api.md, "Student routes"). Every shape here is built on the
// server from an allowlist (research P15): no answer key, explanation, trick flag, grading strategy,
// private test case or pending reason, and no grade or feedback before the release (FR-029, FR-030).
// An EXERCISE (013) has no grade, deadline or late policy (null here) but points; its answer key
// reaches the student only in a concluded attempt (`exercise-results.ts`).

export const STUDENT_ACTIVITIES_PAGE_SIZE = 20;
export const STUDENT_ACTIVITIES_PAGE_SIZE_MAX = 50;
/** "Próximas atividades" of the dashboard (FR-010). */
export const DASHBOARD_NEXT_MAX = 5;

/** One question as the student may see it (011/FR-033 applied to the snapshot). */
export const StudentQuestionSchema = z.strictObject({
  id: UuidSchema,
  position: z.int().min(0),
  type: WorkQuestionTypeSchema,
  /** ASSIGNMENT only; null for EXERCISE. */
  value: GradeOutputSchema.nullable(),
  /** EXERCISE only: the question's fixed points (013/FR-003). */
  points: PointsSchema.nullable(),
  statement: z.string(),
  instructions: z.string().nullable(),
  starterCode: z.string().nullable(),
  language: z.strictObject({ name: z.string(), highlight: CodeHighlightSchema }).nullable(),
  /** PUBLIC test cases only. */
  publicTestCases: z.array(z.strictObject({ input: z.string(), expectedOutput: z.string() })),
  /** Presentation order; never which one is correct. */
  alternatives: z.array(z.strictObject({ id: UuidSchema, text: z.string() })),
  /** 019: "Executar" of an EXERCISE CODE question (research B17); null on every other question. */
  execution: QuestionExecutionSchema.nullable(),
});
export type StudentQuestion = z.infer<typeof StudentQuestionSchema>;

export const StudentActivitySummarySchema = z.strictObject({
  id: UuidSchema,
  type: ActivityTypeSchema,
  /** CONTROLLED: the work is answered in the focus page (015/FR-006, FR-007). */
  executionMode: ExecutionModeSchema,
  /** The AI help per student in this activity (015/FR-006); 0 when off. */
  aiHelp: ActivityAiHelpSchema,
  title: z.string(),
  /** First 160 characters of the instructions, as plain text. */
  summary: z.string(),
  class: z.strictObject({ id: UuidSchema, name: z.string() }),
  subjectName: z.string().nullable(),
  teacherName: z.string(),
  publishedAt: IsoDateTimeSchema,
  /** The period's end of an ASSIGNMENT or EXAM (032); null for EXERCISE (013/FR-013). */
  deadline: IsoDateTimeSchema.nullable(),
  latePolicy: LatePolicySchema.nullable(),
  status: StudentActivityStatusSchema,
  late: z.boolean(),
  /** Start, save and submit allowed now (contracts/student-status.md). */
  canAnswer: z.boolean(),
  urgent: z.boolean(),
  submittedAt: IsoDateTimeSchema.nullable(),
  /** ASSIGNMENT only; null for EXERCISE. */
  totalGrade: GradeOutputSchema.nullable(),
  /** Only when the result is released and the grading complete; always null for EXERCISE. */
  result: z.strictObject({ grade: GradeOutputSchema, hasFeedback: z.boolean() }).nullable(),
  /**
   * EXERCISE only (null for ASSIGNMENT): the possible points, those of the first conclusion, and
   * whether an answer of it waits for the teacher ("Pontos aguardando correção").
   */
  points: z.strictObject({ possible: PointsSchema, earned: PointsSchema, awaitingCorrection: z.boolean() }).nullable(),
  /** 023: "Em grupo" with this maximum, only on a group work; an individual one's summary reads as before (SC-007). */
  groupSize: GroupSizeSchema.optional(),
});
export type StudentActivitySummary = z.infer<typeof StudentActivitySummarySchema>;

export const StudentDashboardSchema = z.strictObject({
  firstName: z.string(),
  counts: z.strictObject({
    pending: z.int().min(0),
    inProgress: z.int().min(0),
    overdue: z.int().min(0),
    /** SUBMITTED + GRADED. */
    completed: z.int().min(0),
  }),
  /** PENDING and IN_PROGRESS by deadline, at most `DASHBOARD_NEXT_MAX`. */
  next: z.array(StudentActivitySummarySchema).max(DASHBOARD_NEXT_MAX),
  /** OVERDUE activities that still accept a submission, by deadline. */
  overdueOpen: z.array(StudentActivitySummarySchema),
  /** One per class with ACTIVE enrollment; empty without `ranking.turma.visualizar` (013/FR-021). */
  rankings: z.array(DashboardRankingSchema),
  serverNow: IsoDateTimeSchema,
});
export type StudentDashboard = z.infer<typeof StudentDashboardSchema>;

export const StudentAnswerSchema = z.strictObject({
  questionId: UuidSchema,
  answer: AnswerSchema,
  revision: z.int().min(1),
  /** 023: who saved it last, only on a group's attempt (an individual attempt's answers read as before, SC-007). */
  savedBy: GroupPersonSchema.optional(),
});
export type StudentAnswer = z.infer<typeof StudentAnswerSchema>;

/**
 * An EXAM as its student sees it (018 research T13), with the server's times: `endsAt` exists from
 * the start; `hold` is the open "Encerrada por avisos"; `endReason` reads `WARNINGS` for both of the
 * teacher's decisions until the result release.
 */
export const StudentExamSchema = z.strictObject({
  durationMinutes: z.int().min(EXAM_DURATION_MINUTES_MIN).max(EXAM_DURATION_MINUTES_MAX),
  inactivityLimitSeconds: z.int().min(EXAM_INACTIVITY_SECONDS_MIN).max(EXAM_INACTIVITY_SECONDS_MAX),
  /** = deadline desde a 032 (AP4): the period's end, the last moment to start. */
  startDeadline: IsoDateTimeSchema,
  /** min(start + duration, period's end, close, cancellation) (032 AP3). */
  endsAt: IsoDateTimeSchema.nullable(),
  occurrences: z.strictObject({ count: z.int().min(0), warningsAllowed: z.literal(EXAM_WARNINGS) }),
  hold: z.strictObject({ openedAt: IsoDateTimeSchema }).nullable(),
  endReason: StudentExamEndReasonSchema.nullable(),
  /** The student's own occurrences, oldest first, only once the attempt has ended (018/FR-031); empty before. */
  ownOccurrences: z.array(ExamOccurrenceViewSchema),
});
export type StudentExam = z.infer<typeof StudentExamSchema>;

/**
 * 033: a released homework's result for its student (033/FR-014): the grade and each criterion's name, the teacher's
 * points, its value and feedback. Never a rubric, a suggestion or anything of an analysis (033/FR-006).
 */
export const StudentHomeworkResultSchema = z.strictObject({
  grade: GradeOutputSchema,
  totalGrade: GradeOutputSchema,
  criteria: z.array(z.strictObject({ name: z.string(), points: GradeOutputSchema, value: GradeOutputSchema, feedback: z.string().nullable() })),
  generalFeedback: z.string().nullable(),
});
export type StudentHomeworkResult = z.infer<typeof StudentHomeworkResultSchema>;

const withoutContent = (detail: { questions: unknown[]; attempt: { answers: unknown[] } | null }) =>
  detail.questions.length === 0 && (detail.attempt?.answers.length ?? 0) === 0;

/**
 * The detail of an activity for its student. While `pause` (016/FR-013) or an exam's hold (018) is
 * open the questions and the answers are left out, on every device.
 */
export const StudentActivitySchema = StudentActivitySummarySchema.omit({ result: true }).extend({
  /** With the helps already delivered to the session student (015/FR-020: only DELIVERED count). */
  aiHelp: z.strictObject({ allowance: AiHelpAllowanceSchema, used: z.int().min(0).max(AI_HELP_ALLOWANCE) }),
  /**
   * 023: "Em grupo" with this maximum (leader included), or null for an individual activity. The
   * list's summary carries it only for a group work (US3-3), so an individual one reads as before (SC-007).
   */
  groupSize: GroupSizeSchema.nullable(),
  /** 023: the caller's group in this activity (FR-009), or null (individual, alone, or not started). */
  group: StudentGroupSchema.nullable(),
  instructions: z.string().nullable(),
  serverNow: IsoDateTimeSchema,
  /** In position order. */
  questions: z.array(StudentQuestionSchema),
  /** The open attempt (for EXERCISE, the latest one when not concluded), or null. */
  attempt: z
    .strictObject({
      number: z.int().min(1),
      startedAt: IsoDateTimeSchema,
      lastSavedAt: IsoDateTimeSchema.nullable(),
      answers: z.array(StudentAnswerSchema),
    })
    .nullable(),
  submission: z
    .strictObject({ submittedAt: IsoDateTimeSchema, late: z.boolean(), acceptedByTeacher: z.boolean(), blankCount: z.int().min(0) })
    .nullable(),
  /** Only when the result is released and the grading complete (research P14). */
  result: z
    .strictObject({
      grade: GradeOutputSchema,
      generalFeedback: z.string().nullable(),
      questions: z.array(z.strictObject({ questionId: UuidSchema, grade: GradeOutputSchema, feedback: z.string().nullable() })),
    })
    .nullable(),
  /** EXERCISE only: the concluded attempts, newest first (empty for ASSIGNMENT). */
  completedAttempts: z.array(z.strictObject({ number: z.int().min(1), completedAt: IsoDateTimeSchema })),
  /** EXERCISE only: the latest concluded attempt with its answer key (013/FR-012). */
  lastResult: StudentExerciseAttemptSchema.nullable(),
  /** The open pause of the attempt, or null (016/FR-013). */
  pause: StudentPauseSchema.nullable(),
  /** The student's own pauses, oldest first, only after the submission (016/FR-021); empty before. */
  pauses: z.array(StudentPauseSchema),
  /** EXAM only (018); null for the others. */
  exam: StudentExamSchema.nullable(),
  /** 033: HOMEWORK only (absent for the others): the statement copied at application. No criterion is a question. */
  homeworkStatement: z.string().optional(),
  /** 033: HOMEWORK only, the student's current repository delivery, or null before one. */
  delivery: RepositoryDeliverySchema.nullable().optional(),
  /** 033: HOMEWORK only, in place of `result` (null for a homework): only when released with complete grading. */
  homeworkResult: StudentHomeworkResultSchema.nullable().optional(),
})
  .refine((detail) => detail.pause === null || withoutContent(detail), "CONTENT_WHILE_PAUSED")
  .refine((detail) => detail.exam?.hold == null || withoutContent(detail), "CONTENT_WHILE_ON_HOLD");
export type StudentActivity = z.infer<typeof StudentActivitySchema>;

export const StudentActivityListQuerySchema = z.strictObject({
  status: StudentActivityFilterSchema.optional(),
  type: ActivityTypeSchema.optional(),
  /** Opaque, from the previous page's `nextCursor`. */
  cursor: z.string().max(200).optional(),
  pageSize: z.coerce.number().pipe(z.int().min(1).max(STUDENT_ACTIVITIES_PAGE_SIZE_MAX)).optional(),
  /** 026: only this class (an ACTIVE enrollment of the student, else 404); absent → every class, as before. */
  classId: UuidSchema.optional(),
});
export type StudentActivityListQuery = z.infer<typeof StudentActivityListQuerySchema>;

/** `GET /me/dashboard` (026): `classId` narrows every block to that class, as in the list. */
export const StudentDashboardQuerySchema = z.strictObject({
  classId: UuidSchema.optional(),
});
export type StudentDashboardQuery = z.infer<typeof StudentDashboardQuerySchema>;

export const StudentActivityPageSchema = z.strictObject({
  items: z.array(StudentActivitySummarySchema),
  nextCursor: z.string().nullable(),
});
export type StudentActivityPage = z.infer<typeof StudentActivityPageSchema>;

/** 028: the longest search of the "Histórico", in code points after trim (as 020 counts the feedback). */
export const STUDENT_HISTORY_SEARCH_MAX = 100;

const codePoints = (value: string) => [...value].length;

/**
 * `GET /me/history` (028): `tab` absent = every delivery; `q` searches the title (empty after trim = no
 * search); `classId` an ACTIVE enrollment of the student (else 404); the cursor only with the same filters.
 */
export const StudentHistoryQuerySchema = z.strictObject({
  tab: StudentHistorySituationSchema.optional(),
  q: z
    .string()
    .trim()
    .refine((value) => codePoints(value) <= STUDENT_HISTORY_SEARCH_MAX)
    .refine((value) => !value.includes("\u0000"))
    .optional(),
  classId: UuidSchema.optional(),
  /** Opaque, from the previous page's `nextCursor`. */
  cursor: z.string().max(200).optional(),
  pageSize: z.coerce.number().pipe(z.int().min(1).max(STUDENT_ACTIVITIES_PAGE_SIZE_MAX)).optional(),
});
export type StudentHistoryQuery = z.infer<typeof StudentHistoryQuerySchema>;

/**
 * One row of the "Histórico" (029 research HC4): a work or exam the teacher closed or cancelled — the 012 summary plus its
 * situation, `deliveredAt` (the submission; null without one) and `endedAt` (when it was closed or cancelled). GRADED
 * needs a delivery, MISSED has none, a CANCELLED row carries no result or points (HC3), and no row is an EXERCISE.
 */
export const StudentHistoryItemSchema = StudentActivitySummarySchema.extend({
  deliveredAt: IsoDateTimeSchema.nullable(),
  endedAt: IsoDateTimeSchema,
  situation: StudentHistorySituationSchema,
})
  .refine((item) => item.type !== "EXERCISE", "HISTORY_TYPE")
  .refine((item) => (item.situation !== "GRADED" || item.deliveredAt !== null) && (item.situation !== "MISSED" || item.deliveredAt === null), "HISTORY_DATE")
  .refine((item) => item.situation !== "CANCELLED" || (item.result === null && item.points === null), "HISTORY_CANCELLED");
export type StudentHistoryItem = z.infer<typeof StudentHistoryItemSchema>;

const HistoryCountSchema = z.int().min(0);

/**
 * `total` counts `classId` + `q` + `tab`; `tabCounts` `classId` + `q`; `totals` (the cards) `classId` only.
 * Newest first by the row's date (`deliveredAt ?? endedAt` desc, `id` asc; 029 HC4).
 */
export const StudentHistoryPageSchema = z.strictObject({
  items: z.array(StudentHistoryItemSchema),
  nextCursor: z.string().nullable(),
  total: HistoryCountSchema,
  /** `all` = awaiting + graded + missed + cancelled (029 HC7). */
  tabCounts: z.strictObject({
    all: HistoryCountSchema,
    awaiting: HistoryCountSchema,
    graded: HistoryCountSchema,
    missed: HistoryCountSchema,
    cancelled: HistoryCountSchema,
  }),
  /** The cards: `delivered` = awaiting + graded; `missed` and `cancelled` are never added to them (029 HC7). */
  totals: z.strictObject({
    delivered: HistoryCountSchema,
    awaiting: HistoryCountSchema,
    graded: HistoryCountSchema,
    missed: HistoryCountSchema,
    cancelled: HistoryCountSchema,
  }),
});
export type StudentHistoryPage = z.infer<typeof StudentHistoryPageSchema>;

/**
 * `POST /me/activities/:activityId/attempt`: `{}` for a work or exercises; an EXAM requires the
 * acceptance of its rules (018 research T13; the service answers 400 without it). Since 023 a group
 * work takes either the chosen classmates (`memberIds`) or "Continuar sozinho" (`alone`), never both;
 * the service checks them against the activity's format (400 otherwise, research U6).
 */
export const StartAttemptRequestSchema = z
  .strictObject({
    acceptRules: z.literal(true).optional(),
    memberIds: GroupMemberIdsSchema.optional(),
    alone: z.literal(true).optional(),
  })
  .refine((body) => body.memberIds === undefined || body.alone === undefined, { message: "MEMBERS_OR_ALONE" });
export type StartAttemptRequest = z.infer<typeof StartAttemptRequestSchema>;

const distinctQuestions = (items: readonly { questionId: string }[]) => new Set(items.map((item) => item.questionId)).size === items.length;

/** `baseRevision`: the revision the tab last saw, 0 for none (research P8). */
const AnswerWithRevisionSchema = z.strictObject({ questionId: UuidSchema, answer: AnswerSchema, baseRevision: z.int().min(0) });

export const SaveAnswersRequestSchema = z.strictObject({
  answers: z.array(AnswerWithRevisionSchema).min(1).max(ACTIVITY_EXERCISES_MAX).refine(distinctQuestions, "DUPLICATE_QUESTION"),
});
export type SaveAnswersRequest = z.infer<typeof SaveAnswersRequestSchema>;

export const SaveAnswerOutcomeSchema = z.enum(["SAVED", "UNCHANGED", "CONFLICT", "TYPING_LIMIT_EXCEEDED"]);
export type SaveAnswerOutcome = z.infer<typeof SaveAnswerOutcomeSchema>;

export const SaveAnswersResultSchema = z.strictObject({
  savedAt: IsoDateTimeSchema,
  results: z.array(
    z.discriminatedUnion("outcome", [
      z.strictObject({ questionId: UuidSchema, outcome: z.literal("SAVED"), revision: z.int().min(1) }),
      z.strictObject({ questionId: UuidSchema, outcome: z.literal("UNCHANGED"), revision: z.int().min(1) }),
      /** Another tab saved first: the server's answer replaces the tab's copy. */
      z.strictObject({ questionId: UuidSchema, outcome: z.literal("CONFLICT"), revision: z.int().min(1), answer: AnswerSchema }),
      /**
       * CONTROLLED mode (015/FR-013c, research F7): the answer grew faster than typing allows; the
       * stored answer and its revision (0 when none) stay as they were.
       */
      z.strictObject({ questionId: UuidSchema, outcome: z.literal("TYPING_LIMIT_EXCEEDED"), revision: z.int().min(0) }),
    ]),
  ),
});
export type SaveAnswersResult = z.infer<typeof SaveAnswersResultSchema>;

/** The pending answers go with the submission, under the same revision rule (research P9). */
export const SubmitAttemptRequestSchema = z.strictObject({
  answers: z.array(AnswerWithRevisionSchema).max(ACTIVITY_EXERCISES_MAX).refine(distinctQuestions, "DUPLICATE_QUESTION"),
});
export type SubmitAttemptRequest = z.infer<typeof SubmitAttemptRequestSchema>;
