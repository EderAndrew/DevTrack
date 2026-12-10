import { describe, expect, it } from "vitest";
import { InvalidConfigError, loadConfig } from "../../src/platform/config/config.schema";

const TOKEN = "MARCADOR-TOKEN-GITHUB-033-abcdefghij";

const REPO_VARIABLES = ["REPO_DELIVERY_ENABLED", "GITHUB_TOKEN", "GITHUB_API_TIMEOUT_MS", "GITHUB_API_BASE_URL", "REPO_REVIEW_AGENT_PER_HOUR"];

/** An environment without any 033 variable (the test env file turns the delivery on). */
const withoutRepo = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const base: NodeJS.ProcessEnv = { ...env };
  for (const name of REPO_VARIABLES) delete base[name];
  return base;
};

/** A production environment that passes the 017, 019 and 024 guards (024-config.spec.ts). */
const production = (env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  ...withoutRepo(process.env),
  NODE_ENV: "production",
  SMTP_URL: "smtps://resend:senha@smtp.resend.com:465",
  MAIL_FROM: "DevTrack <nao-responda@devtrack.app>",
  MAIL_NOTICE_PROVIDER: "resend",
  MAIL_NOTICE_SECRET: "whsec_ZGV2dHJhY2stdGVzdC1tYWlsLW5vdGljZS1zZWNyZXQ=",
  CODE_RUNNER_ENABLED: "false",
  PUSH_ENABLED: "false",
  EXPO_PUSH_BASE_URL: "https://exp.host",
  ...env,
});

const failure = (env: NodeJS.ProcessEnv): InvalidConfigError => {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(InvalidConfigError);
    return error as InvalidConfigError;
  }
  throw new Error("the configuration was accepted");
};

/** 033 contracts/configuration.md: the repository delivery settings, validated at startup like every other variable. */
describe("033 configuração do Trabalho para casa por repositório", () => {
  it("033/FR-029 sem nada configurado a API sobe com a entrega desligada, sem token e com os padrões", () => {
    const config = loadConfig(production());
    expect(config.repoDelivery).toEqual({ enabled: false, githubToken: null, timeoutMs: 10_000, apiBaseUrl: null });
    expect(config.rateLimit.repoReviewAgentPerHour).toBe(200);
  });

  it("ligar a entrega sem o token do GitHub é um erro que cita só o nome da variável", () => {
    expect(failure(production({ REPO_DELIVERY_ENABLED: "true" })).variables).toEqual(["GITHUB_TOKEN"]);
    const error = failure(production({ REPO_DELIVERY_ENABLED: "true", GITHUB_TOKEN: "curto" }));
    expect(error.variables).toEqual(["GITHUB_TOKEN"]);
    expect(error.message).not.toContain("curto");
    const config = loadConfig(production({ REPO_DELIVERY_ENABLED: "true", GITHUB_TOKEN: TOKEN }));
    expect(config.repoDelivery).toMatchObject({ enabled: true, githubToken: TOKEN });
  });

  it("GITHUB_API_BASE_URL fora de NODE_ENV=test é um erro; no teste aponta o cliente para o GitHub falso", () => {
    expect(failure(production({ GITHUB_API_BASE_URL: "http://127.0.0.1:9998" })).variables).toEqual(["GITHUB_API_BASE_URL"]);
    expect(
      failure({ ...withoutRepo(process.env), NODE_ENV: "development", GITHUB_API_BASE_URL: "http://127.0.0.1:9998" }).variables,
    ).toEqual(["GITHUB_API_BASE_URL"]);
    const config = loadConfig({ ...withoutRepo(process.env), NODE_ENV: "test", GITHUB_API_BASE_URL: "http://127.0.0.1:9998/x" });
    expect(config.repoDelivery.apiBaseUrl).toBe("http://127.0.0.1:9998");
  });

  it("valores fora do formato são recusados pelo nome", () => {
    expect(failure(production({ REPO_DELIVERY_ENABLED: "sim" })).variables).toEqual(["REPO_DELIVERY_ENABLED"]);
    expect(failure(production({ GITHUB_API_TIMEOUT_MS: "0" })).variables).toEqual(["GITHUB_API_TIMEOUT_MS"]);
    expect(failure(production({ REPO_REVIEW_AGENT_PER_HOUR: "0" })).variables).toEqual(["REPO_REVIEW_AGENT_PER_HOUR"]);
    const config = loadConfig(production({ GITHUB_API_TIMEOUT_MS: "2500", REPO_REVIEW_AGENT_PER_HOUR: "50" }));
    expect(config.repoDelivery.timeoutMs).toBe(2500);
    expect(config.rateLimit.repoReviewAgentPerHour).toBe(50);
  });
});
