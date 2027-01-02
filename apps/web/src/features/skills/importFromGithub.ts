import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { GithubPath } from "@fleetfrog/protocol/domain/github";
import { GitRef, ImportSkills, RepositorySkills } from "@fleetfrog/protocol/skills/skillImport";
import { ItemName } from "@fleetfrog/protocol/skills/skillSet";

import { describeFailure } from "./changeSkills.ts";
import { ReadSkillSet } from "./readSkillSet.ts";

export const FindOutcome = UiSchema.TaggedEnum({
  Found: { found: RepositorySkills },
  Failed: { message: Schema.String },
});

export const ImportOutcome = UiSchema.TaggedEnum({
  Imported: { names: Schema.Array(ItemName) },
  Failed: { message: Schema.String },
});

export class FindSkills extends Command.Service<FindSkills>()("Skills/findInRepository", {
  args: { owner: Schema.String, repository: GithubPath, ref: Schema.NullOr(GitRef) },
  success: FindOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, repository, ref }) =>
          api
            .request(
              owner,
              (client) =>
                client("FindRepositorySkills", { repository, ...(ref !== null && { ref }) }).pipe(
                  Effect.map((found) => FindOutcome.Found({ found })),
                  Effect.catchTag("InvalidAction", ({ reason }) =>
                    Effect.succeed(FindOutcome.Failed({ message: reason })),
                  ),
                ),
              "page",
            )
            .pipe(
              Effect.catchTag("Denied", () =>
                Effect.succeed(
                  FindOutcome.Failed({ message: "You don’t have access to this. Sign in again." }),
                ),
              ),
              Effect.orElseSucceed(() =>
                FindOutcome.Failed({
                  message: "Couldn’t reach your hub. Check your connection, then try again.",
                }),
              ),
            ),
    ),
  );
}

export class ImportFound extends Command.Service<ImportFound>()("Skills/import", {
  args: { owner: Schema.String, request: ImportSkills },
  success: ImportOutcome,
  invalidates: ({ owner }) => [ReadSkillSet.entry({ owner })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, request }) =>
          api
            .write(
              owner,
              (connection) =>
                connection.request(
                  (client) =>
                    client("ImportSkills", request).pipe(
                      Effect.map(({ imported }) => ImportOutcome.Imported({ names: imported })),
                      Effect.catchTag("InvalidAction", ({ reason }) =>
                        Effect.succeed(ImportOutcome.Failed({ message: reason })),
                      ),
                    ),
                  "page",
                ),
              { task: "import skills" },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(ImportOutcome.Failed({ message: describeFailure(error) })),
              ),
            ),
    ),
  );
}
