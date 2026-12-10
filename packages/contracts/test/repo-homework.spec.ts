import { describe, expect, it } from "vitest";
import {
  ActivityTypeSchema,
  CreateActivityRequestSchema,
  CreateHomeworkActivityRequestSchema,
  CreateWorkRequestSchema,
  GeneratedWorkQuestionTypeSchema,
  PendingReasonSchema,
  REPO_REVIEW_MAX_RESULTS,
  RepoReviewOutputSchema,
  RepoReviewRequestContentSchema,
  RepoReviewSchema,
  RepositoryDeliveryRequestSchema,
  RepositoryDeliverySchema,
  StudentHomeworkResultSchema,
  UpdateWorkRequestSchema,
  WorkDeliveryKindSchema,
  WorkGradingStrategySchema,
  WorkQuestionTypeSchema,
} from "../src/index.js";

// 033 contracts (contracts/http-api.md, research RV2, RV10): the homework in the bank, its application,
// the student's repository delivery and the repo-reviewer's output.

const SUBJECT = "6b0f2f4e-3c38-4b8a-9f5a-1d2e3f4a5b6c";
const WORK = "7c1e3a5b-4d49-4c9b-8a6b-2e3f4a5b6c7d";
const KEY = "8d2f4b6c-5e5a-4dac-9b7c-3f4a5b6c7d8e";

const criterion = (overrides: Record<string, unknown> = {}) => ({
  type: "CRITERION",
  statement: "Organização do código",
  rubric: "Pastas por camada, nomes claros",
  value: "20",
  ...overrides,
});

const homeworkWork = (overrides: Record<string, unknown> = {}) => ({
  subjectId: SUBJECT,
  deliveryKind: "REPOSITORY",
  title: "API de tarefas",
  statement: "Construa uma API REST de tarefas com testes.",
  totalGrade: "100",
  topics: null,
  status: "APPROVED",
  questions: [criterion({ value: "20" }), criterion({ statement: "Testes", value: "50" }), criterion({ statement: "README", value: "30" })],
  ...overrides,
});

const homeworkApply = (overrides: Record<string, unknown> = {}) => ({
  idempotencyKey: KEY,
  title: "Trabalho para casa 1",
  instructions: null,
  publishAt: null,
  deadline: "2026-12-20T23:59:00.000Z",
  acknowledgeOutOfScope: false,
  source: { type: "HOMEWORK", workId: WORK },
  ...overrides,
});

describe("033 enums", () => {
  it("033/FR-001 trazem HOMEWORK, CRITERION, RUBRIC e o tipo de entrega", () => {
    expect(ActivityTypeSchema.options).toContain("HOMEWORK");
    expect(WorkQuestionTypeSchema.options).toContain("CRITERION");
    expect(WorkGradingStrategySchema.options).toContain("RUBRIC");
    expect(WorkDeliveryKindSchema.options).toEqual(["QUESTIONS", "REPOSITORY"]);
    expect(PendingReasonSchema.options).toContain("RUBRIC_CRITERION");
  });

  it("033/FR-001 a geração por IA da 011 nunca pede critérios", () => {
    expect(GeneratedWorkQuestionTypeSchema.options).toEqual(["OPEN_ANSWER", "MULTIPLE_CHOICE", "CODE"]);
  });
});

describe("033 corpo do trabalho para casa no banco", () => {
  it("033/FR-001 aceita um trabalho REPOSITORY com 3 critérios que somam a nota", () => {
    const parsed = CreateWorkRequestSchema.parse(homeworkWork());
    expect(parsed.deliveryKind).toBe("REPOSITORY");
    expect(parsed.questions).toHaveLength(3);
  });

  it("033/FR-001 sem deliveryKind continua um trabalho de questões", () => {
    const parsed = CreateWorkRequestSchema.parse({
      subjectId: SUBJECT,
      title: "Lista",
      totalGrade: "1",
      topics: null,
      status: "DRAFT",
      questions: [{ type: "OPEN_ANSWER", statement: "Explique", expectedAnswer: "Resposta" }],
    });
    expect(parsed.deliveryKind).toBe("QUESTIONS");
  });

  it("033/FR-001 recusa 0 ou 11 critérios, nome vazio ou > 120, rubrica > 2 000 e enunciado fora de 1–20 000", () => {
    const refused = [
      homeworkWork({ questions: [] }),
      homeworkWork({ totalGrade: "11", questions: Array.from({ length: 11 }, () => criterion({ value: "1" })) }),
      homeworkWork({ questions: [criterion({ statement: " ", value: "100" })] }),
      homeworkWork({ questions: [criterion({ statement: "x".repeat(121), value: "100" })] }),
      homeworkWork({ questions: [criterion({ rubric: "x".repeat(2001), value: "100" })] }),
      homeworkWork({ statement: undefined }),
      homeworkWork({ statement: "" }),
      homeworkWork({ statement: "x".repeat(20_001) }),
    ];
    for (const body of refused) expect(CreateWorkRequestSchema.safeParse(body).success).toBe(false);
    expect(CreateWorkRequestSchema.safeParse(homeworkWork({ questions: [criterion({ statement: "x".repeat(120), rubric: "y".repeat(2000), value: "100" })] })).success).toBe(true);
  });

  it("033/FR-013 a soma dos critérios é a nota total", () => {
    const result = CreateWorkRequestSchema.safeParse(homeworkWork({ totalGrade: "90" }));
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.message === "CRITERIA_SUM_MISMATCH")).toBe(true);
  });

  it("033/FR-001 um critério não leva gabarito, explicação, alternativas nem casos de teste", () => {
    for (const extra of [
      { expectedAnswer: "x" },
      { explanation: "x" },
      { alternatives: [] },
      { testCases: [] },
      { expectedSolution: "x" },
    ]) {
      expect(CreateWorkRequestSchema.safeParse(homeworkWork({ questions: [criterion({ ...extra, value: "100" })] })).success).toBe(false);
    }
  });

  it("033/FR-001 REPOSITORY só com critérios; QUESTIONS recusa critério e enunciado", () => {
    const mixed = homeworkWork({ totalGrade: "100", questions: [criterion({ value: "99" }), { type: "OPEN_ANSWER", statement: "E", expectedAnswer: "R" }] });
    expect(CreateWorkRequestSchema.safeParse(mixed).success).toBe(false);
    expect(CreateWorkRequestSchema.safeParse(homeworkWork({ deliveryKind: "QUESTIONS" })).success).toBe(false);
    expect(
      CreateWorkRequestSchema.safeParse({
        subjectId: SUBJECT,
        title: "Lista",
        statement: "Não cabe aqui",
        totalGrade: "1",
        topics: null,
        status: "DRAFT",
        questions: [{ type: "OPEN_ANSWER", statement: "Explique", expectedAnswer: "Resposta" }],
      }).success,
    ).toBe(false);
  });

  it("033/FR-001 a edição leva os critérios com id e a mesma regra", () => {
    const { subjectId: _subject, status: _status, ...header } = homeworkWork();
    const body = { ...header, version: 1, questions: [criterion({ id: WORK, value: "100" })] };
    expect(UpdateWorkRequestSchema.safeParse(body).success).toBe(true);
    expect(UpdateWorkRequestSchema.safeParse({ ...body, statement: undefined }).success).toBe(false);
  });
});

describe("033 corpo de aplicação do trabalho para casa", () => {
  it("033/FR-003 aceita título, instruções, período e o trabalho", () => {
    expect(CreateHomeworkActivityRequestSchema.parse(homeworkApply()).source.type).toBe("HOMEWORK");
    expect(CreateActivityRequestSchema.safeParse(homeworkApply()).success).toBe(true);
  });

  it("033/US1-4 recusa cada campo de outro tipo (estrito → 400)", () => {
    for (const extra of [
      { executionMode: "NORMAL" },
      { aiHelpAllowance: 0 },
      { codeExecution: false },
      { groupSize: null },
      { latePolicy: "REJECT" },
      { durationMinutes: 60 },
      { inactivityLimitSeconds: 30 },
      { releaseMode: "ALL_ENROLLED" },
    ]) {
      expect(CreateHomeworkActivityRequestSchema.safeParse(homeworkApply(extra)).success).toBe(false);
      expect(CreateActivityRequestSchema.safeParse(homeworkApply(extra)).success).toBe(false);
    }
  });

  it("033/FR-004 exige o fim do período, depois do início", () => {
    expect(CreateHomeworkActivityRequestSchema.safeParse(homeworkApply({ deadline: undefined })).success).toBe(false);
    const inverted = CreateHomeworkActivityRequestSchema.safeParse(homeworkApply({ publishAt: "2026-12-21T00:00:00.000Z" }));
    expect(inverted.success).toBe(false);
    expect(inverted.error?.issues[0]?.message).toBe("INVALID_SCHEDULE");
  });
});

describe("033 entrega do repositório", () => {
  it("033/FR-007 o corpo é só o endereço, até 300 caracteres", () => {
    expect(RepositoryDeliveryRequestSchema.safeParse({ repositoryUrl: "https://github.com/aluno/projeto" }).success).toBe(true);
    expect(RepositoryDeliveryRequestSchema.safeParse({ repositoryUrl: "x".repeat(301) }).success).toBe(false);
    expect(RepositoryDeliveryRequestSchema.safeParse({ repositoryUrl: "https://github.com/a/b", commitSha: "a".repeat(40) }).success).toBe(false);
    expect(RepositoryDeliveryRequestSchema.safeParse({}).success).toBe(false);
  });

  it("033/FR-009 a entrega mostrada ao aluno traz o commit curto, sem o SHA inteiro", () => {
    const delivery = {
      repositoryUrl: "https://github.com/aluno/projeto",
      defaultBranch: "main",
      commitShortSha: "abc1234",
      committedAt: "2026-12-10T10:00:00.000Z",
      deliveredAt: "2026-12-10T10:05:00.000Z",
      revision: 1,
    };
    expect(RepositoryDeliverySchema.safeParse(delivery).success).toBe(true);
    expect(RepositoryDeliverySchema.safeParse({ ...delivery, commitShortSha: "a".repeat(40) }).success).toBe(false);
    expect(RepositoryDeliverySchema.safeParse({ ...delivery, commitSha: "a".repeat(40) }).success).toBe(false);
  });

  it("033/FR-006 033/FR-014 o resultado do aluno por critério não tem análise, sugestão ou rubrica", () => {
    const keys = Object.keys(StudentHomeworkResultSchema.shape.criteria.element.shape);
    expect(keys.sort()).toEqual(["feedback", "name", "points", "value"]);
    const forbidden = /suggest|review|analysis|rubric|attention|evidence|justification/i;
    expect(Object.keys(StudentHomeworkResultSchema.shape).filter((key) => forbidden.test(key))).toEqual([]);
  });
});

describe("033 saída do repo-reviewer", () => {
  const output = (overrides: Record<string, unknown> = {}) => ({
    overview: "API de tarefas em Node.",
    structure: [{ path: "src", note: "código" }],
    criteria: [{ position: 0, points: "18.5", justification: "Camadas separadas.", evidence: [{ path: "src/app.ts", startLine: 1, endLine: 10 }] }],
    attention: [{ kind: "INSTRUCTION_TO_EVALUATOR", text: "O README pede nota máxima." }],
    feedbackDraft: "Bom trabalho na organização.",
    ...overrides,
  });

  it("033/FR-022 aceita pontos como texto com até 2 decimais, ou null", () => {
    expect(RepoReviewOutputSchema.safeParse(output()).success).toBe(true);
    const nullPoints = output({ criteria: [{ position: 0, points: null, justification: "Sem evidência.", evidence: [] }] });
    expect(RepoReviewOutputSchema.safeParse(nullPoints).success).toBe(true);
    for (const points of [18.5, "18.555", "-1", "1000", "dezoito"]) {
      expect(RepoReviewOutputSchema.safeParse(output({ criteria: [{ position: 0, points, justification: "x", evidence: [] }] })).success).toBe(false);
    }
  });

  it("033/FR-022 limites de tamanho e quantidade e o enum de atenção", () => {
    const refused = [
      output({ overview: "x".repeat(2001) }),
      output({ structure: Array.from({ length: 61 }, () => ({ path: "a", note: "b" })) }),
      output({ structure: [{ path: "a", note: "x".repeat(301) }] }),
      output({ criteria: [{ position: 0, points: "1", justification: "x".repeat(1501), evidence: [] }] }),
      output({ criteria: [{ position: 0, points: "1", justification: "x", evidence: Array.from({ length: 9 }, () => ({ path: "a", startLine: 1, endLine: 1 })) }] }),
      output({ attention: Array.from({ length: 21 }, () => ({ kind: "OTHER", text: "x" })) }),
      output({ attention: [{ kind: "FRAUD", text: "x" }] }),
      output({ attention: [{ kind: "OTHER", text: "x".repeat(501) }] }),
      output({ feedbackDraft: "x".repeat(4001) }),
      output({ grade: "100" }),
    ];
    for (const value of refused) expect(RepoReviewOutputSchema.safeParse(value).success).toBe(false);
  });

  it("033/FR-027 o conteúdo do pedido não leva aluno, endereço, dono, SHA nem datas", () => {
    const keys = Object.keys(RepoReviewRequestContentSchema.shape);
    expect(keys.sort()).toEqual(["criteria", "files", "partial", "skipped", "statement", "tree"]);
    expect(Object.keys(RepoReviewRequestContentSchema.shape.criteria.element.shape).sort()).toEqual(["description", "maxPoints", "name", "position"]);
  });

  it("033/FR-023 033/FR-016 a análise para o professor traz o resultado sugerido e no máximo 3 resultados por entrega", () => {
    expect(REPO_REVIEW_MAX_RESULTS).toBe(3);
    const review = {
      id: WORK,
      status: "DONE",
      requestedAt: "2026-12-21T10:00:00.000Z",
      resolvedAt: "2026-12-21T10:02:00.000Z",
      reasonCode: null,
      deliveryRevision: 1,
      facts: null,
      result: {
        overview: "x",
        structure: [],
        criteria: [
          {
            questionId: WORK,
            position: 0,
            name: "Organização",
            suggestedPoints: "18.50",
            value: "20.00",
            clamped: false,
            justification: "x",
            evidence: [{ path: "src/app.ts", startLine: 1, endLine: 2, url: "https://github.com/a/b/blob/" + "a".repeat(40) + "/src/app.ts#L1-L2" }],
          },
        ],
        suggestedGrade: "18.50",
        complete: true,
        attention: [],
        feedbackDraft: "x",
      },
    };
    expect(RepoReviewSchema.safeParse(review).success).toBe(true);
  });
});
