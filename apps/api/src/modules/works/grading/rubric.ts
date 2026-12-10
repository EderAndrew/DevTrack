import { type GradingStrategy, pendingTeacher } from "./strategy";

/**
 * `RUBRIC` (033 research RV2): a homework's criterion is graded only by the teacher, against the delivered repository.
 * Nothing is answered in the platform and no rule or AI decides it here; the repo-reviewer's suggestion lives apart and
 * never becomes a grading (033/FR-025).
 */
export const rubric: GradingStrategy<"RUBRIC"> = {
  key: "RUBRIC",
  grade: async (question) => pendingTeacher(question, "RUBRIC_CRITERION"),
};
