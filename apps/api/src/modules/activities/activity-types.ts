import type { ActivityType, ReleaseMode } from "@repo/contracts";

/**
 * What differs by activity type (012 research P3, 013 K1), as a registry: a new type (the exams
 * spec's `EXAM`) is a new entry, never a branch spread through the services.
 */
export interface ActivityTypeDefinition {
  /** A grade split in hundredths and released by the teacher (ASSIGNMENT, EXAM), or fixed practice points (EXERCISE). */
  scoring: "GRADE" | "POINTS";
  /**
   * A period's end, `deadline` (032 research AP1): ASSIGNMENT and EXAM; an EXERCISE has only its
   * publication date. Never read as "is a work": the late rules follow `hasLatePolicy`, and an EXAM's
   * time only `status/exam-time.ts`.
   */
  hasDeadline: boolean;
  /** A late policy (ASSIGNMENT only, AP11): `REJECT` on every new work, `ACCEPT_MARKED` only legacy (AP2). */
  hasLatePolicy: boolean;
  /** One attempt submitted once (ASSIGNMENT), or numbered practice attempts where only the first conclusion scores. */
  attempts: "SINGLE" | "PRACTICE";
  /** Bank items an activity of this type takes. */
  sourceCount: { min: number; max: number };
  /**
   * The 015 options chosen by the teacher: CONTROLLED mode and the AI help (ASSIGNMENT); an EXERCISE is
   * always NORMAL with none (015/FR-002), an EXAM always CONTROLLED with none, set by the server (018 T3).
   */
  workOptions: boolean;
  /**
   * Who a new activity of this type is released to (016 research M2): only the students marked
   * present (ASSIGNMENT, done in class), or every ACTIVE enrollment (EXERCISE, free practice, 016/FR-007).
   */
  releaseMode: ReleaseMode;
  /**
   * How the student delivers (033 research RV1): answers to the questions in the platform, or the address of a GitHub
   * repository (HOMEWORK), whose criteria are graded only by the teacher.
   */
  delivery: "ANSWERS" | "REPOSITORY";
}

export const ACTIVITY_TYPES: { readonly [T in ActivityType]: ActivityTypeDefinition } = {
  ASSIGNMENT: { scoring: "GRADE", hasDeadline: true, hasLatePolicy: true, attempts: "SINGLE", sourceCount: { min: 1, max: 1 }, workOptions: true, releaseMode: "PRESENT_ONLY", delivery: "ANSWERS" },
  EXERCISE: { scoring: "POINTS", hasDeadline: false, hasLatePolicy: false, attempts: "PRACTICE", sourceCount: { min: 1, max: 10 }, workOptions: false, releaseMode: "ALL_ENROLLED", delivery: "ANSWERS" },
  EXAM: { scoring: "GRADE", hasDeadline: true, hasLatePolicy: false, attempts: "SINGLE", sourceCount: { min: 1, max: 1 }, workOptions: false, releaseMode: "PRESENT_ONLY", delivery: "ANSWERS" },
  HOMEWORK: { scoring: "GRADE", hasDeadline: true, hasLatePolicy: false, attempts: "SINGLE", sourceCount: { min: 1, max: 1 }, workOptions: false, releaseMode: "ALL_ENROLLED", delivery: "REPOSITORY" },
};
