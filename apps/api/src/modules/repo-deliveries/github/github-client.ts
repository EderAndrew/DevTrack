import { Logger } from "@nestjs/common";
import {
  type GitHubCallOptions,
  GitHubClient,
  type GitHubCommit,
  type GitHubCommitHistory,
  GitHubEmptyError,
  GitHubNotFoundError,
  GitHubRateLimitedError,
  type GitHubRepository,
  GitHubTarballTooLargeError,
  type GitHubTree,
  type GitHubTreeEntry,
  GitHubUnavailableError,
} from "./github.types";

/** The REST API: the only host a request starts at (033 research RV5). */
export const GITHUB_API_ORIGIN = "https://api.github.com";
/** Where `GET …/tarball/{sha}` redirects: the only host a tarball is downloaded from. */
export const GITHUB_CODELOAD_ORIGIN = "https://codeload.github.com";
/** A renamed repository answers 301 to its new `/repositories/{id}` URL; followed at most this many times. */
export const GITHUB_MAX_REDIRECTS = 3;

const API_VERSION = "2022-11-28";
const JSON_MEDIA = "application/vnd.github+json";
const RAW_MEDIA = "application/vnd.github.raw+json";

export interface GitHubRestOptions {
  /** `GITHUB_TOKEN`: sent only to the API origin, never logged or put in an error. */
  token: string | null;
  /** `GITHUB_API_TIMEOUT_MS`, per call (the body included). */
  timeoutMs: number;
  /** `GITHUB_API_BASE_URL`: accepted by the config only under `NODE_ENV=test`; it then stands in for both hosts. */
  apiBaseUrl?: string | null;
  /** Injected by the unit test. */
  fetch?: typeof fetch;
  /** Gets `{ op, status, durationMs }` only. */
  logger?: Pick<Logger, "log">;
}

type Operation = "getRepository" | "getCommit" | "getTree" | "downloadTarball" | "getBlob" | "getCommitHistory" | "countCommitsSince";

interface RequestSpec {
  op: Operation;
  /** Built only from fixed text and URL-encoded segments. */
  path: string;
  accept: string;
  /** The tarball's redirect, the only one allowed off the API origin. */
  allowCodeload?: boolean;
  signal?: AbortSignal;
}

/** A path segment of the user's (validated) input or of GitHub's answer, encoded so it can't add a segment. */
const segment = (value: string) => encodeURIComponent(value);

/**
 * GitHub REST over `fetch` (033 research RV5): no SDK. Every request starts at `https://api.github.com` with the
 * read token and the API version header; redirects are followed by hand, a renamed repository's 301 only within the
 * API origin and the tarball's 302 only to `https://codeload.github.com` (without the token). Each call has a timeout
 * and honours the caller's `AbortSignal`. Statuses become the port's typed errors; nothing of the repository, the path
 * or the token reaches a log or an error message.
 */
export class GitHubRestClient extends GitHubClient {
  readonly #token: string | null;
  readonly #timeoutMs: number;
  readonly #apiOrigin: string;
  readonly #codeloadOrigin: string;
  readonly #fetch: typeof fetch;
  readonly #logger: Pick<Logger, "log">;

  constructor(options: GitHubRestOptions) {
    super();
    this.#token = options.token;
    this.#timeoutMs = options.timeoutMs;
    const testOrigin = options.apiBaseUrl ? new URL(options.apiBaseUrl).origin : null;
    this.#apiOrigin = testOrigin ?? GITHUB_API_ORIGIN;
    this.#codeloadOrigin = testOrigin ?? GITHUB_CODELOAD_ORIGIN;
    this.#fetch = options.fetch ?? fetch;
    this.#logger = options.logger ?? new Logger("GitHubClient");
  }

  async getRepository(owner: string, repo: string, options?: GitHubCallOptions): Promise<GitHubRepository> {
    const response = await this.request({ op: "getRepository", path: `/repos/${segment(owner)}/${segment(repo)}`, accept: JSON_MEDIA, signal: options?.signal });
    if (response.status === 404 || response.status === 451) throw new GitHubNotFoundError();
    const body = await this.json(this.expectOk(response));
    const login = at(body, "owner", "login");
    const name = at(body, "name");
    const branch = at(body, "default_branch");
    const size = at(body, "size");
    if (typeof login !== "string" || typeof name !== "string") throw new GitHubUnavailableError("SERVER");
    return {
      owner: login,
      repo: name,
      private: at(body, "private") !== false,
      defaultBranch: typeof branch === "string" && branch.length > 0 ? branch : null,
      sizeKb: typeof size === "number" && Number.isInteger(size) ? size : 0,
    };
  }

  async getCommit(owner: string, repo: string, ref: string, options?: GitHubCallOptions): Promise<GitHubCommit> {
    const response = await this.request({ op: "getCommit", path: `/repos/${segment(owner)}/${segment(repo)}/commits/${segment(ref)}`, accept: JSON_MEDIA, signal: options?.signal });
    if (response.status === 409) throw new GitHubEmptyError();
    if (response.status === 404 || response.status === 422 || response.status === 451) throw new GitHubNotFoundError();
    return commitOf(await this.json(this.expectOk(response)));
  }

  async getTree(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubTree> {
    const response = await this.request({
      op: "getTree",
      path: `/repos/${segment(owner)}/${segment(repo)}/git/trees/${segment(sha)}?recursive=1`,
      accept: JSON_MEDIA,
      signal: options?.signal,
    });
    if (response.status === 404 || response.status === 409 || response.status === 422 || response.status === 451) throw new GitHubNotFoundError();
    const body = await this.json(this.expectOk(response));
    const tree = at(body, "tree");
    if (!Array.isArray(tree)) throw new GitHubUnavailableError("SERVER");
    return { entries: tree.flatMap(treeEntryOf), truncated: at(body, "truncated") === true };
  }

  async downloadTarball(owner: string, repo: string, sha: string, maxBytes: number, options?: GitHubCallOptions): Promise<Buffer> {
    const response = await this.request({
      op: "downloadTarball",
      path: `/repos/${segment(owner)}/${segment(repo)}/tarball/${segment(sha)}`,
      accept: JSON_MEDIA,
      allowCodeload: true,
      signal: options?.signal,
    });
    if (response.status === 404 || response.status === 422 || response.status === 451) throw new GitHubNotFoundError();
    return this.bytes(this.expectOk(response), maxBytes);
  }

  async getBlob(owner: string, repo: string, blobSha: string, options?: GitHubCallOptions): Promise<Buffer> {
    const response = await this.request({ op: "getBlob", path: `/repos/${segment(owner)}/${segment(repo)}/git/blobs/${segment(blobSha)}`, accept: RAW_MEDIA, signal: options?.signal });
    if (response.status === 404 || response.status === 422 || response.status === 451) throw new GitHubNotFoundError();
    return this.bytes(this.expectOk(response), Number.MAX_SAFE_INTEGER);
  }

  async getCommitHistory(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubCommitHistory> {
    const base = `/repos/${segment(owner)}/${segment(repo)}/commits?sha=${segment(sha)}&per_page=1`;
    const first = await this.commitsPage("getCommitHistory", base, options);
    if (first === null) return { count: 0, firstCommitAt: null };
    if (first.lastPage === null) return { count: first.items.length, firstCommitAt: first.items[0] ? commitOf(first.items[0]).committedAt : null };
    // Newest first, one per page: the last page holds the oldest commit, and its number is the count.
    const last = await this.commitsPage("getCommitHistory", `${base}&page=${first.lastPage}`, options);
    const oldest = last?.items[0];
    return { count: first.lastPage, firstCommitAt: oldest ? commitOf(oldest).committedAt : null };
  }

  async countCommitsSince(owner: string, repo: string, ref: string, since: Date, options?: GitHubCallOptions): Promise<number> {
    const path = `/repos/${segment(owner)}/${segment(repo)}/commits?sha=${segment(ref)}&since=${segment(since.toISOString())}&per_page=1`;
    const page = await this.commitsPage("countCommitsSince", path, options);
    if (page === null) return 0;
    return page.lastPage ?? page.items.length;
  }

  /** One page of `GET …/commits` (`per_page=1`), with the number of the `rel="last"` page; null for an empty repository. */
  private async commitsPage(op: Operation, path: string, options?: GitHubCallOptions): Promise<{ items: Record<string, unknown>[]; lastPage: number | null } | null> {
    const response = await this.request({ op, path, accept: JSON_MEDIA, signal: options?.signal });
    if (response.status === 409) return null;
    if (response.status === 404 || response.status === 422 || response.status === 451) throw new GitHubNotFoundError();
    const lastPage = lastPageOf(response.headers.get("link"));
    const body: unknown = await this.parse(this.expectOk(response));
    if (!Array.isArray(body)) throw new GitHubUnavailableError("SERVER");
    return { items: body.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object"), lastPage };
  }

  /**
   * Sends a GET to the API origin and follows redirects by hand: 301/307/308 only to the API origin, and with
   * `allowCodeload` a 302 only to codeload; anything else → unavailable. The token goes to the API origin only.
   */
  private async request(spec: RequestSpec): Promise<Response> {
    const started = Date.now();
    const signal = spec.signal ? AbortSignal.any([spec.signal, AbortSignal.timeout(this.#timeoutMs)]) : AbortSignal.timeout(this.#timeoutMs);
    let url = new URL(`${this.#apiOrigin}${spec.path}`);
    /** The last status seen, for the log line written in `finally` (0: no answer). */
    const seen = { status: 0 };
    try {
      for (let hop = 0; ; hop += 1) {
        const toApi = url.origin === this.#apiOrigin;
        const response = await this.#fetch(url, {
          method: "GET",
          headers: {
            Accept: spec.accept,
            "X-GitHub-Api-Version": API_VERSION,
            "User-Agent": "devtrack-api",
            ...(toApi && this.#token ? { Authorization: `Bearer ${this.#token}` } : {}),
          },
          redirect: "manual",
          signal,
        });
        seen.status = response.status;
        if (response.status < 300 || response.status >= 400) {
          this.rejectRateLimit(response);
          if (response.status >= 500) throw new GitHubUnavailableError("SERVER");
          return response;
        }
        if (hop >= GITHUB_MAX_REDIRECTS) throw new GitHubUnavailableError("SERVER");
        url = this.redirectTarget(response, url, spec);
        await response.body?.cancel();
      }
    } catch (error) {
      if (error instanceof GitHubUnavailableError || error instanceof GitHubRateLimitedError) throw error;
      throw new GitHubUnavailableError(error instanceof Error && error.name === "TimeoutError" ? "TIMEOUT" : "NETWORK");
    } finally {
      this.#logger.log({ op: spec.op, status: seen.status, durationMs: Date.now() - started }, "github.request");
    }
  }

  private redirectTarget(response: Response, from: URL, spec: RequestSpec): URL {
    const location = response.headers.get("location");
    if (!location) throw new GitHubUnavailableError("SERVER");
    let target: URL;
    try {
      target = new URL(location, from);
    } catch {
      throw new GitHubUnavailableError("SERVER");
    }
    const permanent = response.status === 301 || response.status === 307 || response.status === 308;
    if (permanent && target.origin === this.#apiOrigin) return target;
    if (spec.allowCodeload && response.status === 302 && target.origin === this.#codeloadOrigin) return target;
    throw new GitHubUnavailableError("SERVER");
  }

  /** 429, or 403 with the limit exhausted (`x-ratelimit-remaining: 0` or a `retry-after`). */
  private rejectRateLimit(response: Response): void {
    const exhausted = response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after");
    if (response.status === 429 || (response.status === 403 && exhausted)) throw new GitHubRateLimitedError();
  }

  /** A status the operation did not handle: a refused token or an unexpected answer is GitHub's failure, never the student's. */
  private expectOk(response: Response): Response {
    if (!response.ok) throw new GitHubUnavailableError("SERVER");
    return response;
  }

  private async parse(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") throw new GitHubUnavailableError("TIMEOUT");
      throw new GitHubUnavailableError("SERVER");
    }
  }

  private async json(response: Response): Promise<Record<string, unknown>> {
    const body = await this.parse(response);
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new GitHubUnavailableError("SERVER");
    return body as Record<string, unknown>;
  }

  /** The body as bytes, aborted past `maxBytes` (declared length first, then counted while streaming). */
  private async bytes(response: Response, maxBytes: number): Promise<Buffer> {
    const declared = response.headers.get("content-length");
    if (declared !== null && /^\d+$/.test(declared) && BigInt(declared) > BigInt(maxBytes)) {
      await response.body?.cancel();
      throw new GitHubTarballTooLargeError();
    }
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new GitHubTarballTooLargeError();
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof GitHubTarballTooLargeError) throw error;
      throw new GitHubUnavailableError(error instanceof Error && error.name === "TimeoutError" ? "TIMEOUT" : "NETWORK");
    }
    return Buffer.concat(chunks);
  }
}

/** A nested field of a JSON answer, or undefined. */
function at(value: unknown, ...keys: string[]): unknown {
  let current = value;
  for (const key of keys) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, key)) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

function commitOf(body: Record<string, unknown>): GitHubCommit {
  const sha = at(body, "sha");
  const date = at(body, "commit", "committer", "date") ?? at(body, "commit", "author", "date");
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) || typeof date !== "string" || Number.isNaN(Date.parse(date))) {
    throw new GitHubUnavailableError("SERVER");
  }
  return { sha, committedAt: new Date(date).toISOString() };
}

function treeEntryOf(raw: unknown): GitHubTreeEntry[] {
  if (raw === null || typeof raw !== "object") return [];
  const entry = raw as Record<string, unknown>;
  if (typeof entry.path !== "string" || typeof entry.mode !== "string" || typeof entry.sha !== "string") return [];
  if (entry.type !== "blob" && entry.type !== "tree" && entry.type !== "commit") return [];
  const size = typeof entry.size === "number" && Number.isInteger(entry.size) ? entry.size : null;
  return [{ path: entry.path, type: entry.type, mode: entry.mode, sha: entry.sha, size }];
}

/** The `page` of the `rel="last"` link, or null (one page only). */
export function lastPageOf(link: string | null): number | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="last"/.exec(part);
    if (!match) continue;
    try {
      const page = new URL(match[1]!).searchParams.get("page");
      if (page && /^\d{1,7}$/.test(page)) return Number.parseInt(page, 10);
    } catch {
      return null;
    }
  }
  return null;
}
