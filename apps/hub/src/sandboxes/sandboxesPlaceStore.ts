import { Context, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { reloadSettings } from "../settings/storedSettings.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ before: Schema.NullOr(MachineGroupId) })),
);

export class SandboxesPlaceStore extends Context.Service<
  SandboxesPlaceStore,
  {
    readonly reload: Effect.Effect<void>;
    readonly before: SubscriptionRef.SubscriptionRef<MachineGroupId | null>;
    readonly readForUpdate: Effect.Effect<MachineGroupId | null, StorageError>;
    readonly place: <E = never>(
      before: MachineGroupId | null,
      check?: () => Effect.Effect<void, E>,
    ) => Effect.Effect<void, StorageError | E>;
  }
>()("fleetfrog/SandboxesPlaceStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const read = sql`select sandboxes_before as before from settings where id=1 for update`.pipe(
        Effect.flatMap(decodeRows),
        Effect.map(([row]) => row?.before ?? null),
      );

      const before = yield* SubscriptionRef.make(yield* read);

      const reload = reloadSettings(before, read);

      const place = Effect.fn("SandboxesPlaceStore.place")(
        function* <E = never>(next: MachineGroupId | null, check?: () => Effect.Effect<void, E>) {
          if (check) {
            yield* sql`lock table settings in row exclusive mode`;
            yield* sql`lock table machine_groups in share mode`;
            yield* check();
          }

          yield* sql`insert into settings (id, sandboxes_before)
              values (1, (select id from machine_groups where id = ${next}))
              on conflict (id) do update set sandboxes_before = excluded.sandboxes_before`;
          yield* sql.afterCommit(reload);
        },
        sql.withTransaction,
        Effect.uninterruptible,
      );

      return { before, readForUpdate: read, place, reload };
    }),
  );
}
