import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { REDACT_PATHS } from "../../src/platform/logging/logging.module";

// 033 research RV14: the repository address, the GitHub token and an outgoing `Authorization` header never reach a log
// line, wherever they sit in the logged object.

const ADDRESS = "https://github.com/MARCADOR-REPO-033/projeto";
const TOKEN = "teste-033-TOKEN-GITHUB-LOG";

function capture(): { logger: pino.Logger; text: () => string } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString());
      done();
    },
  });
  return { logger: pino({ redact: { paths: REDACT_PATHS, censor: "[REDACTED]" } }, destination), text: () => lines.join("") };
}

describe("033/FR-027 redação dos logs da entrega por repositório", () => {
  it("o endereço no corpo da requisição e em qualquer objeto logado sai como [REDACTED]", () => {
    const { logger, text } = capture();
    logger.info({ req: { body: { repositoryUrl: ADDRESS } } }, "request");
    logger.warn({ delivery: { repositoryUrl: ADDRESS, revision: 2 } }, "repository_delivery");
    expect(text()).not.toContain("MARCADOR-REPO-033");
    expect(text()).toContain('"revision":2');
  });

  it("o token do GitHub e o cabeçalho Authorization de uma chamada de saída saem como [REDACTED]", () => {
    const { logger, text } = capture();
    logger.info({ config: { githubToken: TOKEN } }, "config");
    logger.info({ request: { headers: { Authorization: `Bearer ${TOKEN}` } } }, "outgoing");
    logger.info({ headers: { authorization: `Bearer ${TOKEN}` } }, "outgoing");
    logger.info({ op: "getRepository", status: 200, durationMs: 12 }, "github.request");
    expect(text()).not.toContain(TOKEN);
    expect(text()).toContain('"op":"getRepository"');
  });
});
