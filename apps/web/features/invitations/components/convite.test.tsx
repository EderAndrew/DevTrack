import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoA11yViolations } from "../../../test/a11y";
import { renderWithProviders } from "../../../test/render";
import { expectTokenNotKept, pendingResponse } from "../../../test/tokens";
import { expectFieldErrorLinked, expectTabOrder, tabTo } from "../../../test/keyboard";
import { INVITATION_PASSWORD_HINT, INVITATION_PASSWORD_MESSAGE } from "../../auth/schemas/password";
import { INVITATION_TOKEN_KEY, InvitationAcceptance } from "./invitation-acceptance";

const router = { replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const TOKEN = "i".repeat(43);
const PASSWORD = "Senha-forte-da-gestora-1";
const json =(status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const preview = (mode: string) =>
  json(200, { role: "MANAGER", email: "gestora@example.test", displayName: "Gestora Bia", mode });

describe("InvitationAcceptance (US4-2, FR-075)", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    router.replace.mockReset();
    router.refresh.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    window.sessionStorage.clear();
    window.history.replaceState(null, "", `/convite?token=${TOKEN}`);
  });
  afterEach(() => vi.unstubAllGlobals());

  const bodyOf = (call: number) => JSON.parse(String(fetchMock.mock.calls[call]![1]?.body)) as unknown;

  it("CREATE_ACCOUNT: mostra papel e nome do convite e envia {token, password}", async () => {
    fetchMock.mockResolvedValueOnce(preview("CREATE_ACCOUNT")).mockResolvedValueOnce(json(200, { role: "MANAGER", mode: "CREATE_ACCOUNT" }));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);

    expect(await screen.findByText(/Gestora Bia, você foi convidado/)).toBeTruthy();
    expect(screen.getByText("Gestor de cadastros")).toBeTruthy();
    expect(window.location.search).toBe("");
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/invitations/preview");
    await expectNoA11yViolations(container);

    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/Nova senha/), PASSWORD);
    await user.type(screen.getByLabelText(/Confirmar senha/), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Aceitar convite" }));
    expect(await screen.findByRole("heading", { name: "Convite aceito" })).toBeTruthy();
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/invitations/accept");
    expect(bodyOf(1)).toEqual({ token: TOKEN, password: PASSWORD });
    expect(window.sessionStorage.getItem(INVITATION_TOKEN_KEY)).toBeNull();
  });

  it("o e-mail do convite fica no formulário, só leitura, como usuário da senha nova; Enter avança até a confirmação", async () => {
    fetchMock.mockResolvedValueOnce(preview("CREATE_ACCOUNT"));
    renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    const email = (await screen.findByLabelText(/^E-mail/)) as HTMLInputElement;
    expect({ value: email.value, readOnly: email.readOnly, form: email.form?.getAttribute("aria-label") }).toEqual({
      value: "gestora@example.test",
      readOnly: true,
      form: "Definir senha",
    });
    const attrs = (el: HTMLElement) => ({ autocomplete: el.getAttribute("autocomplete"), enterkeyhint: el.getAttribute("enterkeyhint") });
    expect({ ...attrs(email), spellcheck: email.getAttribute("spellcheck") }).toEqual({ autocomplete: "username", enterkeyhint: null, spellcheck: "false" });
    expect(attrs(screen.getByLabelText(/Nova senha/))).toEqual({ autocomplete: "new-password", enterkeyhint: "next" });
    expect(attrs(screen.getByLabelText(/Confirmar senha/))).toEqual({ autocomplete: "new-password", enterkeyhint: "done" });
  });

  it("FR-011a mostra as regras e recusa, sem chamar o aceite, a senha que não as atende", async () => {
    fetchMock.mockResolvedValueOnce(preview("CREATE_ACCOUNT"));
    renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    const password = await screen.findByLabelText(/Nova senha/);
    expect(document.getElementById(password.getAttribute("aria-describedby")!.split(" ")[0]!)!.textContent).toBe(INVITATION_PASSWORD_HINT);

    const user = userEvent.setup();
    await user.type(password, "senhasemregras");
    await user.type(screen.getByLabelText(/Confirmar senha/), "senhasemregras");
    await user.click(screen.getByRole("button", { name: "Aceitar convite" }));

    expect((await screen.findByRole("group", { name: "Não foi possível aceitar" })).textContent).toContain(INVITATION_PASSWORD_MESSAGE);
    expectFieldErrorLinked(password);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("confirmação vazia ou diferente: erro junto ao campo, sem chamar o aceite", async () => {
    fetchMock.mockResolvedValueOnce(preview("CREATE_ACCOUNT"));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/Nova senha/), PASSWORD);
    const confirmation = screen.getByLabelText(/Confirmar senha/);
    await user.click(screen.getByRole("button", { name: "Aceitar convite" }));

    const summary = await screen.findByRole("group", { name: "Não foi possível aceitar" });
    expect(summary.textContent).toContain("Confirme a senha.");
    expectFieldErrorLinked(confirmation);

    await user.type(confirmation, "Outra-senha-forte-2");
    await user.click(screen.getByRole("button", { name: "Aceitar convite" }));
    await vi.waitFor(() => expect(summary.textContent).toContain("As senhas não conferem."));
    expectFieldErrorLinked(confirmation);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expectNoA11yViolations(container);
  });

  it("SIGN_IN_REQUIRED sem sessão: só o link para entrar, sem token na URL", async () => {
    fetchMock.mockResolvedValueOnce(preview("SIGN_IN_REQUIRED"));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} signedInAs={null} />);
    const link = await screen.findByRole("link", { name: "Entrar para aceitar" });
    expect(link.getAttribute("href")).toBe("/entrar?next=%2Fconvite");
    expect(screen.queryByRole("button", { name: "Aceitar convite" })).toBeNull();
    expect(window.sessionStorage.getItem(INVITATION_TOKEN_KEY)).toBe(TOKEN);
    await expectNoA11yViolations(container);
  });

  it("SIGN_IN_REQUIRED com a conta do convite: aceita enviando só {token}", async () => {
    fetchMock
      .mockResolvedValueOnce(preview("SIGN_IN_REQUIRED"))
      .mockResolvedValueOnce(json(200, { role: "TEACHER", mode: "SIGN_IN_REQUIRED" }));
    const { container } = renderWithProviders(
      <InvitationAcceptance token={TOKEN} signedInAs={{ name: "Bia", email: "GESTORA@example.test" }} />,
    );
    expect(await screen.findByText(/Você está conectado como/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Entrar para aceitar" })).toBeNull();
    await expectNoA11yViolations(container);

    await userEvent.setup().click(screen.getByRole("button", { name: "Aceitar convite" }));
    expect(bodyOf(1)).toEqual({ token: TOKEN });
    expect(await screen.findByText(/Boas-vindas! Você agora tem o papel de Professor/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ir para o início" })).toBeTruthy();
  });

  it("SIGN_IN_REQUIRED com outra conta: sem botão de aceite, oferece trocar de conta", async () => {
    fetchMock.mockResolvedValueOnce(preview("SIGN_IN_REQUIRED")).mockResolvedValueOnce(new Response(null, { status: 204 }));
    const { container } = renderWithProviders(
      <InvitationAcceptance token={TOKEN} signedInAs={{ name: "Outro", email: "outro@example.test" }} />,
    );
    expect(await screen.findByText(/é preciso entrar com a conta gestora@example.test/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Aceitar convite" })).toBeNull();
    await expectNoA11yViolations(container);

    await userEvent.setup().click(screen.getByRole("button", { name: "Sair e entrar com outra conta" }));
    expect(fetchMock.mock.calls[1]![0]).toBe("/api/auth/logout");
    expect(router.replace).toHaveBeenCalledWith("/entrar?next=%2Fconvite");
    expect(window.sessionStorage.getItem(INVITATION_TOKEN_KEY)).toBe(TOKEN);
  });

  it("CLAIM_ACCOUNT avisa que a senha anterior e as sessões deixam de valer", async () => {
    fetchMock.mockResolvedValueOnce(preview("CLAIM_ACCOUNT"));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    expect(await screen.findByText(/a senha anterior deixa de funcionar e todas as sessões/)).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("TOKEN_INVALID mostra orientação genérica", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { statusCode: 400, code: "TOKEN_INVALID", message: "Link inválido ou expirado." }));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    expect(await screen.findByText("Link inválido ou expirado.")).toBeTruthy();
    expect(screen.getByText(/Peça um novo convite/)).toBeTruthy();
    await expectNoA11yViolations(container);
  });
});

describe("SC-012 — acessibilidade e teclado (FR-075)", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const reply = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
    });
  const apiError = (status: number, code: string, message: string) => reply(status, { statusCode: status, code, message });

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const invitationPreview = (mode: string) =>
    reply(200, { role: "TEACHER", email: "prof@example.test", displayName: "Prof Caio", mode });

  it("definir senha só com teclado: erro ligado ao campo, foco no resumo e aceite", async () => {
    fetchMock
      .mockResolvedValueOnce(invitationPreview("CREATE_ACCOUNT"))
      .mockResolvedValueOnce(reply(200, { role: "TEACHER", mode: "CREATE_ACCOUNT" }));
    const { container } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    const user = userEvent.setup();
    const senha = await screen.findByLabelText(/Nova senha/);
    const confirmacao = screen.getByLabelText(/Confirmar senha/);
    const button = screen.getByRole("button", { name: "Aceitar convite" });
    await expectTabOrder(user, [screen.getByLabelText(/^E-mail/), senha, confirmacao, button]);

    await tabTo(user, button);
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "Não foi possível aceitar" }));
    expectFieldErrorLinked(senha);
    expectFieldErrorLinked(confirmacao);
    await expectNoA11yViolations(container);

    await tabTo(user, senha);
    await user.keyboard(`${PASSWORD}{Tab}${PASSWORD}{Enter}`);
    expect(await screen.findByRole("heading", { name: "Convite aceito" })).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it("conta existente, já conectada: aceita só com teclado", async () => {
    fetchMock
      .mockResolvedValueOnce(invitationPreview("SIGN_IN_REQUIRED"))
      .mockResolvedValueOnce(reply(200, { role: "TEACHER", mode: "EXISTING_ACCOUNT" }));
    renderWithProviders(<InvitationAcceptance token={TOKEN} signedInAs={{ name: "Prof Caio", email: "prof@example.test" }} />);
    const user = userEvent.setup();
    await tabTo(user, await screen.findByRole("button", { name: "Aceitar convite" }));
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Convite aceito" })).toBeTruthy();
  });
});

describe("002/US4-3 e 002/FR-027 envio duplicado e token", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", `/convite?token=${TOKEN}`);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("dois cliques em Aceitar convite fazem uma só requisição; depois o token não fica em cache nem storage", async () => {
    fetchMock.mockResolvedValueOnce(preview("CREATE_ACCOUNT"));
    const { queryClient, unmount } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText(/Nova senha/), PASSWORD);
    await user.type(screen.getByLabelText(/Confirmar senha/), PASSWORD);

    const release = pendingResponse(fetchMock, () => json(200, { role: "MANAGER", mode: "CREATE_ACCOUNT" }));
    await user.dblClick(screen.getByRole("button", { name: "Aceitar convite" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release();
    expect(await screen.findByRole("heading", { name: "Convite aceito" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(window.location.href).not.toContain(TOKEN);
    await expectTokenNotKept(queryClient, TOKEN);
    unmount();
    await expectTokenNotKept(queryClient, TOKEN, { unmounted: true });
  });

  it("SIGN_IN_REQUIRED com a conta certa: dois cliques fazem uma só requisição", async () => {
    fetchMock.mockResolvedValueOnce(preview("SIGN_IN_REQUIRED"));
    renderWithProviders(<InvitationAcceptance token={TOKEN} signedInAs={{ name: "Bia", email: "gestora@example.test" }} />);
    const button = await screen.findByRole("button", { name: "Aceitar convite" });
    const release = pendingResponse(fetchMock, () => json(200, { role: "MANAGER", mode: "SIGN_IN_REQUIRED" }));
    await userEvent.setup().dblClick(button);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    release();
    expect(await screen.findByRole("heading", { name: "Convite aceito" })).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("convite recusado também não deixa o token em storage", async () => {
    fetchMock.mockResolvedValueOnce(json(400, { statusCode: 400, code: "TOKEN_INVALID", message: "Link inválido ou expirado." }));
    const { queryClient } = renderWithProviders(<InvitationAcceptance token={TOKEN} />);
    expect(await screen.findByText("Link inválido ou expirado.")).toBeTruthy();
    await expectTokenNotKept(queryClient, TOKEN);
  });
});
