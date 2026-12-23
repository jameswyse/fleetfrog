import { Context, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupNameTaken } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { StorageError } from "../persistence/storageFailure.ts";

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MachineGroup));

export class MachineGroupStore extends Context.Service<
  MachineGroupStore,
  {
    readonly all: Effect.Effect<ReadonlyArray<MachineGroup>, StorageError>;
    readonly save: (group: {
      readonly group: MachineGroup;
      readonly machines: ReadonlyArray<MachineId>;
    }) => Effect.Effect<void, StorageError | MachineGroupNameTaken>;
    readonly arrange: (
      groupIds: ReadonlyArray<MachineGroupId>,
    ) => Effect.Effect<void, StorageError>;
    readonly remove: (id: MachineGroupId) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/MachineGroupStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      return {
        all: sql`select id, name, color, icon from machine_groups order by position`.pipe(
          Effect.flatMap(decodeRows),
        ),
        save: Effect.fn("MachineGroupStore.save")(
          function* ({ group, machines }) {
            const { id, name } = group;

            const taken =
              yield* sql`select 1 from machine_groups where lower(name) = lower(${name}) and id <> ${id}`;

            if (taken.length > 0) {
              return yield* new MachineGroupNameTaken();
            }

            yield* sql`insert into machine_groups ${sql.insert(group)} on conflict (id) do update
            set name = excluded.name, color = excluded.color, icon = excluded.icon`;
            yield* sql`update machines set group_id = null where group_id = ${id}`;

            return yield* sql`update machines set group_id = ${id} where ${sql.in("id", machines)}`;
          },
          sql.withTransaction,
          Effect.asVoid,
        ),
        arrange: Effect.fn("MachineGroupStore.arrange")(
          (groupIds) => sql`update machine_groups set position = arranged.position
            from (
              select id, row_number() over (
                order by array_position(${groupIds}::text[], id), position
              ) as position from machine_groups
            ) arranged
            where machine_groups.id = arranged.id`,
          Effect.asVoid,
        ),
        remove: Effect.fn("MachineGroupStore.remove")(
          (id) => sql`delete from machine_groups where id = ${id}`,
          Effect.asVoid,
        ),
      };
    }),
  );
}
