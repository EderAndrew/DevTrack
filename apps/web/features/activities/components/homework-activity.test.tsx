import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoA11yViolations } from "../../../test/a11y";
import { renderWithProviders } from "../../../test/render";
import { ActivityDetail } from "./activity-detail";
import { ClassActivities } from "./class-activities";
import { ACTIVITY_ID, activity, CLASS_ID, homeworkActivity, json, routedFetch } from "./test-fixtures";

const summary = (source: ReturnType<typeof activity>) => {
  const { instructions: _i, version: _v, outOfScopeTopicCount: _o, source: _s, questions: _q, roster: _r, homework: _h, ...rest } = source;
  return rest;
};

describe("033/US1 Trabalho para casa na lista e no detalhe da atividade", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("033/US1-5 a lista mostra o tipo “Trabalho para casa”, o período e “Entregas: X de Y”; um Trabalho segue com as suas entregas", async () => {
    vi.stubGlobal(
      "fetch",
      routedFetch({
        [`GET /api/classes/${CLASS_ID}/activities`]: json(200, {
          items: [summary(homeworkActivity()), summary(activity({ id: "22222222-2222-4222-8222-222222222229", title: "Lista de herança" }))],
        }),
      }).fetch,
    );
    const { container } = renderWithProviders(<ClassActivities classId={CLASS_ID} canApply />);
    const row = (await screen.findByRole("link", { name: "API de biblioteca" })).closest("tr")!;
    expect(within(row).getByText("Trabalho para casa")).toBeTruthy();
    expect(within(row).getByText("Entregas: 1 de 30")).toBeTruthy();
    const other = screen.getByRole("link", { name: "Lista de herança" }).closest("tr")!;
    expect(within(other).queryByText(/Entregas:/)).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("033/US1-3 033/US1-5 o detalhe mostra tipo, período e entregas; a aba “Enunciado e rubrica” traz o enunciado e os critérios copiados", async () => {
    vi.stubGlobal(
      "fetch",
      routedFetch({
        [`GET /api/classes/${CLASS_ID}/activities/${ACTIVITY_ID}`]: json(200, homeworkActivity()),
      }).fetch,
    );
    const user = userEvent.setup();
    const { container } = renderWithProviders(<ActivityDetail classId={CLASS_ID} activityId={ACTIVITY_ID} canApply />);
    const tipo = await screen.findByText("Tipo");
    expect(tipo.nextElementSibling?.textContent).toBe("Trabalho para casa");
    expect(screen.getByText("Entregas").nextElementSibling?.textContent).toBe("1 de 30");
    expect(screen.getByText("Período")).toBeTruthy();
    // No work options to edit on a homework (033/FR-004).
    expect(screen.queryByRole("group", { name: "Como os alunos respondem" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Questões e gabarito" })).toBeNull();

    await user.click(screen.getByRole("tab", { name: "Enunciado e rubrica" }));
    expect(screen.getByText("Construa uma API REST com testes.")).toBeTruthy();
    const rubric = screen.getByRole("region", { name: "Rubrica" });
    expect(within(rubric).getAllByRole("listitem").map((item) => item.firstElementChild?.textContent)).toEqual([
      "Funcionalidades — 5,00 pontos",
      "Testes — 3,00 pontos",
      "Organização — 2,00 pontos",
    ]);
    expect(within(rubric).getByText("Todos os endpoints.")).toBeTruthy();
    expect(within(rubric).getByText("Nota máxima: 10,00")).toBeTruthy();
    await expectNoA11yViolations(container);
  });
});
