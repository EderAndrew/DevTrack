import { describe, expect, it } from "vitest";
import { canonicalRepositoryUrl, parseRepositoryUrl, sameRepository } from "../../src/modules/repo-deliveries/repo-url";

// 033 research RV5: the student's address is parsed before any GitHub call; only `<owner>/<repo>` of github.com passes,
// and the stored form is `https://github.com/<owner>/<repo>`.
describe("033/US2-2 endereço do repositório: aceita só github.com/<dono>/<repositório>, sem consultar o GitHub", () => {
  it.each([
    ["https://github.com/aluno/projeto", "aluno", "projeto"],
    ["https://github.com/aluno/projeto.git", "aluno", "projeto"],
    ["https://github.com/aluno/projeto/", "aluno", "projeto"],
    ["https://github.com/aluno/projeto.git/", "aluno", "projeto"],
    ["https://www.github.com/aluno/projeto", "aluno", "projeto"],
    ["http://github.com/aluno/projeto", "aluno", "projeto"],
    ["HTTPS://GitHub.COM/Aluno-1/Meu_Projeto.v2", "Aluno-1", "Meu_Projeto.v2"],
    ["  https://github.com/aluno/projeto  ", "aluno", "projeto"],
    ["https://github.com/a/.github", "a", ".github"],
    [`https://github.com/${"a".repeat(39)}/${"r".repeat(100)}`, "a".repeat(39), "r".repeat(100)],
  ])("aceita e normaliza %s", (input, owner, repo) => {
    expect(parseRepositoryUrl(input)).toEqual({ owner, repo });
    expect(canonicalRepositoryUrl({ owner, repo })).toBe(`https://github.com/${owner}/${repo}`);
  });

  it.each([
    ["outro site", "https://gitlab.com/aluno/projeto"],
    ["subdomínio", "https://gist.github.com/aluno/projeto"],
    ["domínio parecido", "https://github.com.evil.example/aluno/projeto"],
    ["sem esquema", "github.com/aluno/projeto"],
    ["outro esquema", "git@github.com:aluno/projeto.git"],
    ["ftp", "ftp://github.com/aluno/projeto"],
    ["branch", "https://github.com/aluno/projeto/tree/main"],
    ["arquivo", "https://github.com/aluno/projeto/blob/main/README.md"],
    ["subpasta", "https://github.com/aluno/projeto/src"],
    ["só o dono", "https://github.com/aluno"],
    ["só o dono com barra", "https://github.com/aluno/"],
    ["query", "https://github.com/aluno/projeto?tab=readme"],
    ["fragmento", "https://github.com/aluno/projeto#readme"],
    ["credenciais", "https://user:senha@github.com/aluno/projeto"],
    ["usuário", "https://aluno@github.com/aluno/projeto"],
    ["porta", "https://github.com:443/aluno/projeto"],
    ["ponto-ponto", "https://github.com/aluno/.."],
    ["ponto", "https://github.com/aluno/."],
    ["ponto-ponto codificado", "https://github.com/aluno/%2e%2e"],
    ["ponto-ponto no caminho", "https://github.com/../aluno/projeto"],
    ["dono com hífen no início", "https://github.com/-aluno/projeto"],
    ["dono longo", `https://github.com/${"a".repeat(40)}/projeto`],
    ["dono com ponto", "https://github.com/alu.no/projeto"],
    ["repositório longo", `https://github.com/aluno/${"r".repeat(101)}`],
    ["repositório com espaço", "https://github.com/aluno/meu projeto"],
    ["só .git", "https://github.com/aluno/.git"],
    ["unicode no dono", "https://github.com/alunó/projeto"],
    ["unicode no host", "https://gіthub.com/aluno/projeto"],
    ["barra invertida", "https://github.com\\aluno\\projeto"],
    ["barras duplas", "https://github.com//aluno/projeto"],
    ["quebra de linha", "https://github.com/aluno/projeto\n"],
    ["texto livre", "meu trabalho"],
    ["vazio", ""],
    ["só espaços", "   "],
    // A valid address is at most ~170 characters; the 300 of the body are counted before the spaces are cut.
    ["mais de 300", `${" ".repeat(280)}https://github.com/aluno/projeto`],
  ])("recusa %s", (_case, input) => {
    expect(parseRepositoryUrl(input)).toBeNull();
  });

  it("compara dono e repositório sem diferenciar maiúsculas (a reentrega do mesmo repositório)", () => {
    expect(sameRepository({ owner: "Aluno", repo: "Projeto" }, { owner: "aluno", repo: "projeto" })).toBe(true);
    expect(sameRepository({ owner: "aluno", repo: "projeto" }, { owner: "aluno", repo: "projeto-2" })).toBe(false);
  });
});
