/**
 * The port of GitHub reads (033 research RV5, RV7, RV9). The API speaks only to this interface: the REST adapter in
 * `github-client.ts` is the one file that knows GitHub's hosts, and the tests use `FakeGitHub`
 * (`test/helpers/fake-github.ts`). `owner` and `repo` are the two segments `repo-url.ts` validated; nothing else of the
 * user's input reaches a request. The token is never logged.
 */

/** `GET /repos/{o}/{r}`: what the delivery check needs. `owner`/`repo` carry GitHub's casing. */
export interface GitHubRepository {
  owner: string;
  repo: string;
  private: boolean;
  /** Null when the repository has no branch yet. */
  defaultBranch: string | null;
  /** GitHub's `size` in KB; 0 = empty. */
  sizeKb: number;
}

/** The head commit of a branch (`GET /repos/{o}/{r}/commits/{ref}`). */
export interface GitHubCommit {
  sha: string;
  /** ISO 8601, the committer date. */
  committedAt: string;
}

/** One entry of `GET /repos/{o}/{r}/git/trees/{sha}?recursive=1`. `mode` 120000 = symlink, 160000 = submodule. */
export interface GitHubTreeEntry {
  path: string;
  type: "blob" | "tree" | "commit";
  mode: string;
  sha: string;
  /** Blobs only. */
  size: number | null;
}

export interface GitHubTree {
  entries: GitHubTreeEntry[];
  /** GitHub cut the listing (RV7 → partial). */
  truncated: boolean;
}

/** Commits reachable from a SHA (RV9): the count from the `Link: rel="last"` page and the oldest commit's date. */
export interface GitHubCommitHistory {
  count: number;
  firstCommitAt: string | null;
}

export interface GitHubCallOptions {
  signal?: AbortSignal;
}

/** The repository or the SHA does not exist, is not public, or GitHub answers 404/451 (404/422 for a SHA). */
export class GitHubNotFoundError extends Error {
  constructor() {
    super("github: not found");
    this.name = "GitHubNotFoundError";
  }
}

/** The repository has no commit (409 on the commits route). */
export class GitHubEmptyError extends Error {
  constructor() {
    super("github: empty repository");
    this.name = "GitHubEmptyError";
  }
}

/** GitHub could not answer: network, timeout, abort or 5xx. */
export class GitHubUnavailableError extends Error {
  constructor(readonly reason: "NETWORK" | "TIMEOUT" | "SERVER") {
    super(`github: unavailable (${reason})`);
    this.name = "GitHubUnavailableError";
  }
}

/** 403/429 with the rate limit exhausted. */
export class GitHubRateLimitedError extends Error {
  constructor() {
    super("github: rate limited");
    this.name = "GitHubRateLimitedError";
  }
}

/** The tarball passed the cap given to `downloadTarball` (RV7: 25 MB → per-file blobs). */
export class GitHubTarballTooLargeError extends Error {
  constructor() {
    super("github: tarball too large");
    this.name = "GitHubTarballTooLargeError";
  }
}

export abstract class GitHubClient {
  /** `GET /repos/{o}/{r}`. */
  abstract getRepository(owner: string, repo: string, options?: GitHubCallOptions): Promise<GitHubRepository>;
  /** `GET /repos/{o}/{r}/commits/{ref}`: the head of a branch (or a SHA's own commit). */
  abstract getCommit(owner: string, repo: string, ref: string, options?: GitHubCallOptions): Promise<GitHubCommit>;
  /** `GET /repos/{o}/{r}/git/trees/{sha}?recursive=1`. */
  abstract getTree(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubTree>;
  /** `GET /repos/{o}/{r}/tarball/{sha}` (gzip), aborted past `maxBytes` with `GitHubTarballTooLargeError`. */
  abstract downloadTarball(owner: string, repo: string, sha: string, maxBytes: number, options?: GitHubCallOptions): Promise<Buffer>;
  /** `GET /repos/{o}/{r}/git/blobs/{sha}`: one file's raw bytes. */
  abstract getBlob(owner: string, repo: string, blobSha: string, options?: GitHubCallOptions): Promise<Buffer>;
  /** `GET /repos/{o}/{r}/commits?sha={sha}&per_page=1` (+ its last page): the commits reachable from `sha`. */
  abstract getCommitHistory(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubCommitHistory>;
  /** `GET /repos/{o}/{r}/commits?sha={ref}&since={since}&per_page=1`: how many commits of `ref` are at or after `since`. */
  abstract countCommitsSince(owner: string, repo: string, ref: string, since: Date, options?: GitHubCallOptions): Promise<number>;
}
