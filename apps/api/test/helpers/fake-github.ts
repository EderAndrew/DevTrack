import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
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
} from "../../src/modules/repo-deliveries/github/github.types";

/** A file of a commit: its content, or a symlink / submodule (listed, never followed, RV7). */
export type FakeFile = string | Buffer | { symlink: string } | { submodule: string };

export interface FakeCommitInput {
  sha: string;
  date: string | Date;
  /** The whole tree at this commit (not a diff). Omitted: the previous commit's files. */
  files?: Record<string, FakeFile>;
}

export interface FakeRepoInput {
  owner: string;
  repo: string;
  private?: boolean;
  defaultBranch?: string;
  /** Oldest first; the last one is the head of the default branch. Empty: an empty repository. */
  commits?: FakeCommitInput[];
}

/**
 * How a repository fails (033 tasks T002):
 * - `notFound`: every call answers 404 (as a deleted or renamed-away repository);
 * - `private`: the repository reads as private, everything else 404 (GitHub hides a private repository's content);
 * - `empty`: size 0 and the commits route answers 409;
 * - `rateLimited` / `timeout`: every call fails that way;
 * - `shaGone`: the branch still answers, but every read by SHA is 404 (a force-push removed the delivered commit);
 * - `tarballTooLarge`: the tarball always passes the cap (the snapshot falls back to blobs).
 */
export type FakeGitHubMode = "notFound" | "private" | "empty" | "rateLimited" | "timeout" | "shaGone" | "tarballTooLarge";

export type GitHubOperation =
  | "getRepository"
  | "getCommit"
  | "getTree"
  | "downloadTarball"
  | "getBlob"
  | "getCommitHistory"
  | "countCommitsSince";

interface StoredCommit {
  sha: string;
  committedAt: string;
  files: Map<string, FakeFile>;
}

interface StoredRepo {
  owner: string;
  repo: string;
  private: boolean;
  defaultBranch: string;
  commits: StoredCommit[];
  mode: FakeGitHubMode | null;
}

const key = (owner: string, repo: string) => `${owner}/${repo}`.toLowerCase();

const bytesOf = (file: string | Buffer) => (typeof file === "string" ? Buffer.from(file, "utf8") : file);

/** Git's blob id: SHA-1 of `blob <size>\0<content>`. */
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

const fakeSha = (text: string) => createHash("sha1").update(text).digest("hex");

/** A 40-hex commit id derived from a label, for readable tests (`commitSha("v1")`). */
export const commitSha = (label: string) => fakeSha(`commit:${label}`);

/**
 * Stands in for GitHub in every test (033 research RV5, RV7, RV9): repositories set up per test, a real gzip'd
 * tarball (ustar + pax, with GitHub's `pax_global_header` and the `<owner>-<repo>-<sha>/` prefix), the failure
 * modes above and a call counter per operation. Lookups ignore case and answer with the stored casing, like GitHub.
 */
export class FakeGitHub extends GitHubClient {
  readonly calls: Record<GitHubOperation, number> = FakeGitHub.zeroCalls();
  /** Every call fails this way until set back to null (an outage of GitHub, not of one repository). */
  failing: "rateLimited" | "timeout" | null = null;
  private readonly repos = new Map<string, StoredRepo>();

  private static zeroCalls(): Record<GitHubOperation, number> {
    return {
      getRepository: 0,
      getCommit: 0,
      getTree: 0,
      downloadTarball: 0,
      getBlob: 0,
      getCommitHistory: 0,
      countCommitsSince: 0,
    };
  }

  addRepo(input: FakeRepoInput): void {
    const stored: StoredRepo = {
      owner: input.owner,
      repo: input.repo,
      private: input.private ?? false,
      defaultBranch: input.defaultBranch ?? "main",
      commits: [],
      mode: null,
    };
    this.repos.set(key(input.owner, input.repo), stored);
    for (const commit of input.commits ?? []) this.pushTo(stored, commit);
  }

  /** A new commit on the default branch (a push after the delivery). */
  addCommit(owner: string, repo: string, commit: FakeCommitInput): void {
    this.pushTo(this.stored(owner, repo), commit);
  }

  /** Sets (or clears, with null) the failure mode of one repository. */
  setMode(owner: string, repo: string, mode: FakeGitHubMode | null): void {
    this.stored(owner, repo).mode = mode;
  }

  totalCalls(): number {
    return Object.values(this.calls).reduce((sum, n) => sum + n, 0);
  }

  reset(): void {
    this.repos.clear();
    this.failing = null;
    Object.assign(this.calls, FakeGitHub.zeroCalls());
  }

  async getRepository(owner: string, repo: string, options?: GitHubCallOptions): Promise<GitHubRepository> {
    const r = this.enter("getRepository", owner, repo, options, { allowPrivate: true });
    const empty = r.mode === "empty" || r.commits.length === 0;
    const head = r.commits.at(-1);
    const bytes = head ? [...head.files.values()].reduce((n, f) => n + (isContent(f) ? bytesOf(f).length : 0), 0) : 0;
    return {
      owner: r.owner,
      repo: r.repo,
      private: r.private || r.mode === "private",
      defaultBranch: r.commits.length === 0 ? null : r.defaultBranch,
      sizeKb: empty ? 0 : Math.max(1, Math.ceil(bytes / 1024)),
    };
  }

  async getCommit(owner: string, repo: string, ref: string, options?: GitHubCallOptions): Promise<GitHubCommit> {
    const r = this.enter("getCommit", owner, repo, options);
    if (r.mode === "empty" || r.commits.length === 0) throw new GitHubEmptyError();
    const commit = this.resolve(r, ref);
    return { sha: commit.sha, committedAt: commit.committedAt };
  }

  async getTree(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubTree> {
    const r = this.enter("getTree", owner, repo, options);
    const commit = this.bySha(r, sha);
    const entries: GitHubTreeEntry[] = [];
    for (const dir of directoriesOf(commit.files)) {
      entries.push({ path: dir, type: "tree", mode: "040000", sha: fakeSha(`tree:${commit.sha}:${dir}`), size: null });
    }
    for (const [path, file] of commit.files) entries.push(treeEntry(path, file));
    entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { entries, truncated: false };
  }

  async downloadTarball(owner: string, repo: string, sha: string, maxBytes: number, options?: GitHubCallOptions): Promise<Buffer> {
    const r = this.enter("downloadTarball", owner, repo, options);
    const commit = this.bySha(r, sha);
    if (r.mode === "tarballTooLarge") throw new GitHubTarballTooLargeError();
    const archive = buildTarball(`${r.owner}-${r.repo}-${commit.sha.slice(0, 7)}`, commit);
    if (archive.length > maxBytes) throw new GitHubTarballTooLargeError();
    return archive;
  }

  async getBlob(owner: string, repo: string, blobSha: string, options?: GitHubCallOptions): Promise<Buffer> {
    const r = this.enter("getBlob", owner, repo, options);
    for (const commit of r.commits) {
      for (const file of commit.files.values()) {
        if (isContent(file) && gitBlobSha(bytesOf(file)) === blobSha) return Buffer.from(bytesOf(file));
      }
    }
    throw new GitHubNotFoundError();
  }

  async getCommitHistory(owner: string, repo: string, sha: string, options?: GitHubCallOptions): Promise<GitHubCommitHistory> {
    const r = this.enter("getCommitHistory", owner, repo, options);
    const commit = this.bySha(r, sha);
    const index = r.commits.indexOf(commit);
    return { count: index + 1, firstCommitAt: r.commits[0]?.committedAt ?? null };
  }

  async countCommitsSince(owner: string, repo: string, ref: string, since: Date, options?: GitHubCallOptions): Promise<number> {
    const r = this.enter("countCommitsSince", owner, repo, options);
    if (r.commits.length === 0) return 0;
    const head = this.resolve(r, ref);
    const reachable = r.commits.slice(0, r.commits.indexOf(head) + 1);
    return reachable.filter((c) => new Date(c.committedAt).getTime() >= since.getTime()).length;
  }

  private pushTo(r: StoredRepo, commit: FakeCommitInput): void {
    if (!/^[0-9a-f]{40}$/.test(commit.sha)) throw new Error(`FakeGitHub: a commit SHA has 40 hex digits (${commit.sha})`);
    const previous = r.commits.at(-1)?.files ?? new Map<string, FakeFile>();
    const files = commit.files ? new Map(Object.entries(commit.files)) : new Map(previous);
    const committedAt = (commit.date instanceof Date ? commit.date : new Date(commit.date)).toISOString();
    r.commits.push({ sha: commit.sha, committedAt, files });
  }

  private stored(owner: string, repo: string): StoredRepo {
    const r = this.repos.get(key(owner, repo));
    if (!r) throw new Error(`FakeGitHub: no repository ${owner}/${repo}`);
    return r;
  }

  /** Counts the call, then applies the outage, the abort and the repository's mode. */
  private enter(
    op: GitHubOperation,
    owner: string,
    repo: string,
    options: GitHubCallOptions | undefined,
    { allowPrivate = false } = {},
  ): StoredRepo {
    this.calls[op] += 1;
    if (options?.signal?.aborted) throw new GitHubUnavailableError("TIMEOUT");
    if (this.failing === "rateLimited") throw new GitHubRateLimitedError();
    if (this.failing === "timeout") throw new GitHubUnavailableError("TIMEOUT");
    const r = this.repos.get(key(owner, repo));
    if (!r || r.mode === "notFound") throw new GitHubNotFoundError();
    if (r.mode === "rateLimited") throw new GitHubRateLimitedError();
    if (r.mode === "timeout") throw new GitHubUnavailableError("TIMEOUT");
    if (!allowPrivate && (r.private || r.mode === "private")) throw new GitHubNotFoundError();
    return r;
  }

  /** A branch name (the default branch's head) or a SHA. */
  private resolve(r: StoredRepo, ref: string): StoredCommit {
    if (ref === r.defaultBranch) {
      const head = r.commits.at(-1);
      if (!head) throw new GitHubEmptyError();
      return head;
    }
    return this.bySha(r, ref);
  }

  private bySha(r: StoredRepo, sha: string): StoredCommit {
    if (r.mode === "shaGone") throw new GitHubNotFoundError();
    const commit = r.commits.find((c) => c.sha === sha.toLowerCase());
    if (!commit) throw new GitHubNotFoundError();
    return commit;
  }
}

function isContent(file: FakeFile): file is string | Buffer {
  return typeof file === "string" || Buffer.isBuffer(file);
}

function treeEntry(path: string, file: FakeFile): GitHubTreeEntry {
  if (isContent(file)) {
    const bytes = bytesOf(file);
    return { path, type: "blob", mode: "100644", sha: gitBlobSha(bytes), size: bytes.length };
  }
  if ("symlink" in file) {
    const target = Buffer.from(file.symlink, "utf8");
    return { path, type: "blob", mode: "120000", sha: gitBlobSha(target), size: target.length };
  }
  return { path, type: "commit", mode: "160000", sha: file.submodule, size: null };
}

/** Every parent directory of the files, shallowest first. */
function directoriesOf(files: Map<string, FakeFile>): string[] {
  const dirs = new Set<string>();
  for (const path of files.keys()) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
  }
  return [...dirs].sort();
}

// --- tar (ustar + pax), as GitHub's codeload serves it -------------------------------------------------------

const BLOCK = 512;

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function header(name: string, size: number, typeflag: string, mtime: number, linkname = ""): Buffer {
  const block = Buffer.alloc(BLOCK, 0);
  block.write(name, 0, 100, "utf8");
  block.write(octal(typeflag === "5" ? 0o775 : 0o664, 8), 100, "ascii");
  block.write(octal(0, 8), 108, "ascii");
  block.write(octal(0, 8), 116, "ascii");
  block.write(octal(size, 12), 124, "ascii");
  block.write(octal(mtime, 12), 136, "ascii");
  block.write("        ", 148, "ascii");
  block.write(typeflag, 156, "ascii");
  block.write(linkname, 157, 100, "utf8");
  block.write("ustar\0", 257, "ascii");
  block.write("00", 263, "ascii");
  block.write("root", 265, "ascii");
  block.write("root", 297, "ascii");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
  return block;
}

function padded(content: Buffer): Buffer {
  const rest = content.length % BLOCK;
  return rest === 0 ? content : Buffer.concat([content, Buffer.alloc(BLOCK - rest, 0)]);
}

/** A pax record `"<len> key=value\n"`, where `len` counts the whole record. */
function paxRecord(name: string, value: string): string {
  const body = Buffer.byteLength(` ${name}=${value}\n`);
  let length = body + 1;
  while (String(length).length + body !== length) length = String(length).length + body;
  return `${length} ${name}=${value}\n`;
}

function entry(path: string, typeflag: string, content: Buffer, mtime: number, linkname = ""): Buffer[] {
  const blocks: Buffer[] = [];
  const records: string[] = [];
  if (Buffer.byteLength(path) > 100) records.push(paxRecord("path", path));
  if (Buffer.byteLength(linkname) > 100) records.push(paxRecord("linkpath", linkname));
  if (records.length > 0) {
    const pax = Buffer.from(records.join(""), "utf8");
    blocks.push(header("PaxHeader", pax.length, "x", mtime), padded(pax));
  }
  blocks.push(header(path.slice(0, 100), content.length, typeflag, mtime, linkname.slice(0, 100)));
  if (content.length > 0) blocks.push(padded(content));
  return blocks;
}

/** The commit's files as GitHub's tarball: global header with the SHA, the prefix directory, then each entry. */
export function buildTarball(prefix: string, commit: { sha: string; committedAt: string; files: Map<string, FakeFile> }): Buffer {
  const mtime = Math.floor(new Date(commit.committedAt).getTime() / 1000);
  const global = Buffer.from(paxRecord("comment", commit.sha), "utf8");
  const blocks: Buffer[] = [header("pax_global_header", global.length, "g", mtime), padded(global)];
  blocks.push(...entry(`${prefix}/`, "5", Buffer.alloc(0), mtime));
  for (const dir of directoriesOf(commit.files)) blocks.push(...entry(`${prefix}/${dir}/`, "5", Buffer.alloc(0), mtime));
  for (const [path, file] of [...commit.files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (isContent(file)) blocks.push(...entry(`${prefix}/${path}`, "0", bytesOf(file), mtime));
    else if ("symlink" in file) blocks.push(...entry(`${prefix}/${path}`, "2", Buffer.alloc(0), mtime, file.symlink));
    // A submodule is only a tree entry: GitHub's tarball leaves an empty directory.
    else blocks.push(...entry(`${prefix}/${path}/`, "5", Buffer.alloc(0), mtime));
  }
  blocks.push(Buffer.alloc(BLOCK * 2, 0));
  return gzipSync(Buffer.concat(blocks));
}
