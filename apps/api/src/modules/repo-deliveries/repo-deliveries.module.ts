import { Module } from "@nestjs/common";
import { APP_CONFIG } from "../../platform/config/config.module";
import type { AppConfig } from "../../platform/config/config.schema";
import { GitHubRestClient } from "./github/github-client";
import { GitHubClient } from "./github/github.types";

/**
 * The student's repository delivery of a homework (033). Phase 2 registers only the `GitHubClient` port, backed by the
 * REST adapter (research RV5); the tests replace it with `FakeGitHub` (`test/helpers/fake-github.ts`). The delivery
 * route and service arrive with US2.
 */
@Module({
  providers: [
    {
      provide: GitHubClient,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new GitHubRestClient({
          token: config.repoDelivery.githubToken,
          timeoutMs: config.repoDelivery.timeoutMs,
          apiBaseUrl: config.repoDelivery.apiBaseUrl,
        }),
    },
  ],
  exports: [GitHubClient],
})
export class RepoDeliveriesModule {}
