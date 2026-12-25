import { Context, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { StorageError } from "../persistence/storageFailure.ts";

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ before: Schema.NullOr(MachineGroupId) })),
);

export class SandboxesPlaceStore extends Context.Service<
  SandboxesPlaceStore,
  {
    readonly before: SubscriptionRef.SubscriptionRef<MachineGroupId | null>;
    readonly place: (before: MachineGroupId | null) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/SandboxesPlaceStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const saved = yield* sql`select sandboxes_before as before from settings where id = 1`.pipe(
        Effect.flatMap(decodeRows),
      );

      const before = yield* SubscriptionRef.make(saved[0]?.before ?? null);

      const place = Effect.fn("SandboxesPlaceStore.place")(
        (next: MachineGroupId | null) =>
          SubscriptionRef.updateEffect(before, () =>
            sql`insert into settings (id, sandboxes_before)
              values (1, (select id from machine_groups where id = ${next}))
              on conflict (id) do update set sandboxes_before = excluded.sandboxes_before
              returning sandboxes_before as before`.pipe(
              Effect.flatMap(decodeRows),
              Effect.map(([row]) => row?.before ?? null),
            ),
          ),
        Effect.uninterruptible,
      );

      return { before, place };
    }),
  );
}
