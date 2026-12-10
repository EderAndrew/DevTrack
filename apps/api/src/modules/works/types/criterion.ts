import { NO_TYPE_COLUMNS, type WorkQuestionTypeDefinition } from "./definition";

/**
 * Critério de rubrica (033 research RV2): a criterion of a homework (a REPOSITORY work). Its name is the statement, what
 * is expected the rubric, and it has its own value. It has no answer key: the teacher grades it against the delivered
 * repository (strategy RUBRIC), so it is always complete for the approval. A student never sees it as a question.
 */
export const CRITERION: WorkQuestionTypeDefinition<"CRITERION"> = {
  type: "CRITERION",
  gradingStrategy: "RUBRIC",
  violations: () => [],
  columns: (input) => ({ ...NO_TYPE_COLUMNS, rubric: input.rubric ?? null }),
  alternatives: () => [],
  testCases: () => [],
  answerKeyComplete: () => true,
  lacksTestCases: () => false,
  teacherFields: (record) => ({ rubric: record.rubric }),
  studentFields: () => ({}),
};
