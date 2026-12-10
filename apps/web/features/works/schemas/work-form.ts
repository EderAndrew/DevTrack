import {
  centsToGrade,
  type CreateWorkRequest,
  CreateWorkRequestSchema,
  distributeGrade,
  GradeStringSchema,
  gradeToCents,
  type ManualWorkStatus,
  type TestCaseVisibility,
  type UpdateWorkRequest,
  UpdateWorkRequestSchema,
  WORK_ALTERNATIVES_MIN,
  type WorkDeliveryKind,
  type WorkDifficulty,
  type WorkOrigin,
  type WorkQuestionInput,
  type WorkQuestionTeacherView,
  type WorkQuestionType,
  type WorkStatus,
  type WorkTeacherView,
} from "@repo/contracts";
import { z } from "zod";
import { INVALID_DATA } from "@/lib/forms/field-messages";

/** Labels of the work enums (011 contracts/web-ui.md). */
export const WORK_QUESTION_TYPE_LABELS: Record<WorkQuestionType, string> = {
  OPEN_ANSWER: "Pergunta e resposta",
  MULTIPLE_CHOICE: "Múltipla escolha",
  CODE: "Código",
  CRITERION: "Critério",
};
/** 033 contracts/web-ui.md: the bank's word for each kind (the badge and the filter). */
export const WORK_DELIVERY_KIND_LABELS: Record<WorkDeliveryKind, string> = {
  QUESTIONS: "Com questões",
  REPOSITORY: "Trabalho para casa",
};
export const WORK_DIFFICULTY_LABELS: Record<WorkDifficulty, string> = {
  BASIC: "Básico",
  INTERMEDIATE: "Intermediário",
  ADVANCED: "Avançado",
};
export const TEST_CASE_VISIBILITY_LABELS: Record<TestCaseVisibility, string> = {
  PUBLIC: "Pública",
  PRIVATE: "Privada",
};
export const WORK_STATUS_LABELS: Record<WorkStatus, string> = {
  DRAFT: "Rascunho",
  APPROVED: "Aprovado",
  ARCHIVED: "Arquivado",
};
export const WORK_ORIGIN_LABELS: Record<WorkOrigin, string> = {
  MANUAL: "Manual",
  AI_GENERATED: "Gerado por IA",
};

/** An alternative of the form; `key` is the form's own, so the "Correta" mark follows its alternative. */
export interface WorkAlternativeFormValue {
  key: string;
  text: string;
}

export interface WorkTestCaseFormValue {
  input: string;
  expectedOutput: string;
  visibility: TestCaseVisibility;
}

/**
 * One question card. Every type's fields live in the card, so switching the type keeps what was
 * typed; `toCreateWorkRequest` sends only the chosen type's. The correct alternative is the `key`
 * of the checked radio ("" while none is).
 */
export interface WorkQuestionFormValues {
  /** A saved question of the work being edited (its type can't change); absent for a new one. */
  questionId?: string;
  type: WorkQuestionType;
  statement: string;
  explanation: string;
  /** 0–3 of the work's topics. */
  topicItemIds: string[];
  expectedAnswer: string;
  rubric: string;
  alternatives: WorkAlternativeFormValue[];
  correctAlternative: string;
  isTrickQuestion: boolean;
  instructions: string;
  starterCode: string;
  expectedSolution: string;
  languageId: string;
  testCases: WorkTestCaseFormValue[];
}

/**
 * 033: one rubric criterion of a homework (research RV2), saved as a CRITERION question: its name, what is expected
 * (optional) and its own points, as typed ("2,5").
 */
export interface WorkCriterionFormValues {
  /** A saved criterion of the work being edited; absent for a new one. */
  questionId?: string;
  name: string;
  rubric: string;
  points: string;
}

export interface WorkFormValues {
  /** 033: chosen on creation, fixed after (`409 WORK_DELIVERY_KIND_FIXED`). */
  deliveryKind: WorkDeliveryKind;
  /** 033: the homework's statement (REPOSITORY only). */
  statement: string;
  /** 033: the homework's rubric, 1–10 criteria (REPOSITORY only); the total is their sum. */
  criteria: WorkCriterionFormValues[];
  subjectId: string;
  title: string;
  description: string;
  /** As typed: "0,50", "10" or "7.5". */
  totalGrade: string;
  difficulty: WorkDifficulty | "";
  /** The confirmed revision the topics come from ("" for none). */
  revisionId: string;
  /** 0–10 items of that revision, in the order they were checked. */
  topicItemIds: string[];
  questions: WorkQuestionFormValues[];
}

export const emptyWorkAlternative = (): WorkAlternativeFormValue => ({
  key: crypto.randomUUID(),
  text: "",
});
export const emptyTestCase = (): WorkTestCaseFormValue => ({
  input: "",
  expectedOutput: "",
  visibility: "PUBLIC",
});

export const emptyQuestion = (): WorkQuestionFormValues => ({
  type: "OPEN_ANSWER",
  statement: "",
  explanation: "",
  topicItemIds: [],
  expectedAnswer: "",
  rubric: "",
  alternatives: Array.from(
    { length: WORK_ALTERNATIVES_MIN },
    emptyWorkAlternative,
  ),
  correctAlternative: "",
  isTrickQuestion: false,
  instructions: "",
  starterCode: "",
  expectedSolution: "",
  languageId: "",
  testCases: [],
});

export const emptyCriterion = (): WorkCriterionFormValues => ({
  name: "",
  rubric: "",
  points: "",
});

export const emptyWork = (): WorkFormValues => ({
  deliveryKind: "QUESTIONS",
  statement: "",
  criteria: [emptyCriterion()],
  subjectId: "",
  title: "",
  description: "",
  totalGrade: "",
  difficulty: "",
  revisionId: "",
  topicItemIds: [],
  questions: [emptyQuestion()],
});

/** "0,50" → "0.50": the contract's grade takes a dot (research W3). */
export const gradeInput = (value: string) => value.trim().replace(",", ".");

/** "0.17" → "0,17": grades are shown with a comma. */
export const formatGrade = (grade: string) => grade.replace(".", ",");

/**
 * What each question is worth, as the server will record it (011/FR-011, research W4), or null
 * while the total isn't a valid grade or can't give 0,01 to each question.
 */
export function questionValues(
  totalGrade: string,
  count: number,
): string[] | null {
  const parsed = GradeStringSchema.safeParse(gradeInput(totalGrade));
  if (!parsed.success || count === 0 || gradeToCents(parsed.data) < count)
    return null;
  return distributeGrade(gradeToCents(parsed.data), count).map(centsToGrade);
}

/**
 * 033: the homework's "Nota máxima", the sum of the criteria's points in hundredths (never a float), or null while
 * any criterion's points aren't a valid grade.
 */
export function criteriaTotal(
  criteria: readonly WorkCriterionFormValues[],
): string | null {
  let cents = 0;
  for (const criterion of criteria) {
    const parsed = GradeStringSchema.safeParse(gradeInput(criterion.points));
    if (!parsed.success) return null;
    cents += gradeToCents(parsed.data);
  }
  return centsToGrade(cents);
}

const optional = (value: string) => (value.trim() === "" ? undefined : value);

function toQuestionInput(
  question: WorkQuestionFormValues,
  workTopics: ReadonlySet<string>,
): WorkQuestionInput {
  const common = {
    ...(question.questionId ? { id: question.questionId } : {}),
    statement: question.statement,
    explanation: optional(question.explanation),
    // A topic unchecked from the work leaves its questions too.
    topicItemIds: question.topicItemIds.filter((id) => workTopics.has(id)),
  };
  // Incomplete values are the contract's to refuse (the form validates with it before sending).
  if (question.type === "OPEN_ANSWER") {
    return {
      type: question.type,
      ...common,
      expectedAnswer: question.expectedAnswer,
      rubric: optional(question.rubric),
    } as WorkQuestionInput;
  }
  if (question.type === "MULTIPLE_CHOICE") {
    return {
      type: question.type,
      ...common,
      alternatives: question.alternatives.map((alternative) => ({
        text: alternative.text,
        isCorrect: alternative.key === question.correctAlternative,
      })),
      isTrickQuestion: question.isTrickQuestion,
    } as WorkQuestionInput;
  }
  return {
    type: question.type,
    ...common,
    instructions: optional(question.instructions),
    starterCode: optional(question.starterCode),
    expectedSolution: question.expectedSolution,
    languageId: optional(question.languageId),
    testCases: question.testCases,
  } as WorkQuestionInput;
}

/** The contract's body for the form: blank optional fields left out, the grade with a dot. */
export function toCreateWorkRequest(
  values: WorkFormValues,
  status: ManualWorkStatus,
): CreateWorkRequest {
  const topics =
    values.revisionId !== "" && values.topicItemIds.length > 0
      ? {
          syllabusRevisionId: values.revisionId,
          syllabusItemIds: values.topicItemIds,
        }
      : null;
  const workTopics = new Set(topics?.syllabusItemIds ?? []);
  if (values.deliveryKind === "REPOSITORY") {
    return {
      deliveryKind: "REPOSITORY",
      statement: values.statement,
      subjectId: values.subjectId,
      title: values.title,
      description: optional(values.description),
      difficulty: values.difficulty === "" ? null : values.difficulty,
      // The total is never typed: it is the criteria's sum (033 research RV2).
      totalGrade: criteriaTotal(values.criteria) ?? "",
      topics,
      questions: values.criteria.map((criterion) => ({
        ...(criterion.questionId ? { id: criterion.questionId } : {}),
        type: "CRITERION",
        statement: criterion.name,
        rubric: optional(criterion.rubric),
        value: gradeInput(criterion.points),
        topicItemIds: [],
      })),
      status,
    } as CreateWorkRequest;
  }
  return {
    subjectId: values.subjectId,
    title: values.title,
    description: optional(values.description),
    difficulty: values.difficulty === "" ? null : values.difficulty,
    totalGrade: gradeInput(values.totalGrade),
    topics,
    questions: values.questions.map((question) =>
      toQuestionInput(question, workTopics),
    ),
    status,
  } as CreateWorkRequest;
}

/** What a blank required field says; anything else the contract refuses is "Dados inválidos.". */
const EMPTY_MESSAGES: Record<string, string> = {
  subjectId: "Escolha a disciplina.",
  title: "Informe o título.",
  totalGrade: "Informe a nota total.",
  statement: "Informe o enunciado.",
  expectedAnswer: "Informe a resposta esperada.",
  text: "Informe o texto da alternativa.",
  expectedSolution: "Informe a solução esperada.",
  languageId: "Escolha a linguagem.",
  name: "Informe o nome do critério.",
  points: "Informe os pontos do critério.",
};
export const CRITERION_POINTS_MESSAGE =
  "Informe os pontos de 0,01 a 100,00, com até duas casas decimais.";
export const MAX_GRADE_MESSAGE =
  "A nota máxima (a soma dos pontos) precisa ficar entre 0,01 e 100,00.";
export const GRADE_FORMAT_MESSAGE =
  "Informe a nota de 0,01 a 100,00, com até duas casas decimais.";
export const BELOW_MINIMUM_MESSAGE =
  "A nota total precisa dar pelo menos 0,01 para cada questão.";
export const CORRECT_COUNT_MESSAGE = "Marque a alternativa correta.";
export const DUPLICATE_TEXT_MESSAGE =
  "As alternativas não podem repetir o mesmo texto.";
export const QUESTION_TOPICS_MESSAGE = "Escolha até 3 tópicos do trabalho.";

const isBlank = (value: unknown) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "");

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (value, key) =>
      value && typeof value === "object"
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined,
    input,
  );
}

/** 033: where an issue of a homework's body goes in the form (the criteria are the body's questions). */
function repositoryIssue(
  body: CreateWorkRequest,
  parts: (string | number)[],
): { path: (string | number)[]; message: string } | null {
  const [head, index, field] = parts;
  if (head === "totalGrade") return { path: ["criteriaTotal"], message: MAX_GRADE_MESSAGE };
  if (head !== "questions") return null;
  if (parts.length === 1) return { path: ["criteria"], message: INVALID_DATA };
  const criterion = body.questions[index as number] as
    | { statement?: string; value?: string }
    | undefined;
  if (field === "statement")
    return {
      path: ["criteria", index!, "name"],
      message: isBlank(criterion?.statement) ? EMPTY_MESSAGES.name! : INVALID_DATA,
    };
  if (field === "value")
    return {
      path: ["criteria", index!, "points"],
      message: isBlank(criterion?.value) ? EMPTY_MESSAGES.points! : CRITERION_POINTS_MESSAGE,
    };
  if (field === "rubric") return { path: ["criteria", index!, "rubric"], message: INVALID_DATA };
  return { path: ["criteria", index!, "name"], message: INVALID_DATA };
}

/** The form's path and message for one issue of the contract. */
function formIssue(
  body: CreateWorkRequest,
  path: readonly PropertyKey[],
  message: string,
): { path: (string | number)[]; message: string } {
  const parts = path.map((part) => part as string | number);
  const [head] = parts;
  if (body.deliveryKind === "REPOSITORY") {
    const repository = repositoryIssue(body, parts);
    if (repository) return repository;
  }
  if (head === "totalGrade") {
    const text = isBlank(body.totalGrade)
      ? EMPTY_MESSAGES.totalGrade!
      : message === "BELOW_MINIMUM_PER_QUESTION"
        ? BELOW_MINIMUM_MESSAGE
        : GRADE_FORMAT_MESSAGE;
    return { path: ["totalGrade"], message: text };
  }
  if (head === "topics")
    return { path: ["topicItemIds"], message: INVALID_DATA };
  if (head === "questions" && parts.length >= 3) {
    const [, index, field] = parts;
    if (field === "alternatives" && parts.length === 3) {
      const correct = message === "CORRECT_COUNT";
      return {
        path: [
          "questions",
          index!,
          correct ? "correctAlternative" : "alternatives",
        ],
        message: correct
          ? CORRECT_COUNT_MESSAGE
          : message === "DUPLICATE_TEXT"
            ? DUPLICATE_TEXT_MESSAGE
            : INVALID_DATA,
      };
    }
    if (field === "topicItemIds")
      return {
        path: ["questions", index!, "topicItemIds"],
        message: QUESTION_TOPICS_MESSAGE,
      };
  }
  const key = String(parts.at(-1));
  return {
    path: parts,
    message: isBlank(valueAt(body, path))
      ? (EMPTY_MESSAGES[key] ?? INVALID_DATA)
      : INVALID_DATA,
  };
}

/**
 * 033: while a criterion's points are invalid the "Nota máxima" can't be summed, so only the criterion's own error is
 * shown, never a second one on the total.
 */
function relevantIssues<Issue extends { path: readonly PropertyKey[] }>(
  values: WorkFormValues,
  issues: readonly Issue[],
): readonly Issue[] {
  if (values.deliveryKind !== "REPOSITORY" || criteriaTotal(values.criteria) !== null) return issues;
  return issues.filter((issue) => issue.path[0] !== "totalGrade");
}

/**
 * The form checked by the contract's `CreateWorkRequestSchema` (the same rules the API applies,
 * 011/FR-008), with each issue moved onto the form's field.
 */
export const workFormSchema = z
  .custom<WorkFormValues>()
  .superRefine((values, ctx) => {
    const body = toCreateWorkRequest(values, "DRAFT");
    const result = CreateWorkRequestSchema.safeParse(body);
    if (result.success) return;
    for (const issue of relevantIssues(values, result.error.issues)) {
      const { path, message } = formIssue(body, issue.path, issue.message);
      ctx.addIssue({ code: "custom", path, message });
    }
  });

/** The edit of a saved work (US5): the same checks with the contract's `UpdateWorkRequestSchema`. */
export const workEditFormSchema = z
  .custom<WorkFormValues>()
  .superRefine((values, ctx) => {
    const body = toUpdateWorkRequest(values, 1);
    const result = UpdateWorkRequestSchema.safeParse(body);
    if (result.success) return;
    for (const issue of relevantIssues(values, result.error.issues)) {
      const { path, message } = formIssue(
        body as unknown as CreateWorkRequest,
        issue.path,
        issue.message,
      );
      ctx.addIssue({ code: "custom", path, message });
    }
  });

/**
 * `PUT /works/:id` for the form (research W16): the whole work, each saved question with its id,
 * and the version it was read at. The subject never changes.
 */
export function toUpdateWorkRequest(
  values: WorkFormValues,
  version: number,
): UpdateWorkRequest {
  const body = toCreateWorkRequest(values, "DRAFT");
  return {
    // 033: a homework sends its kind back (the stored one) and its statement; a QUESTIONS work reads as before.
    ...(values.deliveryKind === "REPOSITORY"
      ? { deliveryKind: body.deliveryKind, statement: body.statement }
      : {}),
    title: body.title,
    description: body.description,
    difficulty: body.difficulty,
    totalGrade: body.totalGrade,
    topics: body.topics,
    questions: body.questions,
    version,
  } as UpdateWorkRequest;
}

const questionFormValues = (
  question: WorkQuestionTeacherView,
): WorkQuestionFormValues => {
  const alternatives = (question.alternatives ?? []).map((alternative) => ({
    key: crypto.randomUUID(),
    text: alternative.text,
    isCorrect: alternative.isCorrect,
  }));
  return {
    ...emptyQuestion(),
    questionId: question.id,
    type: question.type,
    statement: question.statement,
    explanation: question.explanation ?? "",
    topicItemIds: question.topicItemIds,
    expectedAnswer: question.expectedAnswer ?? "",
    rubric: question.rubric ?? "",
    ...(question.type === "MULTIPLE_CHOICE"
      ? {
          alternatives: alternatives.map(({ key, text }) => ({ key, text })),
          correctAlternative:
            alternatives.find((alternative) => alternative.isCorrect)?.key ??
            "",
        }
      : {}),
    isTrickQuestion: question.isTrickQuestion,
    instructions: question.instructions ?? "",
    starterCode: question.starterCode ?? "",
    expectedSolution: question.expectedSolution ?? "",
    languageId: question.language?.id ?? "",
    testCases: (question.testCases ?? []).map(
      ({ input, expectedOutput, visibility }) => ({
        input,
        expectedOutput,
        visibility,
      }),
    ),
  };
};

/** A saved work loaded into the form (`/trabalhos/[id]`), grades with a comma. */
export function workFormValues(work: WorkTeacherView): WorkFormValues {
  const repository = work.deliveryKind === "REPOSITORY";
  return {
    deliveryKind: work.deliveryKind,
    statement: work.statement ?? "",
    criteria: repository
      ? work.questions.map((question) => ({
          questionId: question.id,
          name: question.statement,
          rubric: question.rubric ?? "",
          points: formatGrade(question.value),
        }))
      : [emptyCriterion()],
    subjectId: work.subject.id,
    title: work.title,
    description: work.description ?? "",
    totalGrade: formatGrade(work.totalGrade),
    difficulty: work.difficulty ?? "",
    revisionId: work.syllabusRevisionId ?? "",
    topicItemIds: work.topics.map((topic) => topic.syllabusItemId),
    questions: repository
      ? [emptyQuestion()]
      : work.questions.map(questionFormValues),
  };
}
