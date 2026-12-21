import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { RepositoryLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultPollingSettings, PollingSettings } from "@fleetfrog/protocol/domain/polling";
import {
  RepositoryLayout,
  unsavedRepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { JsonColumn } from "../persistence/database.ts";

import type { SavedRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const LayoutJson = JsonColumn(RepositoryLayout);
const encodeLayout = Schema.encodeSync(LayoutJson);
const encodePolling = Schema.encodeSync(JsonColumn(PollingSettings));

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ layout: Schema.NullOr(LayoutJson), revision: Schema.Int })),
);

export class RepositoryLayoutStore extends Context.Service<
  RepositoryLayoutStore,
  {
    readonly get: (userId: UserId | null) => Effect.Effect<SavedRepositoryLayout>;
    readonly save: (
      userId: UserId | null,
      layout: RepositoryLayout,
      revision: number,
    ) => Effect.Effect<number, RepositoryLayoutChanged>;
  }
>()("fleetfrog/RepositoryLayoutStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const get = Effect.fn("RepositoryLayoutStore.get")(
        (userId: UserId | null) =>
          (userId === null
            ? sql`select open_repository_layout_json as layout, open_repository_layout_revision as revision from settings where id = 1`
            : sql`select repository_layout_json as layout, repository_layout_revision as revision from users where id = ${userId}`
          ).pipe(
            Effect.flatMap(decodeRows),
            Effect.map(([row]) => ({
              layout: row?.layout ?? unsavedRepositoryLayout.layout,
              revision: row?.revision ?? unsavedRepositoryLayout.revision,
            })),
          ),
        Effect.orDie,
      );

      return {
        get,
        save: Effect.fn("RepositoryLayoutStore.save")(
          function* (userId, layout, revision) {
            if (userId === null && revision === 0) {
              yield* sql`insert into settings (id, polling_json) values (1, ${encodePolling(defaultPollingSettings)})
                on conflict (id) do nothing`;
            }

            const encoded = encodeLayout(layout);

            const updated = yield* userId === null
              ? sql`update settings set open_repository_layout_json = ${encoded}, open_repository_layout_revision = open_repository_layout_revision + 1
                    where id = 1 and open_repository_layout_revision = ${revision} returning id`
              : sql`update users set repository_layout_json = ${encoded}, repository_layout_revision = repository_layout_revision + 1
                    where id = ${userId} and repository_layout_revision = ${revision} returning id`;

            if (updated.length === 0) {
              return yield* new RepositoryLayoutChanged({ current: yield* get(userId) });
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
