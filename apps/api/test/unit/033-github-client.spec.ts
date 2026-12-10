import { describe, expect, it } from "vitest";
import { GitHubRestClient, lastPageOf } from "../../src/modules/repo-deliveries/github/github-client";
import {
  GitHubEmptyError,
  GitHubNotFoundError,
  GitHubRateLimitedError,
  GitHubTarballTooLargeError,
  GitHubUnavailableError,
} from "../../src/modules/repo-deliveries/github/github.types";

// 033 research RV5: the REST adapter against a fake `fetch`. Only api.github.com (and codeload for the tarball) is ever
// contacted, segments are encoded, statuses become typed errors and the log carries `{ op, status, durationMs }` only.

const TOKEN = "teste-033-TOKEN-GITHUB-UNIT";
const SHA = "a".repeat(40);

interface Call {
  url: string;
  headers: Record<string, string>;
  redirect: RequestRedirect | undefined;
}

type Responder = (url: URL, call: Call, init: RequestInit) => Response | Promise<Response>;

function fakeFetch(...responders: Responder[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const call: Call = { url: url.toString(), headers: { ...(init.headers as Record<string, string>) }, redirect: init.redirect };
    calls.push(call);
    const responder = responders[Math.min(calls.length - 1, responders.length - 1)]!;
    return responder(url, call, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

function client(fetchImpl: typeof fetch, timeoutMs = 1_000) {
  const logs: { meta: unknown; message: unknown }[] = [];
  const logger = { log: (meta: unknown, message?: unknown) => logs.push({ meta, message }) };
  return { github: new GitHubRestClient({ token: TOKEN, timeoutMs, fetch: fetchImpl, logger }), logs };
}

const REPO = { name: "Projeto", owner: { login: "Aluno" }, private: false, default_branch: "main", size: 12 };
const COMMIT = { sha: SHA, commit: { committer: { date: "2026-12-10T10:00:00Z" } } };

describe("033/FR-008 cliente REST do GitHub: hosts fixos e respostas tipadas", () => {
  it("começa sempre em api.github.com, com token, versão e segmentos codificados", async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(REPO));
    const { github } = client(fetchImpl);
    expect(await github.getRepository("Aluno", "x/../y?z#w")).toEqual({ owner: "Aluno", repo: "Projeto", private: false, defaultBranch: "main", sizeKb: 12 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.github.com/repos/Aluno/x%2F..%2Fy%3Fz%23w");
    expect(calls[0]!.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" });
    expect(calls[0]!.redirect).toBe("manual");
  });

  it("404 e 451 são repositório não encontrado; privado é lido como privado; vazio sem branch", async () => {
    for (const status of [404, 451]) {
      const { github } = client(fakeFetch(() => json({ message: "Not Found" }, status)).fetchImpl);
      await expect(github.getRepository("a", "b")).rejects.toBeInstanceOf(GitHubNotFoundError);
    }
    const { github } = client(fakeFetch(() => json({ ...REPO, private: true, default_branch: null, size: 0 })).fetchImpl);
    expect(await github.getRepository("a", "b")).toMatchObject({ private: true, defaultBranch: null, sizeKb: 0 });
  });

  it("commit: SHA e data; 409 é repositório vazio; 404/422 não encontrado", async () => {
    const { github } = client(fakeFetch(() => json(COMMIT)).fetchImpl);
    expect(await github.getCommit("a", "b", "main")).toEqual({ sha: SHA, committedAt: "2026-12-10T10:00:00.000Z" });
    await expect(client(fakeFetch(() => json({}, 409)).fetchImpl).github.getCommit("a", "b", "main")).rejects.toBeInstanceOf(GitHubEmptyError);
    for (const status of [404, 422]) {
      await expect(client(fakeFetch(() => json({}, status)).fetchImpl).github.getCommit("a", "b", SHA)).rejects.toBeInstanceOf(GitHubNotFoundError);
    }
  });

  it("403 com limite esgotado e 429 são rate limit; 403 sem limite, 5xx e resposta inválida são indisponibilidade", async () => {
    for (const response of [() => json({}, 403, { "x-ratelimit-remaining": "0" }), () => json({}, 403, { "retry-after": "60" }), () => json({}, 429)]) {
      await expect(client(fakeFetch(response).fetchImpl).github.getRepository("a", "b")).rejects.toBeInstanceOf(GitHubRateLimitedError);
    }
    for (const response of [() => json({}, 403), () => json({}, 500), () => json({}, 502), () => new Response("<html>", { status: 200 }), () => json({ name: 1 })]) {
      const error = await client(fakeFetch(response).fetchImpl).github.getRepository("a", "b").catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(GitHubUnavailableError);
      expect((error as GitHubUnavailableError).reason).toBe("SERVER");
    }
  });

  it("falha de rede e timeout por chamada viram indisponibilidade", async () => {
    const network = client(fakeFetch(() => Promise.reject(new TypeError("fetch failed"))).fetchImpl);
    await expect(network.github.getRepository("a", "b")).rejects.toMatchObject({ reason: "NETWORK" });
    const hanging: Responder = (_url, _call, init) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason as Error)));
    const slow = client(fakeFetch(hanging).fetchImpl, 20);
    await expect(slow.github.getRepository("a", "b")).rejects.toMatchObject({ reason: "TIMEOUT" });
  });

  it("o AbortSignal de quem chama interrompe a chamada", async () => {
    const controller = new AbortController();
    const hanging: Responder = (_url, _call, init) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const { github } = client(fakeFetch(hanging).fetchImpl, 5_000);
    const pending = github.getRepository("a", "b", { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(GitHubUnavailableError);
  });
});

describe("033/FR-018 redirecionamentos: repositório renomeado só dentro da API, tarball só para o codeload", () => {
  it("segue o 301 de um repositório renomeado dentro de api.github.com, até 3 saltos", async () => {
    const { fetchImpl, calls } = fakeFetch(() => redirect(301, "https://api.github.com/repositories/42"), () => json(REPO));
    expect((await client(fetchImpl).github.getRepository("velho", "nome")).repo).toBe("Projeto");
    expect(calls.map((call) => call.url)).toEqual(["https://api.github.com/repos/velho/nome", "https://api.github.com/repositories/42"]);
    expect(calls[1]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);

    const loop = fakeFetch(() => redirect(301, "https://api.github.com/repositories/42"));
    await expect(client(loop.fetchImpl).github.getRepository("a", "b")).rejects.toBeInstanceOf(GitHubUnavailableError);
    expect(loop.calls).toHaveLength(4);
  });

  it("recusa redirecionar para outro host, sem segui-lo", async () => {
    for (const location of ["https://evil.example/repos/a/b", "http://api.github.com/repos/a/b", "https://api.github.com.evil.example/x", "https://codeload.github.com/a/b"]) {
      const { fetchImpl, calls } = fakeFetch(() => redirect(301, location), () => json(REPO));
      await expect(client(fetchImpl).github.getRepository("a", "b")).rejects.toBeInstanceOf(GitHubUnavailableError);
      expect(calls).toHaveLength(1);
    }
  });

  it("o tarball segue o 302 só para codeload.github.com, sem o token", async () => {
    const { fetchImpl, calls } = fakeFetch(() => redirect(302, "https://codeload.github.com/Aluno/Projeto/legacy.tar.gz/" + SHA), () => new Response(Buffer.from("tarball")));
    const bytes = await client(fetchImpl).github.downloadTarball("Aluno", "Projeto", SHA, 1_000);
    expect(bytes.toString()).toBe("tarball");
    expect(calls[0]!.url).toBe(`https://api.github.com/repos/Aluno/Projeto/tarball/${SHA}`);
    expect(calls[1]!.url.startsWith("https://codeload.github.com/")).toBe(true);
    expect(calls[1]!.headers.Authorization).toBeUndefined();

    const elsewhere = fakeFetch(() => redirect(302, "https://evil.example/tarball"), () => new Response("x"));
    await expect(client(elsewhere.fetchImpl).github.downloadTarball("a", "b", SHA, 1_000)).rejects.toBeInstanceOf(GitHubUnavailableError);
    expect(elsewhere.calls).toHaveLength(1);
  });

  it("o codeload não vale para as outras operações", async () => {
    const { fetchImpl, calls } = fakeFetch(() => redirect(302, "https://codeload.github.com/a/b"), () => json(REPO));
    await expect(client(fetchImpl).github.getRepository("a", "b")).rejects.toBeInstanceOf(GitHubUnavailableError);
    expect(calls).toHaveLength(1);
  });

  it("o tarball acima do limite é abortado: pelo tamanho declarado ou ao contar o fluxo", async () => {
    const declared = fakeFetch(() => new Response(Buffer.alloc(10), { headers: { "content-length": "5000" } }));
    await expect(client(declared.fetchImpl).github.downloadTarball("a", "b", SHA, 1_000)).rejects.toBeInstanceOf(GitHubTarballTooLargeError);
    const streamed = fakeFetch(() => new Response(new ReadableStream({ start: (controller) => { for (let i = 0; i < 5; i += 1) controller.enqueue(new Uint8Array(400)); controller.close(); } })));
    await expect(client(streamed.fetchImpl).github.downloadTarball("a", "b", SHA, 1_000)).rejects.toBeInstanceOf(GitHubTarballTooLargeError);
  });
});

describe("033/FR-024 árvore e histórico de commits", () => {
  it("lê a árvore recursiva e marca o corte", async () => {
    const tree = { truncated: true, tree: [{ path: "src", type: "tree", mode: "040000", sha: SHA }, { path: "src/a.ts", type: "blob", mode: "100644", sha: SHA, size: 10 }, { path: 1 }] };
    const { fetchImpl, calls } = fakeFetch(() => json(tree));
    const result = await client(fetchImpl).github.getTree("a", "b", SHA);
    expect(calls[0]!.url).toBe(`https://api.github.com/repos/a/b/git/trees/${SHA}?recursive=1`);
    expect(result).toEqual({
      truncated: true,
      entries: [
        { path: "src", type: "tree", mode: "040000", sha: SHA, size: null },
        { path: "src/a.ts", type: "blob", mode: "100644", sha: SHA, size: 10 },
      ],
    });
  });

  it("conta os commits pela última página do Link e lê o mais antigo", async () => {
    const link = `<https://api.github.com/repositories/1/commits?sha=${SHA}&per_page=1&page=2>; rel="next", <https://api.github.com/repositories/1/commits?sha=${SHA}&per_page=1&page=42>; rel="last"`;
    const oldest = { sha: "b".repeat(40), commit: { committer: { date: "2026-11-01T08:00:00Z" } } };
    const { fetchImpl, calls } = fakeFetch(() => json([COMMIT], 200, { link }), () => json([oldest]));
    expect(await client(fetchImpl).github.getCommitHistory("a", "b", SHA)).toEqual({ count: 42, firstCommitAt: "2026-11-01T08:00:00.000Z" });
    expect(calls[1]!.url).toBe(`https://api.github.com/repos/a/b/commits?sha=${SHA}&per_page=1&page=42`);

    const single = fakeFetch(() => json([COMMIT]));
    expect(await client(single.fetchImpl).github.getCommitHistory("a", "b", SHA)).toEqual({ count: 1, firstCommitAt: "2026-12-10T10:00:00.000Z" });
  });

  it("conta os commits desde uma data; nenhum ou repositório vazio é 0", async () => {
    const since = new Date("2026-12-20T23:59:00.000Z");
    const link = '<https://api.github.com/repositories/1/commits?page=3>; rel="last"';
    const { fetchImpl, calls } = fakeFetch(() => json([COMMIT], 200, { link }));
    expect(await client(fetchImpl).github.countCommitsSince("a", "b", "main", since)).toBe(3);
    expect(calls[0]!.url).toBe("https://api.github.com/repos/a/b/commits?sha=main&since=2026-12-20T23%3A59%3A00.000Z&per_page=1");
    expect(await client(fakeFetch(() => json([])).fetchImpl).github.countCommitsSince("a", "b", "main", since)).toBe(0);
    expect(await client(fakeFetch(() => json({}, 409)).fetchImpl).github.countCommitsSince("a", "b", "main", since)).toBe(0);
  });

  it("lê o Link só com página numérica", () => {
    expect(lastPageOf(null)).toBeNull();
    expect(lastPageOf('<https://api.github.com/x?page=7>; rel="last"')).toBe(7);
    expect(lastPageOf('<https://api.github.com/x?page=abc>; rel="last"')).toBeNull();
    expect(lastPageOf('<https://api.github.com/x?page=2>; rel="next"')).toBeNull();
  });
});

describe("033/FR-029 o token e o repositório nunca vão ao log", () => {
  it("cada chamada registra só { op, status, durationMs }", async () => {
    const { fetchImpl } = fakeFetch(() => redirect(301, "https://api.github.com/repositories/42"), () => json(REPO));
    const { github, logs } = client(fetchImpl);
    await github.getRepository("Aluno-Secreto", "Projeto-Secreto");
    await github.getRepository("Aluno-Secreto", "x").catch(() => undefined);
    expect(logs.length).toBeGreaterThan(0);
    for (const { meta } of logs) expect(Object.keys(meta as object).sort()).toEqual(["durationMs", "op", "status"]);
    const text = JSON.stringify(logs);
    for (const secret of [TOKEN, "Aluno-Secreto", "Projeto-Secreto", "repositories/42"]) expect(text).not.toContain(secret);
  });

  it("os erros não citam token, dono nem repositório", async () => {
    const error = await client(fakeFetch(() => json({}, 404)).fetchImpl).github.getRepository("Aluno-Secreto", "Projeto-Secreto").catch((caught: unknown) => caught);
    expect(String((error as Error).message)).not.toMatch(/Aluno-Secreto|Projeto-Secreto|TOKEN/);
  });
});
