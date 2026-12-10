import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ROOT } from "./helpers/env";

/**
 * 033 research RV5–RV8, RV14 (constitution IV, IX): the repository is read, never run. `repo-deliveries` and `repo-review`
 * start no process and reach no sandbox; only `repo-deliveries/github/**` makes a request or names a GitHub API host
 * (the student's address never becomes a host); the analysis never writes a grade (the teacher decides, 033/FR-025);
 * no log or audit call carries the address, the commit, the code or the model's texts; the model's read tool never
 * goes through the student's delivery service; and points are integer hundredths, never floats.
 */

const DELIVERIES_DIR = "src/modules/repo-deliveries/";
const REVIEW_DIR = "src/modules/repo-review/";
const GITHUB_DIR = "src/modules/repo-deliveries/github/";
const TOOL_DIR = "src/modules/repo-review/definitions/";

function sources(dir: string): string[] {
  const absolute = join(API_ROOT, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(API_ROOT, path)).isDirectory()) return sources(path);
    return /\.ts$/.test(name) ? [path] : [];
  });
}

const production = (dir: string) => sources(dir).filter((file) => !/\.(spec|test)\.ts$/.test(file));
const bothModules = () => [...production(DELIVERIES_DIR), ...production(REVIEW_DIR)];
const read = (file: string) => readFileSync(join(API_ROOT, file), "utf8");

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;
const importsOf = (text: string) => [...text.matchAll(IMPORT_SPECIFIER)].map(([, specifier]) => specifier!);

/** The API-relative targets of a file's relative imports. */
const relativeTargets = (file: string, text = read(file)) =>
  importsOf(text)
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => relative(API_ROOT, resolve(join(API_ROOT, dirname(file)), specifier)));

/** Code lines only: a comment may explain what the module does not do. */
const isComment = (line: string) => /^\s*(\*|\/\/|\/\*)/.test(line);
const offendingLines = (file: string, patterns: readonly RegExp[], text = read(file)) =>
  text.split("\n").flatMap((line, index) => (!isComment(line) && patterns.some((pattern) => pattern.test(line)) ? [`${file}:${index + 1}: ${line.trim()}`] : []));

/** Process, sandbox and Code Runner modules (019): nothing of the repository is executed (033/FR-019). */
const EXECUTION_MODULE = /^(node:)?(child_process|cluster|worker_threads|vm)$|^dockerode$/;
const EXECUTION_TARGET = /(^|\/)(code-runner|code-runs)(\/|$)/;
const EXECUTION_CALL = [/\beval\s*\(/, /\bnew\s+Function\b/];

/** A request or a GitHub API host: only the client under `github/` (RV5). */
const NETWORK = [/\bfetch\s*\(/, /api\.github\.com/, /codeload\.github\.com/, /\bnode:(https?|net|tls|dns)\b|["'](https?|net|tls|dns)["']/];

/** The grade writers: the 011 grading, the 012 submission and results, the teacher's grading service. */
const GRADE_WRITER = /(^|\/)(works\/grading|activities\/(submission|results)|activities\/attempts-review\.service)(\/|\.|$)/;

/** The student's delivery service: the model's tool reads its own request, never through it (RV8). */
const DELIVERY_SERVICE = /(^|\/)repo-deliveries\/(?!github\/|repo-url$)[^/]*$/;

/** What never goes to the audit trail or a log line (RV14). */
const CONTENT = /\b(repositoryUrl|repository_url|commitSha|commit_sha|content|overview|feedbackDraft|feedback_draft|justification)\b/;
/** An audit record or a log call, up to its matching parenthesis. */
const SINK = /\b(?:audit\.record|logger\.(?:log|warn|error|debug|verbose|fatal|info)|console\.(?:log|warn|error|info|debug))\s*\(/g;

function sinkCalls(text: string): { line: number; args: string }[] {
  const calls: { line: number; args: string }[] = [];
  for (const match of text.matchAll(SINK)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (end < text.length && depth > 0) {
      const char = text[end]!;
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      end += 1;
    }
    calls.push({ line: text.slice(0, match.index).split("\n").length, args: text.slice(start, end - 1) });
  }
  return calls;
}

const contentInSinks = (file: string, text = read(file)) =>
  sinkCalls(text)
    .filter(({ args }) => CONTENT.test(args))
    .map(({ line, args }) => `${file}:${line} ${args.replace(/\s+/g, " ").slice(0, 120)}`);

/** Points as integer hundredths (the works and activities guards' patterns). */
const FLOAT = [/\bparseFloat\s*\(/, /\bNumber\s*\(/, /\.toNumber\s*\(/];

const executionIn = (file: string, text = read(file)) => [
  ...importsOf(text)
    .filter((specifier) => EXECUTION_MODULE.test(specifier))
    .map((specifier) => `${file} → ${specifier}`),
  ...relativeTargets(file, text)
    .filter((target) => EXECUTION_TARGET.test(target))
    .map((target) => `${file} → ${target}`),
  ...offendingLines(file, EXECUTION_CALL, text),
];

describe("033 fronteiras da entrega por repositório e da análise (research RV5–RV8, RV14)", () => {
  it("varre os dois módulos", () => {
    expect(production(DELIVERIES_DIR)).toContain("src/modules/repo-deliveries/repo-url.ts");
    expect(production(GITHUB_DIR)).toContain("src/modules/repo-deliveries/github/github.types.ts");
  });

  it("033/FR-019 nada do repositório é executado: nenhum processo, vm, Docker, eval nem Code Runner", () => {
    expect(bothModules().flatMap((file) => executionIn(file))).toEqual([]);
  });

  it("033/FR-018 só repo-deliveries/github/** faz requisições ou nomeia os hosts da API do GitHub", () => {
    const outside = bothModules().filter((file) => !file.startsWith(GITHUB_DIR));
    expect(outside.flatMap((file) => offendingLines(file, NETWORK))).toEqual([]);
  });

  it("033/FR-025 a análise não importa quem grava nota (correção, entrega, resultados, revisão do professor)", () => {
    const offenders = production(REVIEW_DIR).flatMap((file) =>
      relativeTargets(file)
        .filter((target) => GRADE_WRITER.test(target))
        .map((target) => `${file} → ${target}`),
    );
    expect(offenders).toEqual([]);
  });

  it("033/FR-027 auditoria e logs de repo-* sem endereço, commit, código nem textos do modelo", () => {
    expect(bothModules().flatMap((file) => contentInSinks(file))).toEqual([]);
  });

  it("033/FR-021 a ferramenta do modelo não passa pelo serviço de entrega do aluno", () => {
    const offenders = production(TOOL_DIR).flatMap((file) =>
      relativeTargets(file)
        .filter((target) => DELIVERY_SERVICE.test(target))
        .map((target) => `${file} → ${target}`),
    );
    expect(offenders).toEqual([]);
  });

  it("033/FR-022 pontos em centésimos inteiros: nenhum parseFloat, Number( ou .toNumber()", () => {
    expect(bothModules().flatMap((file) => offendingLines(file, FLOAT))).toEqual([]);
  });

  it("controle: cada varredura acha o padrão proibido num exemplo", () => {
    const file = "src/modules/repo-review/sample.ts";
    const sample = [
      'import { spawn } from "node:child_process";',
      'import { DockerSandbox } from "../../code-runner/sandbox/docker-sandbox";',
      'const answer = await fetch("https://api.github.com/repos/a/b");',
      'import { registerSubmission } from "../activities/submission/register";',
      'import { AttemptsReviewService } from "../activities/attempts-review.service";',
      "this.audit.record(tx, { type: \"repo_review.completed\", metadata: { attemptId, overview: result.overview } });",
      'this.logger.warn({ requestId, repositoryUrl }, "repo_review.failed");',
      "this.logger.log({ requestId, criteriaCount }, \"repo_review.completed\");",
      "const points = parseFloat(output.points);",
      'import { RepositoryDeliveryService } from "../../repo-deliveries/repository-delivery.service";',
    ].join("\n");
    expect(executionIn(file, sample)).toEqual([`${file} → node:child_process`, `${file} → src/code-runner/sandbox/docker-sandbox`]);
    expect(offendingLines(file, NETWORK, sample).map((line) => line.split(": ")[0])).toEqual([`${file}:3`]);
    expect(relativeTargets(file, sample).filter((target) => GRADE_WRITER.test(target))).toEqual([
      "src/modules/activities/submission/register",
      "src/modules/activities/attempts-review.service",
    ]);
    expect(contentInSinks(file, sample).map((line) => line.split(" ")[0])).toEqual([`${file}:6`, `${file}:7`]);
    expect(offendingLines(file, FLOAT, sample).map((line) => line.split(": ")[0])).toEqual([`${file}:9`]);
    const tool = "src/modules/repo-review/definitions/read-repo-review-request.tool.ts";
    expect(relativeTargets(tool, sample).filter((target) => DELIVERY_SERVICE.test(target))).toEqual(["src/modules/repo-deliveries/repository-delivery.service"]);
    // The GitHub port and the URL parser are allowed to the tool's side.
    const allowed = 'import { GitHubClient } from "../../repo-deliveries/github/github.types";\nimport { parseRepositoryUrl } from "../../repo-deliveries/repo-url";';
    expect(relativeTargets(tool, allowed).filter((target) => DELIVERY_SERVICE.test(target))).toEqual([]);
  });
});
