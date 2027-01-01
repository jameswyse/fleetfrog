import { Context, Effect, Equal, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupChanged, MachineGroupNameTaken } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { StorageError } from "../persistence/storageFailure.ts";

export function earlierGroup(group: MachineGroup) {
  return group.icon?.includes(":") ? { ...group, icon: null } : group;
}

export function keepHiddenIcon(group: MachineGroup, current: MachineGroup | undefined) {
  return group.icon === null && current?.icon?.includes(":")
    ? { ...group, icon: current.icon }
    : group;
}

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MachineGroup));

export class MachineGroupStore extends Context.Service<
  MachineGroupStore,
  {
    readonly all: Effect.Effect<ReadonlyArray<MachineGroup>, StorageError>;
    readonly save: (group: {
      readonly group: MachineGroup;
      readonly expected?: MachineGroup;
      readonly legacyIcons?: boolean;
      readonly membershipChanges?: ReadonlyArray<{
        readonly machineId: MachineId;
        readonly groupId: MachineGroupId | null;
      }>;
      readonly machines: ReadonlyArray<MachineId>;
    }) => Effect.Effect<void, StorageError | MachineGroupNameTaken | MachineGroupChanged>;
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
          function* ({ group, machines, expected, membershipChanges, legacyIcons }) {
            const { id, name } = group;

            let saved = group;

            if (expected || legacyIcons) {
              yield* sql`lock table machine_groups in row exclusive mode`;

              const [current] =
                yield* sql`select id, name, color, icon from machine_groups where id = ${id} for no key update`.pipe(
                  Effect.flatMap(decodeRows),
                );

              if (legacyIcons) {
                saved = keepHiddenIcon(group, current);
              }

              if (
                expected &&
                !Equal.equals(legacyIcons && current ? earlierGroup(current) : current, expected)
              ) {
                return yield* new MachineGroupChanged();
              }
            }

            const taken =
              yield* sql`select 1 from machine_groups where lower(name) = lower(${name}) and id <> ${id}`;

            if (taken.length > 0) {
              return yield* new MachineGroupNameTaken();
            }

            yield* sql`insert into machine_groups ${sql.insert(saved)} on conflict (id) do update
            set name = excluded.name, color = excluded.color, icon = excluded.icon`;

            if (membershipChanges === undefined) {
              yield* sql`update machines set group_id = null where group_id = ${id}`;
              yield* sql`update machines set group_id = ${id} where ${sql.in("id", machines)}`;
            } else if (membershipChanges.length > 0) {
              const moved = yield* sql`update machines m
                set group_id = case when m.group_id = ${id} then null else ${id} end
                from jsonb_to_recordset(${JSON.stringify(membershipChanges)}::jsonb)
                  as previous("machineId" text, "groupId" text)
                where m.id = previous."machineId"
                  and m.group_id is not distinct from previous."groupId"
                returning m.id`;

              if (moved.length !== membershipChanges.length) {
                return yield* new MachineGroupChanged();
              }
            }

            return undefined;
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
