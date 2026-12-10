import {
  type ActivityStatus,
  type AttemptParticipant,
  type ActivityType,
  type AttemptStatus,
  type ExerciseResult,
  centsToGrade,
  type EnrollmentStatus,
  type ExamEndReason,
  type ExerciseRosterCounts,
  type LatePolicy,
  type ReleaseMode,
  type RosterCounts,
  type RosterEntry,
} from "@repo/contracts";
import type { Tx } from "../../platform/database/transaction";
import { decimalToCents } from "./activity-query";
import { ACTIVITY_TYPES } from "./activity-types";
import { type ActivityFacts, assignmentSchedule, homeworkDeadline } from "./status/facts";
import { examEndOf, type PauseFacts, pauseTime } from "./status/pause-time";
import { deriveRosterStatus, type RosterPresence } from "./status/roster-status";

/** A student of the class as the roster reads it: ACTIVE, or REMOVED (kept when they have an attempt). */
export interface ClassStudent {
  studentUserId: string;
  name: string;
  enrollment: EnrollmentStatus;
}

export interface RosterAttempt {
  id: string;
  activityId: string;
  /** A participant of the attempt (023 research U5): its owner, or a member of its group. */
  studentUserId: string;
  /** 1 for an ASSIGNMENT; the practice attempt's number for an EXERCISE (013 K3). */
  number: number;
  status: AttemptStatus;
  startedAt: Date;
  submission: {
    submittedAt: Date;
    late: boolean;
    gradeCents: number;
    gradePartial: boolean;
    acceptedByTeacher: boolean;
    /** EXAM only (trigger): how the attempt ended (018 data-model). */
    endReason: ExamEndReason | null;
  } | null;
  /** EXERCISE: the results of a concluded attempt (013 K6); empty otherwise. */
  results: { result: ExerciseResult; points: number }[];
  /** The AI helps delivered in this attempt (015/FR-020: only DELIVERED count). */
  helpUsed: number;
  /** 016: the student's room exits in the attempt, as stored; their end and duration are derived (research M7). */
  pauses: PauseFacts[];
  /** 018 EXAM: the occurrences counted (gap-free ordinals, so their number is the last one). */
  occurrenceCount: number;
  /** 018 EXAM: a hold is open, "Encerrada por avisos — aguardando decisão" (research T8). */
  onHold: boolean;
  /** 023: every participant of the attempt, leader first, then by `joinedAt` (the owner alone when individual). */
  participants: AttemptParticipant[];
  /** 023: the attempt is a group's. */
  group: boolean;
}

/** 016: a presence in a `PRESENT_ONLY` activity (`activity_attendances`, research M9). */
export interface RosterAttendance {
  activityId: string;
  studentUserId: string;
  markedAt: Date;
}

export interface RosterActivity {
  id: string;
  type: ActivityType;
  status: ActivityStatus;
  /** The period's end of an ASSIGNMENT or EXAM (013 K1, 032). */
  deadline: Date | null;
  latePolicy: LatePolicy | null;
  released: boolean;
  /** 016: a `PRESENT_ONLY` work takes attendance, so a student never marked is ABSENT (FR-019). */
  releaseMode: ReleaseMode;
  /** The activity's `closed_at` or `cancelled_at`: an open pause ends there by derivation (016 M7). */
  endedAt: Date | null;
  /** EXAM only: the publication plus the start window (018 research T4); null for the others. */
  startDeadline: Date | null;
  /** EXAM only: an open pause ends at the attempt's end, by its duration or the period's end (018 research T11, 032). */
  durationMinutes: number | null;
}

/** One student's facts in the activity, by type (contracts/student-status.md). */
function rosterFacts(activity: RosterActivity, attempts: readonly RosterAttempt[], classActive: boolean, now: Date): ActivityFacts {
  const latest = attempts.at(-1) ?? null;
  if (activity.type === "EXERCISE") {
    const first = attempts[0] ?? null;
    return {
      type: "EXERCISE",
      activityStatus: activity.status,
      classActive,
      latestAttempt: latest && { number: latest.number, status: latest.status },
      awaitingCorrection: first !== null && first.results.some((row) => row.result === "PENDING_TEACHER"),
      now,
    };
  }
  const submission = latest?.submission ?? null;
  if (activity.type === "HOMEWORK") {
    return {
      type: "HOMEWORK",
      activityStatus: activity.status,
      deadline: homeworkDeadline(activity),
      classActive,
      submission: submission && { gradingComplete: !submission.gradePartial },
      released: activity.released,
      now,
    };
  }
  if (activity.type === "EXAM") {
    if (activity.startDeadline === null) throw new Error("an EXAM has a start deadline (CHECK)");
    return {
      type: "EXAM",
      activityStatus: activity.status,
      startDeadline: activity.startDeadline,
      classActive,
      attempt: latest && { status: latest.status },
      submission: submission && { endReason: submission.endReason, gradingComplete: !submission.gradePartial },
      released: activity.released,
      onHold: latest?.onHold ?? false,
      now,
    };
  }
  return {
    type: "ASSIGNMENT",
    activityStatus: activity.status,
    ...assignmentSchedule(activity),
    classActive,
    attempt: latest && { status: latest.status },
    submission: submission && { late: submission.late, gradingComplete: !submission.gradePartial },
    released: activity.released,
    now,
  };
}

/** The room exits of one attempt for the roster: how many, the derived time away and whether one is open (016/FR-019). */
function pausesOf(activity: RosterActivity, attempt: RosterAttempt | null, now: Date): RosterEntry["pauses"] {
  const submission = attempt?.submission ?? null;
  const context = {
    acceptedAt: submission?.acceptedByTeacher ? submission.submittedAt : null,
    activityEndedAt: activity.endedAt,
    examEndsAt: attempt && examEndOf(attempt.startedAt, activity),
  };
  const times = (attempt?.pauses ?? []).map((pause) => pauseTime(pause, context, now));
  return {
    count: times.length,
    secondsAway: times.reduce((sum, time) => sum + time.seconds, 0),
    open: times.some((time) => time.endedBy === null),
  };
}

/**
 * Each student's situation in one activity (FR-006, contracts/student-status.md): the students with
 * an ACTIVE enrollment, plus the removed ones who started it (their work stays visible to the
 * teacher), by name. The status is derived with the server clock on every read. For an EXERCISE the
 * row points to attempt 1 — the one that scores and that the teacher marks — with its points and the
 * answers waiting for a mark (013/FR-016). A work's row counts the AI helps delivered ("2 de 3",
 * 015/FR-024). Since 016 a row carries the time of the presence and the pauses, and a student of a
 * `PRESENT_ONLY` work never marked present is ABSENT, outside `missed` (FR-019, research M9).
 */
export function buildRoster(
  activity: RosterActivity,
  students: readonly ClassStudent[],
  attempts: readonly RosterAttempt[],
  attendances: readonly RosterAttendance[],
  classActive: boolean,
  now: Date,
): { roster: RosterEntry[]; counts: RosterCounts; exerciseCounts: ExerciseRosterCounts | null } {
  const byStudent = new Map<string, RosterAttempt[]>();
  for (const attempt of attempts.filter((a) => a.activityId === activity.id)) {
    byStudent.set(attempt.studentUserId, [...(byStudent.get(attempt.studentUserId) ?? []), attempt]);
  }
  for (const list of byStudent.values()) list.sort((a, b) => a.number - b.number);
  const markedAt = new Map(attendances.filter((row) => row.activityId === activity.id).map((row) => [row.studentUserId, row.markedAt]));
  const takesAttendance = activity.releaseMode === "PRESENT_ONLY";
  const exercise = activity.type === "EXERCISE";
  const workOptions = ACTIVITY_TYPES[activity.type].workOptions;
  const roster = students
    .filter((student) => student.enrollment === "ACTIVE" || byStudent.has(student.studentUserId))
    .map((student): RosterEntry => {
      const studentAttempts = byStudent.get(student.studentUserId) ?? [];
      const attempt = studentAttempts[0] ?? null;
      const submission = attempt?.submission ?? null;
      const results = attempt?.results ?? [];
      const marked = markedAt.get(student.studentUserId) ?? null;
      const presence: RosterPresence = !takesAttendance ? "NOT_REQUIRED" : marked ? "MARKED" : "NOT_MARKED";
      return {
        studentUserId: student.studentUserId,
        name: student.name,
        enrollment: student.enrollment,
        status: deriveRosterStatus(rosterFacts(activity, studentAttempts, classActive, now), presence),
        attemptId: attempt?.id ?? null,
        submittedAt: submission?.submittedAt.toISOString() ?? null,
        grade: submission ? centsToGrade(submission.gradeCents) : null,
        gradePartial: submission ? submission.gradePartial : null,
        pointsEarned: exercise ? results.reduce((sum, row) => sum + row.points, 0) : null,
        pendingMarks: exercise ? results.filter((row) => row.result === "PENDING_TEACHER").length : null,
        aiHelpUsed: workOptions ? (attempt?.helpUsed ?? 0) : null,
        markedAt: marked?.toISOString() ?? null,
        pauses: pausesOf(activity, attempt, now),
        // EXAM only (018/FR-018).
        occurrenceCount: activity.type === "EXAM" ? (attempt?.occurrenceCount ?? 0) : null,
        // 023/FR-020: every member's row points to the group attempt, so the web shows one line per attempt.
        participants: attempt?.participants ?? [],
        group: attempt?.group ?? false,
      };
    });
  const count = (status: RosterEntry["status"]) => roster.filter((entry) => entry.status === status).length;
  const active = roster.filter((entry) => entry.enrollment === "ACTIVE");
  return {
    roster,
    counts: {
      enrolled: students.filter((student) => student.enrollment === "ACTIVE").length,
      inProgress: count("IN_PROGRESS"),
      // An EXAM's attempt also ends by the time or a decision (018): every submission on time counts.
      submitted: roster.filter((entry) => entry.submittedAt !== null && entry.status !== "SUBMITTED_LATE").length,
      submittedLate: count("SUBMITTED_LATE"),
      missed: count("MISSED"),
      pendingGrading: roster.filter((entry) => entry.gradePartial === true).length,
    },
    // "Concluíram: 12 de 30" counts the class's students; a mark waits whoever wrote the answer.
    exerciseCounts: exercise
      ? {
          completed: active.filter((entry) => entry.status === "COMPLETED").length,
          pendingMarks: roster.filter((entry) => (entry.pendingMarks ?? 0) > 0).length,
        }
      : null,
  };
}

/**
 * The class's students (one row each: ACTIVE wins over an older REMOVED enrollment), the attempts
 * of these activities with their pauses, and their presences (016), in three queries whatever the
 * number of activities. The attendance table is read here, never through `attendance` (research M1).
 */
export async function loadRosterData(
  db: Tx,
  classId: string,
  activityIds: readonly string[],
): Promise<{ students: ClassStudent[]; attempts: RosterAttempt[]; attendances: RosterAttendance[] }> {
  const enrollments = await db.enrollment.findMany({
    where: { cohort: { classes: { some: { id: classId } } } },
    select: { studentUserId: true, status: true, student: { select: { user: { select: { name: true } } } } },
  });
  const students = new Map<string, ClassStudent>();
  for (const row of enrollments) {
    const current = students.get(row.studentUserId);
    if (current?.enrollment === "ACTIVE") continue;
    students.set(row.studentUserId, { studentUserId: row.studentUserId, name: row.student.user.name, enrollment: row.status });
  }
  const attempts =
    activityIds.length === 0
      ? []
      : await db.activityAttempt.findMany({
          where: { activityId: { in: [...activityIds] } },
          select: {
            id: true,
            activityId: true,
            studentUserId: true,
            participants: {
              orderBy: [{ joinedAt: "asc" }, { studentUserId: "asc" }],
              select: { studentUserId: true, student: { select: { user: { select: { name: true } } } } },
            },
            group: { select: { leaderUserId: true } },
            number: true,
            status: true,
            startedAt: true,
            submission: { select: { submittedAt: true, late: true, grade: true, gradePartial: true, acceptedById: true, endReason: true } },
            results: { select: { result: true, points: true } },
            pauses: { orderBy: { startedAt: "asc" }, select: { studentUserId: true, startedAt: true, releasedAt: true } },
            _count: { select: { helpRequests: { where: { status: "DELIVERED" } }, occurrences: true } },
            holds: { where: { resolution: null }, select: { id: true } },
          },
        });
  const attendances =
    activityIds.length === 0
      ? []
      : await db.activityAttendance.findMany({
          where: { activityId: { in: [...activityIds] } },
          select: { activityId: true, studentUserId: true, markedAt: true },
        });
  return {
    attendances,
    students: [...students.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR") || a.studentUserId.localeCompare(b.studentUserId)),
    // One row per participant: a group member's situation is the group attempt's, their pauses their own (023 U5).
    attempts: attempts.flatMap(({ _count, holds, participants, pauses, group, ...attempt }) => {
      const people = orderedParticipants(participants, group?.leaderUserId ?? attempt.studentUserId);
      return participants.map(({ studentUserId }) => ({
        ...attempt,
        participants: people,
        group: group !== null,
        studentUserId,
        pauses: pauses.filter((pause) => pause.studentUserId === studentUserId).map(({ startedAt, releasedAt }) => ({ startedAt, releasedAt })),
        helpUsed: _count.helpRequests,
        occurrenceCount: _count.occurrences,
        onHold: holds.length > 0,
        submission: attempt.submission && {
          submittedAt: attempt.submission.submittedAt,
          late: attempt.submission.late,
          gradeCents: decimalToCents(attempt.submission.grade),
          gradePartial: attempt.submission.gradePartial,
          acceptedByTeacher: attempt.submission.acceptedById !== null,
          endReason: attempt.submission.endReason,
        },
      }));
    }),
  };
}

/** The participants as the teacher sees them: leader first, then by `joinedAt` (the rows come in that order). */
export function orderedParticipants(
  rows: readonly { studentUserId: string; student: { user: { name: string } } }[],
  leaderId: string,
): AttemptParticipant[] {
  const people = rows.map((row) => ({ id: row.studentUserId, name: row.student.user.name, isLeader: row.studentUserId === leaderId }));
  return [...people.filter((person) => person.isLeader), ...people.filter((person) => !person.isLeader)];
}
