# Configuration: 033

`apps/api/src/platform/config/config.schema.ts`, `.env.example`, `.env.test.example`, `docs/deploy/hostinger.md`.

| Variable | Default | Rule |
|----------|---------|------|
| `REPO_DELIVERY_ENABLED` | `"false"` | Kill switch of the homework delivery, the apply of HOMEWORK and the analyses. |
| `GITHUB_TOKEN` | — | Required when `REPO_DELIVERY_ENABLED=true` (config error "obrigatório quando REPO_DELIVERY_ENABLED=true"). A fine-grained token with **public repositories read-only** access and no other permission. Never logged (pino redaction of the config dump and of `authorization` headers). |
| `GITHUB_API_TIMEOUT_MS` | `10000` | Per call; the tarball download uses 6× this value and the tool timeout (90 s) as ceilings. |
| `REPO_REVIEW_AGENT_PER_HOUR` | `200` | `repo-reviewer` hourly limit (006 per-agent limit). |
| `GITHUB_API_BASE_URL` | — | **Only accepted when `NODE_ENV=test`** (config error otherwise): points the client at the local fake GitHub server of the E2E. Production always uses the two fixed hosts. |

The API boots with the defaults (feature off). In tests the GitHub client is replaced by `FakeGitHub`
(`test/helpers/fake-github.ts`); no test calls the real GitHub except the opt-in `eval:repo-review`, which also uses
fixtures.

Hostinger beta: set `REPO_DELIVERY_ENABLED=true` and `GITHUB_TOKEN` in `deploy/hostinger` env after the release gate;
the deploy guide gets a "Trabalho para casa" section.
