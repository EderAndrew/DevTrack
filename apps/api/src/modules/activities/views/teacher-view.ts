import {
  type ActivityAttendanceCounts,
  type ActivityExam,
  centsToGrade,
  type ExerciseRosterCounts,
  type RosterCounts,
  type RosterEntry,
  type TeacherActivity,
  type TeacherActivitySummary,
  type TeacherHomework,
  type TeacherQuestion,
} from "@repo/contracts";
import { type ActivityHeader, aiHelpAllowanceOf, nullableCents } from "../activity-query";
import { ACTIVITY_TYPES } from "../activity-types";
import { ActivityStateMachine } from "../activity.state-machine";
import { examTiming } from "../status/facts";
import { closesAt, startDeadline } from "../status/exam-time";
import type { ActivityQuestionRow } from "./rows";

/** The full snapshot question, with the answer key: teacher routes only (research P15). */
export function toTeacherQuestion(row: ActivityQuestionRow): TeacherQuestion {
  return {
    id: row.id,
    position: row.position,
    type: row.type,
    gradingStrategy: row.gradingStrategy,
    value: row.valueCents === null ? null : centsToGrade(row.valueCents),
    difficulty: row.difficulty,
    points: row.points,
    statement: row.statement,
    instructions: row.instructions,
    starterCode: row.starterCode,
    language: row.language && { id: row.language.id, name: row.language.name, highlight: row.language.highlight },
    expectedAnswer: row.expectedAnswer,
    rubric: row.rubric,
    expectedSolution: row.expectedSolution,
    explanation: row.explanation,
    isTrickQuestion: row.isTrickQuestion,
    alternatives: [...row.alternatives].sort((a, b) => a.position - b.position),
    testCases: [...row.testCases].sort((a, b) => a.position - b.position),
    topics: row.topics,
  };
}

/** The sum of an EXERCISE's points (013/FR-003); null for an ASSIGNMENT, which has a grade instead. */
const possiblePointsOf = (header: ActivityHeader): number | null =>
  ACTIVITY_TYPES[header.type].scoring === "POINTS" ? header.questions.reduce((sum, question) => sum + (question.points ?? 0), 0) : null;

/**
 * An EXAM's time for the teacher (018 research T3, T4), derived from the stored columns: the start
 * deadline and the latest end (both the period's end since 032, AP4), and the holds still waiting for
 * a decision. Null for the other types.
 */
function examOf(header: ActivityHeader, pendingDecisions: number): ActivityExam | null {
  if (header.type !== "EXAM") return null;
  const timing = examTiming(header);
  if (header.inactivityLimitSeconds === null) throw new Error("an EXAM has an inactivity limit (CHECK)");
  return {
    durationMinutes: timing.durationMinutes,
    inactivityLimitSeconds: header.inactivityLimitSeconds,
    startDeadline: startDeadline(timing).toISOString(),
    closesAt: closesAt(timing).toISOString(),
    pendingDecisions,
  };
}

/**
 * One line of the class's activity list; the phase by the server clock (research P4). An EXERCISE
 * has no grade, deadline or late policy, only its possible points (013/FR-013); an EXAM has its time
 * and, since 032, its period's end as `deadline`, with no late policy. `pendingDecisions` is the EXAM's
 * open holds, 0 for the others.
 */
export function toTeacherActivitySummary(
  header: ActivityHeader,
  roster: { counts: RosterCounts; exerciseCounts: ExerciseRosterCounts | null },
  now: Date,
  attendance: ActivityAttendanceCounts | null,
  pendingDecisions = 0,
  deliveredCount = 0,
): TeacherActivitySummary {
  const totalCents = nullableCents(header.totalGrade);
  return {
    id: header.id,
    type: header.type,
    executionMode: header.executionMode,
    aiHelp: { allowance: aiHelpAllowanceOf(header.aiHelpAllowance) },
    releaseMode: header.releaseMode,
    // 021: false for EXERCISE and EXAM by the CHECK (research Y1).
    codeExecution: header.codeExecutionAllowed,
    // 023: null for an individual work, EXERCISE and EXAM (CHECK, research U2).
    groupSize: header.groupSize,
    attendance,
    title: header.title,
    status: header.status,
    phase: ActivityStateMachine.phase(header.status, header.publishAt, now),
    publishAt: header.publishAt.toISOString(),
    deadline: header.deadline?.toISOString() ?? null,
    latePolicy: header.latePolicy,
    totalGrade: totalCents === null ? null : centsToGrade(totalCents),
    possiblePoints: possiblePointsOf(header),
    resultReleasedAt: header.resultReleasedAt?.toISOString() ?? null,
    counts: roster.counts,
    exerciseCounts: roster.exerciseCounts,
    exam: examOf(header, pendingDecisions),
    // 033: only a HOMEWORK has it, so the other types read exactly as before (the 023 pattern).
    ...(header.type === "HOMEWORK" ? { deliveredCount } : {}),
  };
}

/** 033: a HOMEWORK's statement and its criteria (the CRITERION questions), as copied at application. */
function homeworkOf(header: ActivityHeader, ordered: readonly ActivityQuestionRow[]): TeacherHomework {
  if (header.homeworkStatement === null) throw new Error("a HOMEWORK has a statement (CHECK)");
  return {
    statement: header.homeworkStatement,
    criteria: ordered.map((question) => {
      if (question.valueCents === null) throw new Error("a criterion has a value (CHECK)");
      return { id: question.id, position: question.position, name: question.statement, description: question.rubric, value: centsToGrade(question.valueCents) };
    }),
  };
}

/**
 * The teacher's activity: the summary, the whole snapshot with the answer key in position order,
 * the source it was copied from (exercises in the chosen order, or the exam) and the roster.
 */
export function toTeacherActivity(
  header: ActivityHeader,
  questions: readonly (ActivityQuestionRow & { sourceExerciseId: string | null })[],
  roster: { roster: RosterEntry[]; counts: RosterCounts; exerciseCounts: ExerciseRosterCounts | null },
  now: Date,
  attendance: ActivityAttendanceCounts | null,
  pendingDecisions = 0,
  deliveredCount = 0,
): TeacherActivity {
  const ordered = [...questions].sort((a, b) => a.position - b.position);
  return {
    ...toTeacherActivitySummary(header, roster, now, attendance, pendingDecisions, deliveredCount),
    ...(header.type === "HOMEWORK" ? { homework: homeworkOf(header, ordered) } : {}),
    instructions: header.instructions,
    version: header.version,
    outOfScopeTopicCount: header.outOfScopeTopicCount,
    source:
      header.sourceWorkId !== null
        ? { workId: header.sourceWorkId }
        : header.sourceExamId !== null
          ? { examId: header.sourceExamId }
          : { exerciseIds: ordered.flatMap((question) => (question.sourceExerciseId ? [question.sourceExerciseId] : [])) },
    questions: ordered.map(toTeacherQuestion),
    roster: roster.roster,
  };
}
