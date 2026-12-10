import { REPOSITORY_URL_INPUT_MAX } from "@repo/contracts";

/** A GitHub repository as the student named it (033 research RV5): the two validated path segments. */
export interface RepositoryRef {
  owner: string;
  repo: string;
}

/** GitHub's owner rule (as the `repository_deliveries.repository_url` CHECK). */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
/** GitHub's repository-name rule; `.`, `..` and `.git` are refused apart. */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
/**
 * The whole address: http(s), optional `www.`, the host `github.com` (any case), exactly two segments, an optional
 * `.git` and an optional final slash. No user, password, port, query, fragment or further path can match.
 */
const ADDRESS = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;

/**
 * Parses the student's address (033/FR-007, US2-2): `null` for anything but `http(s)://(www.)github.com/<owner>/<repo>`
 * with an optional `.git` and final slash, before any request. Pure: the input never becomes a host or a path beyond
 * the two segments, which the GitHub client URL-encodes (no SSRF).
 */
export function parseRepositoryUrl(input: string): RepositoryRef | null {
  if (input.length > REPOSITORY_URL_INPUT_MAX) return null;
  // Only the spaces and tabs a paste leaves around the address; any other control or non-ASCII character is refused.
  const trimmed = input.replace(/^[ \t]+|[ \t]+$/g, "");
  if (!/^[\x21-\x7e]+$/.test(trimmed)) return null;
  const match = ADDRESS.exec(trimmed);
  if (!match) return null;
  const [, owner = "", repo = ""] = match;
  // `/.git` alone is not a repository name, only the suffix the regex already strips.
  if (!OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === ".." || repo.toLowerCase() === ".git") return null;
  return { owner, repo };
}

/** The stored form, `https://github.com/<owner>/<repo>`, with the casing GitHub returns once checked. */
export function canonicalRepositoryUrl({ owner, repo }: RepositoryRef): string {
  return `https://github.com/${owner}/${repo}`;
}

/** GitHub names are case-insensitive: the same repository whatever the casing typed. */
export function sameRepository(a: RepositoryRef, b: RepositoryRef): boolean {
  return a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();
}
