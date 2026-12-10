import { centsToGrade, type WorkQuestionStudentView, type WorkStudentView } from "@repo/contracts";
import { byPosition, type WorkQuestionRecord, type WorkRecord, workQuestionType } from "../types";

function toStudentQuestion(question: WorkQuestionRecord): WorkQuestionStudentView {
  return {
    id: question.id,
    position: question.position,
    type: question.type,
    value: centsToGrade(question.valueCents),
    statement: question.statement,
    ...workQuestionType(question.type).studentFields(question),
  };
}

/**
 * What a student may see of a work (011/FR-033, research W14), built by copying the allowed
 * fields one by one — never by removing fields from the teacher view — so a new column stays
 * hidden from students until it is listed here or in its type. Served in 011 only by the teacher's
 * "Ver como aluno"; 012 serves the same builder to students.
 */
export function toWorkStudentView(record: WorkRecord): WorkStudentView {
  const base = { id: record.id, title: record.title, description: record.description, totalGrade: centsToGrade(record.totalGradeCents) };
  // 033/FR-006: a homework shows its statement; its criteria (names, descriptions, points) never reach a student.
  if (record.deliveryKind === "REPOSITORY") return { ...base, statement: record.statement ?? "", questions: [] };
  return { ...base, questions: byPosition(record.questions).map(toStudentQuestion) };
}
