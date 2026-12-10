import { randomUUID } from "node:crypto";
import type { TeacherActivity, TeacherActivitySummary, WorkPage, WorkTeacherView } from "@repo/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getRoom, markPresent } from "../helpers/attendance";
import { applyWork, createClassWithStudents, createCompletedTopics } from "../helpers/activities";
import { DAY, FixedClock } from "../helpers/clock";
import { getExamMonitor } from "../helpers/exams";
import { createUser, loginAs, type TestUser } from "../helpers/factories";
import { api, createTestApp, resetDb, type TestApp } from "../helpers/test-app";
import { type ConfirmedSyllabus, createConfirmedSyllabus, createWork, toUpdateBody, type WorkFixture } from "../helpers/works";

/**
 * 033/US1 — the teacher creates a "Trabalho para casa" in the bank (a REPOSITORY work: a statement and a rubric of
 * 1–10 criteria whose points sum to the grade) and applies it with a 032 period to every enrolled student, without
 * attendance (033/FR-001–FR-005, research RV1, RV2, RV13).
 */

const START = "2026-12-10T12:00:00.000Z";
const STATEMENT = "Construa uma API REST de tarefas com testes. MARCADOR-ENUNCIADO-033";
const iso = (clock: FixedClock, offset: number) => new Date(clock.now().getTime() + offset).toISOString();

/** Three criteria of 20, 50 and 30 points (the spec's independent test). */
const CRITERIA = [
  { type: "CRITERION", statement: "Funcionalidades", rubric: "CRUD completo de tarefas. MARCADOR-RUBRICA-033", value: "20" },
  { type: "CRITERION", statement: "Testes", rubric: "Testes automatizados das rotas.", value: "50" },
  { type: "CRITERION", statement: "Organização", rubric: null, value: "30" },
];

describe("033/US1 professor cria e aplica um Trabalho para casa com rubrica", () => {
  let t: TestApp;
  let clock: FixedClock;
  let teacher: TestUser;
  let client: ReturnType<typeof api>;
  let syllabus: ConfirmedSyllabus;
  let classId: string;
  let students: TestUser[];

  const homeworkBody = (overrides: Record<string, unknown> = {}) => ({
    subjectId: syllabus.subject.id,
    deliveryKind: "REPOSITORY",
    statement: STATEMENT,
    title: "API de tarefas",
    description: null,
    difficulty: null,
    totalGrade: "100",
    topics: null,
    questions: CRITERIA,
    status: "APPROVED",
    ...overrides,
  });

  const applyHomework = (workId: string, overrides: Record<string, unknown> = {}) =>
    client.post(`/api/classes/${classId}/activities`, {
      idempotencyKey: randomUUID(),
      source: { type: "HOMEWORK", workId },
      title: "Trabalho para casa 1",
      instructions: "Entregue o repositório público.",
      publishAt: null,
      deadline: iso(clock, 7 * DAY),
      acknowledgeOutOfScope: false,
      ...overrides,
    });

  const homeworkWork = (status: "APPROVED" | "DRAFT" = "APPROVED") =>
    createWork(t, teacher.id, {
      syllabus,
      status,
      deliveryKind: "REPOSITORY",
      totalGrade: "100.00",
      questions: [
        { type: "CRITERION", statement: "Funcionalidades", rubric: "CRUD completo." },
        { type: "CRITERION", statement: "Testes", rubric: "Testes das rotas." },
      ],
    });

  beforeAll(async () => {
    clock = new FixedClock(START);
    t = await createTestApp({ clock });
  });
  afterAll(() => t.close());

  beforeEach(async () => {
    await resetDb(t.prisma);
    clock.set(START);
    teacher = await createUser(t, { roles: ["TEACHER"] });
    client = api(t, { cookie: await loginAs(t, teacher) });
    syllabus = await createConfirmedSyllabus(t, teacher.id);
    const scene = await createClassWithStudents(t, teacher.id, { subjectId: syllabus.subject.id, students: 2 });
    classId = scene.schoolClass.id;
    students = scene.students;
    await createCompletedTopics(t, classId, syllabus.revision.id, syllabus.itemIds.slice(0, 3));
  });

  describe("banco", () => {
    it("033/US1-1 cria o trabalho para casa com enunciado e 3 critérios (20 + 50 + 30): nota 100, tipo no banco e work.created com deliveryKind", async () => {
      const res = await client.post("/api/works", homeworkBody());
      expect(res.status).toBe(201);
      const work = res.body as WorkTeacherView;
      expect(work).toMatchObject({ deliveryKind: "REPOSITORY", statement: STATEMENT, totalGrade: "100.00", questionCount: 3, status: "APPROVED" });
      // Each criterion keeps its own points (never the even split of a QUESTIONS work).
      expect(work.questions.map((q) => [q.type, q.gradingStrategy, q.statement, q.rubric, q.value])).toEqual([
        ["CRITERION", "RUBRIC", "Funcionalidades", "CRUD completo de tarefas. MARCADOR-RUBRICA-033", "20.00"],
        ["CRITERION", "RUBRIC", "Testes", "Testes automatizados das rotas.", "50.00"],
        ["CRITERION", "RUBRIC", "Organização", null, "30.00"],
      ]);

      const page = (await client.get("/api/works")).body as WorkPage;
      expect(page.items.map((item) => [item.id, item.deliveryKind])).toEqual([[work.id, "REPOSITORY"]]);
      // The bank's filter by type ("Trabalho para casa").
      const questionsWork = await createWork(t, teacher.id, { syllabus });
      const homeworks = (await client.get("/api/works?deliveryKind=REPOSITORY")).body as WorkPage;
      expect(homeworks.items.map((item) => item.id)).toEqual([work.id]);
      const others = (await client.get("/api/works?deliveryKind=QUESTIONS")).body as WorkPage;
      expect(others.items.map((item) => [item.id, item.deliveryKind])).toEqual([[questionsWork.id, "QUESTIONS"]]);

      const event = await t.prisma.auditEvent.findFirstOrThrow({ where: { type: "work.created", targetId: work.id } });
      expect(event.metadata).toMatchObject({ deliveryKind: "REPOSITORY", questionCount: 3, types: { CRITERION: 3 } });
      // The statement and the rubric never reach the audit trail (033 contracts/audit-events.md).
      expect(JSON.stringify(event.metadata)).not.toMatch(/MARCADOR-(ENUNCIADO|RUBRICA)-033|Funcionalidades/);
    });

    it("033/US1-1 033/FR-001 edita enunciado e pontos de um critério; o tipo de entrega é fixo (409 WORK_DELIVERY_KIND_FIXED)", async () => {
      const created = (await client.post("/api/works", homeworkBody())).body as WorkTeacherView;
      const body = toUpdateBody(created);
      const edited = await client.put(`/api/works/${created.id}`, {
        ...body,
        statement: "Novo enunciado",
        totalGrade: "90.00",
        questions: body.questions.map((question, index) => (index === 0 ? { ...question, value: "10.00" } : question)),
      });
      expect(edited.status).toBe(200);
      expect((edited.body as WorkTeacherView).statement).toBe("Novo enunciado");
      expect((edited.body as WorkTeacherView).questions.map((q) => q.value)).toEqual(["10.00", "50.00", "30.00"]);
      const event = await t.prisma.auditEvent.findFirstOrThrow({ where: { type: "work.edited", targetId: created.id } });
      expect(event.metadata).toMatchObject({ deliveryKind: "REPOSITORY", fields: ["totalGrade", "statement", "questions"] });

      // Only the points of one criterion move between two others: the total stays and the save still happens.
      const again = edited.body as WorkTeacherView;
      const moved = toUpdateBody(again);
      const swap = await client.put(`/api/works/${created.id}`, {
        ...moved,
        questions: moved.questions.map((question, index) => (index === 1 ? { ...question, value: "30.00" } : index === 2 ? { ...question, value: "50.00" } : question)),
      });
      expect(swap.status).toBe(200);
      expect((swap.body as WorkTeacherView).questions.map((q) => q.value)).toEqual(["10.00", "30.00", "50.00"]);

      const latest = swap.body as WorkTeacherView;
      const kind = await client.put(`/api/works/${created.id}`, {
        ...toUpdateBody(latest),
        deliveryKind: "QUESTIONS",
        statement: undefined,
        totalGrade: "1.00",
        questions: [{ type: "OPEN_ANSWER", statement: "Explique.", expectedAnswer: "Resposta.", rubric: null, explanation: null }],
      });
      expect(kind.status).toBe(409);
      expect(kind.body.code).toBe("WORK_DELIVERY_KIND_FIXED");
    });

    it("033/US1-2 033/FR-001 recusa sem enunciado, sem critério, com 11 critérios, critério sem nome ou com 0 pontos, nota acima do limite e tipos misturados; nada é salvo", async () => {
      const eleven = Array.from({ length: 11 }, (_, index) => ({ type: "CRITERION", statement: `Critério ${index + 1}`, value: "1" }));
      const refused: Record<string, unknown>[] = [
        { statement: undefined },
        { statement: "   " },
        { questions: [] },
        { questions: eleven, totalGrade: "11" },
        { questions: [{ ...CRITERIA[0], statement: "" }, CRITERIA[1], CRITERIA[2]] },
        { questions: [{ ...CRITERIA[0], value: "0" }, CRITERIA[1], CRITERIA[2]], totalGrade: "80" },
        { questions: [{ ...CRITERIA[0], value: "60" }, { ...CRITERIA[1], value: "50" }], totalGrade: "110" },
        // The points must sum to the grade.
        { totalGrade: "99" },
        // A REPOSITORY work has only criteria; a criterion has no answer key.
        { questions: [...CRITERIA.slice(0, 2), { type: "OPEN_ANSWER", statement: "Explique.", expectedAnswer: "R.", value: "30" }] },
        { questions: [{ ...CRITERIA[0], expectedAnswer: "gabarito" }, CRITERIA[1], CRITERIA[2]] },
        // A QUESTIONS work takes neither a statement nor a criterion.
        { deliveryKind: "QUESTIONS" },
        { deliveryKind: undefined },
      ];
      for (const overrides of refused) {
        const res = await client.post("/api/works", homeworkBody(overrides));
        expect(res.status, JSON.stringify(overrides)).toBe(400);
      }
      expect(await t.prisma.work.count()).toBe(0);
      expect(await t.prisma.auditEvent.count({ where: { type: "work.created" } })).toBe(0);
    });
  });

  describe("aplicação", () => {
    it("033/US1-3 033/FR-002 033/FR-003 aplica de agora a +7 dias: cópia do enunciado e da rubrica imune a edições do banco, todos os matriculados veem, sem chamada", async () => {
      const work = (await client.post("/api/works", homeworkBody())).body as WorkTeacherView;
      const res = await applyHomework(work.id);
      expect(res.status).toBe(201);
      const activity = res.body as TeacherActivity;
      expect(activity).toMatchObject({
        type: "HOMEWORK",
        executionMode: "NORMAL",
        aiHelp: { allowance: 0 },
        releaseMode: "ALL_ENROLLED",
        codeExecution: false,
        groupSize: null,
        attendance: null,
        latePolicy: null,
        totalGrade: "100.00",
        deadline: iso(clock, 7 * DAY),
        source: { workId: work.id },
        deliveredCount: 0,
      });
      expect(activity.homework).toEqual({
        statement: STATEMENT,
        criteria: activity.questions.map((question) => ({
          id: question.id,
          position: question.position,
          name: question.statement,
          description: question.rubric,
          value: question.value,
        })),
      });
      expect(activity.homework!.criteria.map((criterion) => [criterion.name, criterion.value])).toEqual([
        ["Funcionalidades", "20.00"],
        ["Testes", "50.00"],
        ["Organização", "30.00"],
      ]);
      expect(activity.roster.map((entry) => entry.status)).toEqual(["NOT_STARTED", "NOT_STARTED"]);

      const published = await t.prisma.auditEvent.findFirstOrThrow({ where: { type: "activity.published", targetId: activity.id } });
      expect(published.metadata).toMatchObject({ type: "HOMEWORK", sourceWorkId: work.id, criteriaCount: 3, totalCents: 10_000, releaseMode: "ALL_ENROLLED" });
      expect(published.metadata).not.toHaveProperty("latePolicy");

      // A later edit of the bank never reaches the applied activity (the snapshot).
      const update = await client.put(`/api/works/${work.id}`, {
        ...toUpdateBody(work),
        statement: "Outro enunciado",
        questions: toUpdateBody(work).questions.map((question, index) => (index === 0 ? { ...question, statement: "Renomeado" } : question)),
      });
      expect(update.status).toBe(200);
      const again = (await client.get(`/api/classes/${classId}/activities/${activity.id}`)).body as TeacherActivity;
      expect(again.homework!.statement).toBe(STATEMENT);
      expect(again.homework!.criteria[0]!.name).toBe("Funcionalidades");

      // Every ACTIVE student sees it in "Minhas atividades" and opens it, without any attendance.
      for (const student of students) {
        const own = api(t, { cookie: await loginAs(t, student) });
        const list = await own.get("/api/me/activities");
        expect(list.status).toBe(200);
        expect(list.body.items.map((item: { id: string; type: string; status: string }) => [item.id, item.type, item.status])).toEqual([
          [activity.id, "HOMEWORK", "PENDING"],
        ]);
        const detail = await own.get(`/api/me/activities/${activity.id}`);
        expect(detail.status).toBe(200);
        expect(detail.body).toMatchObject({ type: "HOMEWORK", homeworkStatement: STATEMENT, questions: [], result: null, delivery: null, homeworkResult: null });
        // 033/FR-006: nothing of the rubric before the release.
        expect(JSON.stringify(detail.body)).not.toMatch(/MARCADOR-RUBRICA-033|Funcionalidades|Organização/);
      }
      expect(await t.prisma.activityAttendance.count({ where: { activityId: activity.id } })).toBe(0);
    });

    it("033/US1-4 033/FR-004 cada campo proibido no corpo → 400 e nada criado; trabalho com questões → 422 WORK_NOT_HOMEWORK; trabalho para casa como ASSIGNMENT → 422 WORK_IS_HOMEWORK", async () => {
      const homework = await homeworkWork();
      const forbidden: Record<string, unknown>[] = [
        { executionMode: "CONTROLLED" },
        { executionMode: "NORMAL" },
        { aiHelpAllowance: 3 },
        { codeExecution: false },
        { groupSize: 2 },
        { latePolicy: "REJECT" },
        { durationMinutes: 60 },
        { inactivityLimitSeconds: 30 },
        { releaseMode: "PRESENT_ONLY" },
        { attendance: true },
      ];
      for (const overrides of forbidden) {
        const res = await applyHomework(homework.id, overrides);
        expect(res.status, JSON.stringify(overrides)).toBe(400);
      }
      // 032: the period's end is required.
      expect((await applyHomework(homework.id, { deadline: undefined })).status).toBe(400);
      expect(await t.prisma.classActivity.count()).toBe(0);

      const questionsWork: WorkFixture = await createWork(t, teacher.id, { syllabus });
      const notHomework = await applyHomework(questionsWork.id);
      expect(notHomework.status).toBe(422);
      expect(notHomework.body.code).toBe("WORK_NOT_HOMEWORK");
      const asAssignment = await applyWork(client, classId, homework.id, { attendance: "NONE" });
      expect(asAssignment.status).toBe(422);
      expect(asAssignment.body.code).toBe("WORK_IS_HOMEWORK");
      // A homework of the bank still needs the approval of any applied work.
      const draft = await homeworkWork("DRAFT");
      expect((await applyHomework(draft.id)).body.code).toBe("SOURCE_NOT_APPROVED");
      expect(await t.prisma.classActivity.count()).toBe(0);
    });

    it("033/US1-4 033/FR-004 período 032: fim antes do início → 422 INVALID_SCHEDULE; o PATCH aceita só título, instruções, início agendado e fim", async () => {
      const homework = await homeworkWork();
      const before = await applyHomework(homework.id, { publishAt: iso(clock, 2 * DAY), deadline: iso(clock, DAY) });
      expect(before.status).toBe(400);
      const scheduled = (await applyHomework(homework.id, { publishAt: iso(clock, DAY), deadline: iso(clock, 8 * DAY) })).body as TeacherActivity;
      expect(scheduled.phase).toBe("SCHEDULED");

      const path = `/api/classes/${classId}/activities/${scheduled.id}`;
      for (const field of [{ executionMode: "CONTROLLED" }, { aiHelpAllowance: 3 }, { codeExecution: true }, { groupSize: 2 }, { latePolicy: "REJECT" }]) {
        const res = await client.patch(path, { version: scheduled.version, ...field });
        expect(res.status, JSON.stringify(field)).toBe(400);
      }
      const patched = await client.patch(path, {
        version: scheduled.version,
        title: "Novo título",
        instructions: "Novas instruções.",
        publishAt: iso(clock, 2 * DAY),
        deadline: iso(clock, 10 * DAY),
      });
      expect(patched.status).toBe(200);
      expect(patched.body).toMatchObject({ title: "Novo título", instructions: "Novas instruções.", publishAt: iso(clock, 2 * DAY), deadline: iso(clock, 10 * DAY) });
      const invalid = await client.patch(path, { version: (patched.body as TeacherActivity).version, deadline: iso(clock, DAY) });
      expect(invalid.status).toBe(422);
      expect(invalid.body.code).toBe("INVALID_SCHEDULE");
    });

    it("033/US1-5 033/FR-003 a lista mostra o período e as entregas (X de Y); chamada → 409 ATTENDANCE_NOT_REQUIRED e monitor de sala → 409 NOT_AN_EXAM", async () => {
      const homework = await homeworkWork();
      const activity = (await applyHomework(homework.id)).body as TeacherActivity;
      const list = await client.get(`/api/classes/${classId}/activities`);
      expect(list.status).toBe(200);
      const summary = (list.body.items as TeacherActivitySummary[]).find((item) => item.id === activity.id)!;
      expect(summary).toMatchObject({
        type: "HOMEWORK",
        publishAt: START,
        deadline: iso(clock, 7 * DAY),
        attendance: null,
        deliveredCount: 0,
        counts: { enrolled: 2, submitted: 0 },
      });
      expect(summary).not.toHaveProperty("homework");

      const room = await getRoom(client, classId, activity.id);
      expect(room.status).toBe(409);
      expect(room.body.code).toBe("ATTENDANCE_NOT_REQUIRED");
      const mark = await markPresent(client, classId, activity.id, [students[0]!.id]);
      expect(mark.status).toBe(409);
      expect(mark.body.code).toBe("ATTENDANCE_NOT_REQUIRED");
      // The room monitor is the exam's: every other type answers as an ASSIGNMENT does (018 `409 NOT_AN_EXAM`).
      const monitor = await getExamMonitor(client, classId, activity.id);
      expect(monitor.status).toBe(409);
      expect(monitor.body.code).toBe("NOT_AN_EXAM");

      // An ASSIGNMENT's and an EXAM's summary still read without the homework fields (033/FR-003, the 023 pattern).
      const work = await createWork(t, teacher.id, { syllabus });
      const assignment = (await applyWork(client, classId, work.id, { attendance: "NONE" })).body as TeacherActivity;
      expect(assignment).not.toHaveProperty("deliveredCount");
      expect(assignment).not.toHaveProperty("homework");
    });

    it("033/US1-3 a aplicação com a entrega por repositório desligada → 409 REPOSITORY_DELIVERY_UNAVAILABLE, nada criado", async () => {
      const homework = await homeworkWork();
      const off = await createTestApp({ clock, config: { repoDelivery: { ...t.config.repoDelivery, enabled: false } } });
      try {
        const offClient = api(off, { cookie: await loginAs(off, teacher) });
        const res = await offClient.post(`/api/classes/${classId}/activities`, {
          idempotencyKey: randomUUID(),
          source: { type: "HOMEWORK", workId: homework.id },
          title: "Trabalho para casa",
          instructions: null,
          publishAt: null,
          deadline: iso(clock, 7 * DAY),
          acknowledgeOutOfScope: false,
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("REPOSITORY_DELIVERY_UNAVAILABLE");
        // The bank keeps editing homeworks with the switch off (research RV13).
        const view = (await offClient.get(`/api/works/${homework.id}`)).body as WorkTeacherView;
        expect((await offClient.put(`/api/works/${homework.id}`, { ...toUpdateBody(view), title: "Editado" })).status).toBe(200);
      } finally {
        await off.close();
      }
      expect(await t.prisma.classActivity.count()).toBe(0);
    });
  });
});
