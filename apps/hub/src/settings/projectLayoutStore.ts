import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ProjectLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { ProjectLayout, unsavedProjectLayout } from "@fleetfrog/protocol/domain/projectLayout";

import { JsonColumn } from "../persistence/database.ts";

import type { SavedProjectLayout } from "@fleetfrog/protocol/domain/projectLayout";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const LayoutJson = JsonColumn(ProjectLayout);
const encodeLayout = Schema.encodeSync(LayoutJson);
const encodePolling = Schema.encodeSync(JsonColumn(PollingSettings));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ layout: Schema.NullOr(LayoutJson), revision: Schema.Int })),
);

export class ProjectLayoutStore extends Context.Service<
  ProjectLayoutStore,
  {
    readonly get: (userId: UserId | null) => Effect.Effect<SavedProjectLayout>;
    readonly save: (
      userId: UserId | null,
      layout: ProjectLayout,
      revision: number,
    ) => Effect.Effect<number, ProjectLayoutChanged>;
  }
>()("fleetfrog/ProjectLayoutStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const get = Effect.fn("ProjectLayoutStore.get")(
        (userId: UserId | null) =>
          (userId === null
            ? sql`select open_project_layout_json as layout, open_project_layout_revision as revision from settings where id = 1`
            : sql`select project_layout_json as layout, project_layout_revision as revision from users where id = ${userId}`
          ).pipe(
            Effect.flatMap(decodeRows),
            Effect.map(([row]) => ({
              layout: row?.layout ?? unsavedProjectLayout.layout,
              revision: row?.revision ?? unsavedProjectLayout.revision,
            })),
          ),
        Effect.orDie,
      );

      return {
        get,
        save: Effect.fn("ProjectLayoutStore.save")(
          function* (userId, layout, revision) {
            if (userId === null && revision === 0) {
              yield* sql`insert into settings (id, polling_json) values (1, ${encodePolling(defaultPollingSettings)})
                on conflict (id) do nothing`;
            }

            const encoded = encodeLayout(layout);

            const updated = yield* userId === null
              ? sql`update settings set open_project_layout_json = ${encoded}, open_project_layout_revision = open_project_layout_revision + 1
                    where id = 1 and open_project_layout_revision = ${revision} returning id`
              : sql`update users set project_layout_json = ${encoded}, project_layout_revision = project_layout_revision + 1
                    where id = ${userId} and project_layout_revision = ${revision} returning id`;

            if (updated.length === 0) {
              return yield* new ProjectLayoutChanged({ current: yield* get(userId) });
            }

            return revision + 1;
          },
          sql.withTransaction,
          Effect.catchTag("SqlError", Effect.die),
        ),
      };
    }),
  );
}
