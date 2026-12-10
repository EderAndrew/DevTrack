import type { WorkPage, WorkSummary } from "@repo/contracts";
import { screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoA11yViolations } from "../../../test/a11y";
import { expectFieldErrorLinked } from "../../../test/keyboard";
import { renderWithProviders } from "../../../test/render";
import { apiError, json, POO, workApiMock, workView } from "./test-fixtures";
import { WorkBankList } from "./work-bank-list";
import { WorkForm } from "./work-form";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const criterion = (n: number) =>
  screen.getByRole("group", { name: `Critério ${n}` });

async function chooseHomework(user: UserEvent) {
  await user.click(
    screen.getByRole("radio", {
      name: "Trabalho para casa (repositório GitHub)",
    }),
  );
}

async function fillHomeworkHeader(user: UserEvent) {
  await screen.findByRole("option", { name: POO.name });
  await user.selectOptions(
    screen.getByRole("combobox", { name: /^Disciplina/ }),
    POO.name,
  );
  await user.type(screen.getByLabelText(/^Título/), "API de biblioteca");
  await user.type(
    screen.getByLabelText(/^Enunciado/),
    "Construa uma API REST com testes.",
  );
}

async function fillCriterion(
  user: UserEvent,
  n: number,
  name: string,
  points: string,
  rubric = "",
) {
  const scope = within(criterion(n));
  await user.type(scope.getByLabelText(/^Nome do critério/), name);
  if (rubric) await user.type(scope.getByLabelText(/^O que se espera/), rubric);
  await user.type(scope.getByLabelText(/^Pontos/), points);
}

describe("033/US1 WorkForm — Trabalho para casa com rubrica", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const writes: { url: string; body: unknown }[] = [];

  beforeEach(() => {
    fetchMock.mockReset();
    router.push.mockReset();
    writes.length = 0;
    fetchMock.mockImplementation(
      workApiMock((url, body) => {
        writes.push({ url, body });
        return json(201, workView());
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("033/US1-1 o tipo começa em “Com questões”; “Trabalho para casa” troca as questões por enunciado e rubrica, sem “Nota total”; sem violações de acessibilidade", async () => {
    const { container } = renderWithProviders(<WorkForm />);
    const user = userEvent.setup();
    const group = screen.getByRole("group", { name: "Tipo de trabalho" });
    expect(
      (within(group).getByRole("radio", { name: "Com questões" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(screen.getByRole("group", { name: "Questão 1" })).toBeTruthy();

    await chooseHomework(user);
    expect(screen.queryByRole("group", { name: "Questão 1" })).toBeNull();
    expect(screen.queryByLabelText(/^Nota total/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Rubrica" })).toBeTruthy();
    expect(criterion(1)).toBeTruthy();
    expect(screen.getByText("Nota máxima: —")).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("033/US1-1 033/FR-001 salva enunciado e critérios com seus pontos; a nota máxima é a soma, calculada na tela", async () => {
    renderWithProviders(<WorkForm />);
    const user = userEvent.setup();
    await chooseHomework(user);
    await fillHomeworkHeader(user);
    await fillCriterion(user, 1, "Funcionalidades", "5", "Todos os endpoints.");
    await user.click(screen.getByRole("button", { name: "Adicionar critério" }));
    await fillCriterion(user, 2, "Testes", "2,5");
    await user.click(screen.getByRole("button", { name: "Adicionar critério" }));
    await fillCriterion(user, 3, "Organização", "2,5");
    expect(screen.getByText("Nota máxima: 10,00")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Salvar e aprovar" }));
    await vi.waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/trabalhos?criado=1"),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]!.body).toEqual({
      deliveryKind: "REPOSITORY",
      statement: "Construa uma API REST com testes.",
      subjectId: POO.id,
      title: "API de biblioteca",
      difficulty: null,
      totalGrade: "10.00",
      topics: null,
      questions: [
        {
          type: "CRITERION",
          statement: "Funcionalidades",
          rubric: "Todos os endpoints.",
          value: "5",
          topicItemIds: [],
        },
        { type: "CRITERION", statement: "Testes", value: "2.5", topicItemIds: [] },
        {
          type: "CRITERION",
          statement: "Organização",
          value: "2.5",
          topicItemIds: [],
        },
      ],
      status: "APPROVED",
    });
  });

  it("033/US1-1 reordena e remove critérios: o foco fica no botão, a mudança é anunciada e há de 1 a 10", async () => {
    renderWithProviders(<WorkForm />);
    const user = userEvent.setup();
    await chooseHomework(user);
    expect(
      screen.queryByRole("button", { name: "Remover Critério 1" }),
    ).toBeNull();
    const add = screen.getByRole("button", { name: "Adicionar critério" });
    await user.click(add);
    expect(document.activeElement).toBe(
      within(criterion(2)).getByLabelText(/^Nome do critério/),
    );
    await fillCriterion(user, 1, "Primeiro", "1");
    await fillCriterion(user, 2, "Segundo", "2");

    await user.click(
      screen.getByRole("button", { name: "Mover para cima Critério 2" }),
    );
    expect(
      (within(criterion(1)).getByLabelText(/^Nome do critério/) as HTMLInputElement)
        .value,
    ).toBe("Segundo");
    // At the top it can't go up again: the focus stays on the criterion, on "Mover para baixo".
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Mover para baixo Critério 1" }),
    );
    expect(
      screen.getByText("Critério 2 movido para a posição 1."),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Remover Critério 2" }));
    expect(screen.queryByRole("group", { name: "Critério 2" })).toBeNull();
    expect(document.activeElement).toBe(add);
    expect(screen.getByText("Nota máxima: 2,00")).toBeTruthy();

    for (let i = 0; i < 9; i += 1) await user.click(add);
    expect((add as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("10 de 10")).toBeTruthy();
  });

  it("033/US1-2 033/FR-001 recusa sem enviar: enunciado, nome e pontos em branco ou inválidos, cada erro ligado ao seu campo", async () => {
    const { container } = renderWithProviders(<WorkForm />);
    const user = userEvent.setup();
    await chooseHomework(user);
    await user.click(screen.getByRole("button", { name: "Adicionar critério" }));
    await fillCriterion(user, 2, "Testes", "2,555");
    await user.click(screen.getByRole("button", { name: "Salvar e aprovar" }));

    const summary = await screen.findByRole("group", {
      name: "Não foi possível salvar o trabalho",
    });
    const texts = within(summary)
      .getAllByRole("link")
      .map((link) => link.textContent);
    expect(texts).toEqual(
      expect.arrayContaining([
        "Informe o enunciado.",
        "Critério 1: Informe o nome do critério.",
        "Critério 1: Informe os pontos do critério.",
        "Critério 2: Informe os pontos de 0,01 a 100,00, com até duas casas decimais.",
      ]),
    );
    // While a criterion's points are invalid, the total gets no error of its own.
    expect(texts.some((text) => text?.includes("nota máxima"))).toBe(false);
    expect(writes).toHaveLength(0);
    expectFieldErrorLinked(screen.getByLabelText(/^Enunciado/));
    expectFieldErrorLinked(within(criterion(1)).getByLabelText(/^Nome do critério/));
    expectFieldErrorLinked(within(criterion(1)).getByLabelText(/^Pontos/));
    expectFieldErrorLinked(within(criterion(2)).getByLabelText(/^Pontos/));
    await expectNoA11yViolations(container);
  });

  it("033/US1-2 uma soma acima de 100,00 é recusada na nota máxima", async () => {
    renderWithProviders(<WorkForm />);
    const user = userEvent.setup();
    await chooseHomework(user);
    await fillHomeworkHeader(user);
    await fillCriterion(user, 1, "Tudo", "60");
    await user.click(screen.getByRole("button", { name: "Adicionar critério" }));
    await fillCriterion(user, 2, "Mais", "60");
    expect(screen.getByText("Nota máxima: 120,00")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Salvar e aprovar" }));
    const summary = await screen.findByRole("group", {
      name: "Não foi possível salvar o trabalho",
    });
    expect(
      within(summary).getByRole("link", {
        name: "A nota máxima (a soma dos pontos) precisa ficar entre 0,01 e 100,00.",
      }),
    ).toBeTruthy();
    expect(writes).toHaveLength(0);
  });

  it("033/US1-1 033/FR-001 na edição o tipo é somente leitura e a rubrica volta com os ids dos critérios", async () => {
    const work = workView({
      deliveryKind: "REPOSITORY",
      statement: "Enunciado salvo",
      totalGrade: "10.00",
      questionCount: 2,
      questions: [
        {
          id: "00000000-0000-4000-a000-000000000021",
          position: 0,
          type: "CRITERION",
          gradingStrategy: "RUBRIC",
          value: "6.00",
          statement: "Funcionalidades",
          explanation: null,
          topicItemIds: [],
          rubric: "Endpoints",
          isTrickQuestion: false,
        },
        {
          id: "00000000-0000-4000-a000-000000000022",
          position: 1,
          type: "CRITERION",
          gradingStrategy: "RUBRIC",
          value: "4.00",
          statement: "Testes",
          explanation: null,
          topicItemIds: [],
          rubric: null,
          isTrickQuestion: false,
        },
      ],
    });
    const onSave = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(<WorkForm edit={{ work, onSave }} />);
    const user = userEvent.setup();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(
      screen.getByText("Tipo de trabalho: Trabalho para casa"),
    ).toBeTruthy();
    expect(screen.getByText("Nota máxima: 10,00")).toBeTruthy();

    const points = within(criterion(1)).getByLabelText(/^Pontos/);
    await user.clear(points);
    await user.type(points, "5");
    await user.click(screen.getByRole("button", { name: "Salvar alterações" }));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toEqual({
      deliveryKind: "REPOSITORY",
      statement: "Enunciado salvo",
      title: "Trabalho",
      difficulty: null,
      totalGrade: "9.00",
      topics: null,
      questions: [
        {
          id: "00000000-0000-4000-a000-000000000021",
          type: "CRITERION",
          statement: "Funcionalidades",
          rubric: "Endpoints",
          value: "5",
          topicItemIds: [],
        },
        {
          id: "00000000-0000-4000-a000-000000000022",
          type: "CRITERION",
          statement: "Testes",
          value: "4.00",
          topicItemIds: [],
        },
      ],
      version: 1,
    });
  });
});

const summary = (overrides: Partial<WorkSummary> = {}): WorkSummary => ({
  id: "00000000-0000-4000-8000-000000000033",
  deliveryKind: "QUESTIONS",
  subject: { id: POO.id, name: POO.name },
  title: "Trabalho",
  difficulty: null,
  totalGrade: "10.00",
  questionCount: 3,
  runnableCodeQuestionCount: 0,
  origin: "MANUAL",
  status: "APPROVED",
  topics: [],
  humanEdited: false,
  createdAt: "2026-12-10T12:00:00.000Z",
  updatedAt: "2026-12-10T12:00:00.000Z",
  ...overrides,
});

describe("033/US1 WorkBankList — selo e filtro “Trabalho para casa”", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const lists: URLSearchParams[] = [];

  beforeEach(() => {
    lists.length = 0;
    const reads = workApiMock(() => apiError(500, "INTERNAL", "x"));
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/api/works" || url.startsWith("/api/works?")) {
        const params = new URLSearchParams(url.split("?")[1] ?? "");
        lists.push(params);
        const page: WorkPage = {
          items: [
            summary({
              id: "00000000-0000-4000-8000-000000000034",
              title: "API de biblioteca",
              deliveryKind: "REPOSITORY",
            }),
            summary({ title: "Lista de herança" }),
          ],
          nextCursor: null,
        };
        return json(200, page);
      }
      return reads(input, init);
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("033/US1-1 o trabalho para casa leva o selo e conta critérios; o filtro “Tipo” vai para a API; sem violações de acessibilidade", async () => {
    const { container } = renderWithProviders(<WorkBankList />);
    const user = userEvent.setup();
    const link = await screen.findByRole("link", { name: "API de biblioteca" });
    const row = link.closest("tr")!;
    expect(within(row).getByText("Trabalho para casa")).toBeTruthy();
    expect(within(row).getByText(/3 critérios · nota 10,00/)).toBeTruthy();
    const other = screen
      .getByRole("link", { name: "Lista de herança" })
      .closest("tr")!;
    expect(within(other).queryByText("Trabalho para casa")).toBeNull();
    await expectNoA11yViolations(container);

    await user.selectOptions(
      screen.getByRole("combobox", { name: "Tipo" }),
      "Trabalho para casa",
    );
    await user.click(screen.getByRole("button", { name: "Pesquisar" }));
    await vi.waitFor(() =>
      expect(lists.at(-1)?.get("deliveryKind")).toBe("REPOSITORY"),
    );
  });
});
