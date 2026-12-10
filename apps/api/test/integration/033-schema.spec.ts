import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "../../src/generated/prisma/client";
import { AiRecordsJob } from "../../src/modules/ai/retention/ai-records.job";
import { searchKey } from "../../src/platform/text/search-key";
import { createActivity, createAttemptRow, createClassWithStudents } from "../helpers/activities";
import { type AiTestApp, createAiExecution, createAiTestApp, resetAiDb } from "../helpers/ai";
import { createExam } from "../helpers/exams";
import { createUser, type TestUser } from "../helpers/factories";
import { createConfirmedSyllabus, createWork, createWorkGenerationRequest } from "../helpers/works";

const DAY = 86_400_000;
const SHA = "a".repeat(40);
const URL = "https://github.com/Aluno-1/projeto.final";

/**
 * 033 data-model.md, research RV1–RV3, RV6, RV8: what the PostgreSQL refuses by itself — the homework in the bank and
 * in the class, the criterion never answered, the deliveries as append-only facts and the life of an analysis.
 */
describe("033 o Trabalho para casa garantido pelo PostgreSQL", () => {
  let t: AiTestApp;
  let teacherId: string;
  let student: TestUser;
  let schoolClass: { id: string; teacherId: string };

  beforeAll(async () => {
    t = await createAiTestApp();
  });
  afterAll(() => t.close());

  beforeEach(async () => {
    await resetAiDb(t);
    teacherId = (await createUser(t, { roles: ["TEACHER"] })).id;
    const created = await createClassWithStudents(t, teacherId, { students: 1 });
    schoolClass = created.schoolClass;
    student = created.students[0]!;
  });

  /** A HOMEWORK with its student's delivered (SUBMITTED) attempt and submission. */
  const deliveredHomework = async () => {
    const homework = await createActivity(t, schoolClass, { type: "HOMEWORK" });
    const { attemptId, submissionId } = await createAttemptRow(t, homework.activity.id, student.id, { submission: {} });
    return { homework, attemptId, submissionId: submissionId! };
  };
  const delivery = (activityId: string, submissionId: string, overrides: Partial<Prisma.RepositoryDeliveryUncheckedCreateInput> = {}) =>
    t.prisma.repositoryDelivery.create({
      data: {
        submissionId,
        activityId,
        studentUserId: student.id,
        revision: 1,
        repositoryUrl: URL,
        defaultBranch: "main",
        commitSha: SHA,
        committedAt: new Date(Date.now() - DAY),
        deliveredAt: new Date(),
        ...overrides,
      },
    });
  const request = (activityId: string, submissionId: string, deliveryId: string, overrides: Partial<Prisma.RepoReviewRequestUncheckedCreateInput> = {}) =>
    t.prisma.repoReviewRequest.create({
      data: { activityId, submissionId, deliveryId, teacherUserId: teacherId, requestedAt: new Date(), ...overrides },
    });
  const done = { status: "DONE" as const, resolvedAt: new Date(), result: { overview: "ok" }, suggestedCents: 50, suggestionComplete: true };
  const unavailable = { status: "UNAVAILABLE" as const, resolvedAt: new Date(), reasonCode: "REPO_NOT_FOUND" };
  const failed = { status: "FAILED" as const, resolvedAt: new Date(), reasonCode: "AI_PROVIDER_ERROR" };

  describe("(a) o trabalho para casa no banco", () => {
    it("um trabalho REPOSITORY tem enunciado e só critérios; o tipo de entrega nunca muda", async () => {
      const work = await createWork(t, teacherId, { deliveryKind: "REPOSITORY", questions: [{ type: "CRITERION" }, { type: "CRITERION" }], totalGrade: "10.00" });
      expect(work.deliveryKind).toBe("REPOSITORY");
      expect(work.statement).not.toBeNull();
      expect(work.questions.map((q) => [q.type, q.gradingStrategy])).toEqual([
        ["CRITERION", "RUBRIC"],
        ["CRITERION", "RUBRIC"],
      ]);
      await expect(t.prisma.work.update({ where: { id: work.id }, data: { deliveryKind: "QUESTIONS", statement: null } })).rejects.toThrow(/delivery kind is immutable/);
      await expect(t.prisma.work.update({ where: { id: work.id }, data: { statement: null } })).rejects.toThrow(/works_statement_chk/);
    });

    it("o enunciado é obrigatório no REPOSITORY e proibido no QUESTIONS", async () => {
      await expect(createWork(t, teacherId, { deliveryKind: "REPOSITORY", statement: null })).rejects.toThrow(/works_statement_chk/);
      await expect(createWork(t, teacherId, { statement: "Enunciado" })).rejects.toThrow(/works_statement_chk/);
      await expect(createWork(t, teacherId, { deliveryKind: "REPOSITORY", statement: "x".repeat(20_001) })).rejects.toThrow(/works_statement_chk/);
    });

    it("REPOSITORY só com critérios e QUESTIONS sem critério (trigger diferido)", async () => {
      await expect(
        createWork(t, teacherId, { deliveryKind: "REPOSITORY", questions: [{ type: "CRITERION" }, { type: "MULTIPLE_CHOICE" }], totalGrade: "2.00" }),
      ).rejects.toThrow(/criteria among/);
      await expect(createWork(t, teacherId, { questions: [{ type: "CRITERION" }] })).rejects.toThrow(/criteria among/);
    });

    it("um trabalho gerado por IA é sempre QUESTIONS", async () => {
      const syllabus = await createConfirmedSyllabus(t, teacherId);
      const generated = await createWorkGenerationRequest(t, teacherId, syllabus);
      const base = { syllabus, origin: "AI_GENERATED" as const, generationRequestId: generated.id, status: "DRAFT" as const };
      await expect(createWork(t, teacherId, { ...base, deliveryKind: "REPOSITORY" })).rejects.toThrow(/works_delivery_kind_origin_chk/);
      await expect(createWork(t, teacherId, base)).resolves.toMatchObject({ deliveryKind: "QUESTIONS" });
    });

    it("o critério: nome de até 120, descrição de até 2 000, sem explicação nem gabarito", async () => {
      const base = { deliveryKind: "REPOSITORY" as const };
      await expect(createWork(t, teacherId, { ...base, questions: [{ type: "CRITERION", statement: "n".repeat(121) }] })).rejects.toThrow(/criterion_chk/);
      await expect(createWork(t, teacherId, { ...base, questions: [{ type: "CRITERION", rubric: "d".repeat(2_001) }] })).rejects.toThrow(/criterion_chk/);
      await expect(createWork(t, teacherId, { ...base, questions: [{ type: "CRITERION", explanation: "Explicação" }] })).rejects.toThrow(/criterion_chk/);
      const ok = await createWork(t, teacherId, { ...base, questions: [{ type: "CRITERION", statement: "n".repeat(120), rubric: null }] });
      expect(ok.questions[0]!.rubric).toBeNull();
    });

    it("uma prova nunca tem critério", async () => {
      const exam = await createExam(t, teacherId);
      await expect(
        t.prisma.$executeRaw`
          INSERT INTO exam_questions (exam_id, position, type, grading_strategy, statement, statement_search_key, value, difficulty, updated_at)
          VALUES (${exam.id}::uuid, 1, 'CRITERION', 'RUBRIC', 'Critério', ${searchKey("Critério")}, 1.00, 'BASIC', now())`,
      ).rejects.toThrow(/exam_questions_no_criterion_chk/);
    });
  });

  describe("(b) a atividade HOMEWORK", () => {
    it("aplicada com enunciado, término, nota e trabalho de origem, sem política de atraso, chamada, ajuda, código nem grupo", async () => {
      const { activity } = await createActivity(t, schoolClass, { type: "HOMEWORK" });
      expect(activity).toMatchObject({
        type: "HOMEWORK",
        executionMode: "NORMAL",
        aiHelpAllowance: 0,
        releaseMode: "ALL_ENROLLED",
        codeExecutionAllowed: false,
        groupSize: null,
        latePolicy: null,
        durationMinutes: null,
      });
      expect(activity.homeworkStatement).not.toBeNull();
      expect(activity.deadline).not.toBeNull();
      expect(activity.totalGrade).not.toBeNull();
      expect(activity.sourceWorkId).not.toBeNull();
    });

    it("cada opção proibida é recusada na inserção", async () => {
      const { activity } = await createActivity(t, schoolClass, { type: "HOMEWORK" });
      const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...row } = activity;
      const insert = (overrides: Partial<Prisma.ClassActivityUncheckedCreateInput>) =>
        t.prisma.classActivity.create({ data: { ...row, idempotencyKey: randomUUID(), ...overrides } as Prisma.ClassActivityUncheckedCreateInput });
      await expect(insert({ homeworkStatement: null })).rejects.toThrow(/homework_chk/);
      await expect(insert({ homeworkStatement: "x".repeat(20_001) })).rejects.toThrow(/homework_chk/);
      await expect(insert({ deadline: null })).rejects.toThrow(/type_fields_chk/);
      await expect(insert({ totalGrade: null })).rejects.toThrow(/type_fields_chk/);
      await expect(insert({ latePolicy: "REJECT" })).rejects.toThrow(/type_fields_chk/);
      await expect(insert({ sourceWorkId: null })).rejects.toThrow(/source_chk/);
      await expect(insert({ executionMode: "CONTROLLED" })).rejects.toThrow(/(execution_mode|homework)_chk/);
      await expect(insert({ aiHelpAllowance: 3 })).rejects.toThrow(/(ai_help_allowance|homework)_chk/);
      await expect(insert({ releaseMode: "PRESENT_ONLY" })).rejects.toThrow(/(release_mode|homework)_chk/);
      await expect(insert({ codeExecutionAllowed: true })).rejects.toThrow(/(code_execution_allowed|homework)_chk/);
      await expect(insert({ groupSize: 2 })).rejects.toThrow(/(group_size|homework)_chk/);
      await expect(insert({ durationMinutes: 30, inactivityLimitSeconds: 30 })).rejects.toThrow(/(exam|homework)_chk/);
      // A statement on any other type.
      const work = await createActivity(t, schoolClass);
      await expect(t.prisma.classActivity.update({ where: { id: work.activity.id }, data: { homeworkStatement: "x" } })).rejects.toThrow(
        /immutable|homework_chk/,
      );
    });

    it("o enunciado do trabalho para casa é imutável", async () => {
      const { activity } = await createActivity(t, schoolClass, { type: "HOMEWORK" });
      await expect(t.prisma.classActivity.update({ where: { id: activity.id }, data: { homeworkStatement: "Outro" } })).rejects.toThrow(
        /homework statement of activity/,
      );
      // The 032 period still changes.
      await expect(
        t.prisma.classActivity.update({ where: { id: activity.id }, data: { deadline: new Date(Date.now() + 9 * DAY) } }),
      ).resolves.toBeTruthy();
    });

    it("HOMEWORK ⇔ só critérios ⇔ trabalho REPOSITORY (trigger diferido)", async () => {
      await expect(createActivity(t, schoolClass, { type: "HOMEWORK", questions: [{ type: "MULTIPLE_CHOICE" }] })).rejects.toThrow(/criteria among/);
      await expect(createActivity(t, schoolClass, { questions: [{ type: "CRITERION" }] })).rejects.toThrow(/criteria among/);
      const questionsWork = await createWork(t, teacherId);
      await expect(
        createActivity(t, schoolClass, { type: "HOMEWORK", sourceWorkId: questionsWork.id, sourceSubjectId: questionsWork.subjectId }),
      ).rejects.toThrow(/cannot come from a work of kind QUESTIONS/);
      const repositoryWork = await createWork(t, teacherId, { deliveryKind: "REPOSITORY" });
      await expect(createActivity(t, schoolClass, { sourceWorkId: repositoryWork.id, sourceSubjectId: repositoryWork.subjectId })).rejects.toThrow(
        /cannot come from a work of kind REPOSITORY/,
      );
      const homework = await createActivity(t, schoolClass, {
        type: "HOMEWORK",
        questions: [
          { type: "CRITERION", valueCents: 300 },
          { type: "CRITERION", valueCents: 700 },
        ],
      });
      expect(homework.activity.totalGrade?.toFixed(2)).toBe("10.00");
    });
  });

  it("(c) um critério nunca é respondido na plataforma", async () => {
    const homework = await createActivity(t, schoolClass, { type: "HOMEWORK" });
    const { attemptId } = await createAttemptRow(t, homework.activity.id, student.id);
    await expect(
      t.prisma.activityAnswer.create({
        data: {
          attemptId,
          activityId: homework.activity.id,
          questionId: homework.questionIds[0]!,
          questionType: "CRITERION",
          text: "Resposta",
          revision: 1,
          savedAt: new Date(),
          savedByUserId: student.id,
        },
      }),
    ).rejects.toThrow(/activity_answers_shape_chk/);
  });

  describe("(d) as entregas do repositório", () => {
    it("só se acrescentam, numeradas sem salto, e nunca mudam nem somem", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const first = await delivery(homework.activity.id, submissionId);
      await expect(t.prisma.repositoryDelivery.update({ where: { id: first.id }, data: { commitSha: "b".repeat(40) } })).rejects.toThrow(/is a fact/);
      await expect(t.prisma.repositoryDelivery.delete({ where: { id: first.id } })).rejects.toThrow(/is a fact/);
      await expect(delivery(homework.activity.id, submissionId)).rejects.toThrow(/must be 2|Unique constraint/);
      await expect(delivery(homework.activity.id, submissionId, { revision: 3 })).rejects.toThrow(/must be 2/);
      const second = await delivery(homework.activity.id, submissionId, { revision: 2, commitSha: "b".repeat(40) });
      expect(second.revision).toBe(2);
    });

    it("a URL é a normalizada do GitHub e o SHA tem 40 dígitos hexadecimais", async () => {
      const { homework, submissionId } = await deliveredHomework();
      for (const repositoryUrl of [
        "https://gitlab.com/aluno/projeto",
        "http://github.com/aluno/projeto",
        "https://github.com/aluno/projeto/tree/main",
        "https://github.com/aluno/..",
        "https://github.com/-aluno/projeto",
        `https://github.com/aluno/${"r".repeat(101)}`,
      ]) {
        await expect(delivery(homework.activity.id, submissionId, { repositoryUrl })).rejects.toThrow(/repository_deliveries_url_chk/);
      }
      for (const commitSha of ["A".repeat(40), "a".repeat(39) + "g"]) {
        await expect(delivery(homework.activity.id, submissionId, { commitSha })).rejects.toThrow(/repository_deliveries_sha_chk/);
      }
    });

    it("só numa entrega de trabalho para casa, do próprio aluno", async () => {
      const work = await createActivity(t, schoolClass);
      const { submissionId } = await createAttemptRow(t, work.activity.id, student.id, { submission: {} });
      await expect(delivery(work.activity.id, submissionId!)).rejects.toThrow(/not a homework submission/);
      const { homework, submissionId: homeworkSubmission } = await deliveredHomework();
      const other = await createUser(t, { roles: ["STUDENT"] });
      await expect(delivery(homework.activity.id, homeworkSubmission, { studentUserId: other.id })).rejects.toThrow(/not a homework submission/);
    });
  });

  describe("(e) as análises", () => {
    it("nascem REQUESTED e vão a DONE, UNAVAILABLE ou FAILED; um estado final não muda", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const { id: deliveryId } = await delivery(homework.activity.id, submissionId);
      await expect(request(homework.activity.id, submissionId, deliveryId, { ...done })).rejects.toThrow(/born REQUESTED/);
      await expect(request(homework.activity.id, submissionId, deliveryId, { facts: { partial: false } })).rejects.toThrow(/born REQUESTED/);

      const first = await request(homework.activity.id, submissionId, deliveryId);
      await expect(request(homework.activity.id, submissionId, deliveryId)).rejects.toThrow(/Unique constraint|one_requested/);
      await expect(t.prisma.repoReviewRequest.update({ where: { id: first.id }, data: { result: { overview: "x" } } })).rejects.toThrow(
        /repo_review_requests_result_chk/,
      );
      await expect(t.prisma.repoReviewRequest.update({ where: { id: first.id }, data: { status: "DONE", resolvedAt: new Date() } })).rejects.toThrow(
        /repo_review_requests_result_chk/,
      );
      await t.prisma.repoReviewRequest.update({ where: { id: first.id }, data: done });
      for (const data of [failed, { ...unavailable }, { status: "REQUESTED" as const, resolvedAt: null }, { suggestedCents: 60 }]) {
        await expect(t.prisma.repoReviewRequest.update({ where: { id: first.id }, data })).rejects.toThrow(/final|_chk/);
      }
      await expect(t.prisma.repoReviewRequest.delete({ where: { id: first.id } })).rejects.toThrow(/cannot be deleted/);

      const second = await request(homework.activity.id, submissionId, deliveryId);
      await expect(t.prisma.repoReviewRequest.update({ where: { id: second.id }, data: { status: "FAILED", resolvedAt: new Date() } })).rejects.toThrow(
        /repo_review_requests_reason_chk/,
      );
      await t.prisma.repoReviewRequest.update({ where: { id: second.id }, data: failed });
      await expect(
        t.prisma.repoReviewRequest.update({ where: { id: second.id }, data: { teacherUserId: (await createUser(t, { roles: ["TEACHER"] })).id } }),
      ).rejects.toThrow(/keys of analysis/);
    });

    it("os fatos são gravados uma vez, só enquanto REQUESTED", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const { id: deliveryId } = await delivery(homework.activity.id, submissionId);
      const pending = await request(homework.activity.id, submissionId, deliveryId);
      await t.prisma.repoReviewRequest.update({ where: { id: pending.id }, data: { facts: { partial: false, commitCount: 3 } } });
      await expect(t.prisma.repoReviewRequest.update({ where: { id: pending.id }, data: { facts: { partial: true } } })).rejects.toThrow(/written once/);
      await t.prisma.repoReviewRequest.update({ where: { id: pending.id }, data: unavailable });
      const stored = await t.prisma.repoReviewRequest.findUniqueOrThrow({ where: { id: pending.id } });
      expect(stored.facts).toEqual({ partial: false, commitCount: 3 });
    });

    it("no máximo 3 resultados (DONE + UNAVAILABLE) por entrega; uma falha não conta", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const { id: deliveryId } = await delivery(homework.activity.id, submissionId);
      for (const final of [done, unavailable, failed, done]) {
        const row = await request(homework.activity.id, submissionId, deliveryId);
        await t.prisma.repoReviewRequest.update({ where: { id: row.id }, data: final });
      }
      const fourth = await request(homework.activity.id, submissionId, deliveryId);
      await expect(t.prisma.repoReviewRequest.update({ where: { id: fourth.id }, data: done })).rejects.toThrow(/already has 3 analyses/);
      await expect(t.prisma.repoReviewRequest.update({ where: { id: fourth.id }, data: unavailable })).rejects.toThrow(/already has 3 analyses/);
      await t.prisma.repoReviewRequest.update({ where: { id: fourth.id }, data: failed });
    });

    it("a análise é de uma entrega da própria submissão", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const { id: deliveryId } = await delivery(homework.activity.id, submissionId);
      const classmate = await createUser(t, { roles: ["STUDENT"] });
      const { submissionId: otherSubmission } = await createAttemptRow(t, homework.activity.id, classmate.id, { submission: {} });
      await expect(request(homework.activity.id, otherSubmission!, deliveryId)).rejects.toThrow(/repo_review_requests_delivery_fkey|Foreign key/);
    });

    it("a execução é gravada uma vez; o expurgo do ai-records zera o vínculo e mantém status, fatos e resultado", async () => {
      const { homework, submissionId } = await deliveredHomework();
      const { id: deliveryId } = await delivery(homework.activity.id, submissionId);
      const old = new Date(Date.now() - 400 * DAY);
      const execution = await createAiExecution(t, teacherId, "reference-l1", { status: "COMPLETED", createdAt: old });
      const other = await createAiExecution(t, teacherId, "reference-l1", { status: "COMPLETED", createdAt: old });
      const row = await request(homework.activity.id, submissionId, deliveryId);
      await t.prisma.repoReviewRequest.update({ where: { id: row.id }, data: { aiExecutionId: execution.id } });
      await expect(t.prisma.repoReviewRequest.update({ where: { id: row.id }, data: { aiExecutionId: other.id } })).rejects.toThrow(/set once/);
      await t.prisma.repoReviewRequest.update({ where: { id: row.id }, data: { facts: { partial: true } } });
      await t.prisma.repoReviewRequest.update({ where: { id: row.id }, data: done });

      const purged = await t.get(AiRecordsJob).run({ now: new Date(), batchSize: 100 } as Parameters<AiRecordsJob["run"]>[0]);
      expect(purged).toBeGreaterThanOrEqual(1);
      const kept = await t.prisma.repoReviewRequest.findUniqueOrThrow({ where: { id: row.id } });
      expect(kept).toMatchObject({ aiExecutionId: null, status: "DONE", facts: { partial: true }, result: done.result, suggestedCents: 50 });
    });
  });

  it("(f) a permissão ia.entregas.analisar existe e é só do professor", async () => {
    const rows = await t.prisma.$queryRaw<{ role: string }[]>`
      SELECT r.key AS role FROM role_permissions rp
      JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
      WHERE p.key = 'ia.entregas.analisar'`;
    expect(rows.map((row) => row.role)).toEqual(["TEACHER"]);
  });
});
