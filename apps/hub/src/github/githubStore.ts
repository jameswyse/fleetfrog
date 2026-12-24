import { Context, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { GithubToken } from "@fleetfrog/protocol/domain/github";

import { JsonColumn } from "../persistence/database.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const GithubConnection = Schema.Struct({ token: GithubToken, login: Schema.String });
export type GithubConnection = typeof GithubConnection.Type;

const StoredJson = JsonColumn(GithubConnection);
const encodeStored = Schema.encodeSync(StoredJson);

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ github_json: Schema.NullOr(StoredJson) })),
);

export class GithubStore extends Context.Service<
  GithubStore,
  {
    readonly connection: SubscriptionRef.SubscriptionRef<GithubConnection | null>;
    readonly save: <E, R>(
      next: GithubConnection | null,
      recordChange: (previous: GithubConnection | null) => Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, E | StorageError, R>;
  }
>()("fleetfrog/GithubStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = sql`select github_json from settings where id=1 for update`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map(([stored]) => stored?.github_json ?? null),
      );

      const connection = yield* SubscriptionRef.make(yield* read);

      const save = Effect.fn("GithubStore.save")(
        <E, R>(
          next: GithubConnection | null,
          recordChange: (previous: GithubConnection | null) => Effect.Effect<void, E, R>,
        ) =>
          SubscriptionRef.updateEffect(connection, () =>
            Effect.gen(function* () {
              yield* sql`insert into settings (id) values (1) on conflict (id) do nothing`;
              const previous = yield* read;
              const encoded = next === null ? null : encodeStored(next);
              yield* sql`update settings set github_json=${encoded} where id=1`;
              yield* recordChange(previous);

              return next;
            }).pipe(sql.withTransaction),
          ),
        Effect.uninterruptible,
      );

      return { connection, save };
    }),
  );
}
