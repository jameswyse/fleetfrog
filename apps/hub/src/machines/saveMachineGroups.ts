import { Array, Effect, Equal, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupChanged, MachineGroupNameTaken } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { SandboxesPlaceStore } from "../sandboxes/sandboxesPlaceStore.ts";
import { MachineGroupStore } from "./machineGroupStore.ts";

import type { MachineGroups } from "@fleetfrog/protocol/dashboard/rpcs";

const readMachines = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: MachineId, group_id: Schema.NullOr(MachineGroupId) })),
);

type Groups = typeof MachineGroups.Type;

export const saveMachineGroups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const groups = yield* MachineGroupStore;
  const { before } = yield* SandboxesPlaceStore;

  return ({ expected, next }: { expected: Groups; next: Groups }) =>
    SubscriptionRef.updateEffect(before, (position) =>
      Effect.gen(function* () {
        yield* sql`lock table machine_groups in share row exclusive mode`;
        const current = yield* groups.all;

        const machines = yield* sql`select id, group_id from machines for no key update`.pipe(
          Effect.flatMap(readMachines),
        );

        const members = Object.fromEntries(
          machines.flatMap(({ id, group_id }) => (group_id === null ? [] : [[id, group_id]])),
        );

        const ids = next.groups.map(({ id }) => id);
        const paired = new Set<string>(machines.map(({ id }) => id));

        if (
          !Equal.equals(current, expected.groups) ||
          !Equal.equals(members, expected.members) ||
          (expected.sandboxesBefore !== undefined && expected.sandboxesBefore !== position) ||
          (expected.sandboxesBefore === undefined) !== (next.sandboxesBefore === undefined) ||
          new Set(ids).size !== ids.length ||
          (next.sandboxesBefore !== undefined &&
            next.sandboxesBefore !== null &&
            !ids.includes(next.sandboxesBefore)) ||
          Object.entries(next.members).some(
            ([id, groupId]) => !paired.has(id) || !ids.includes(groupId),
          )
        ) {
          return yield* new MachineGroupChanged();
        }

        if (new Set(next.groups.map(({ name }) => name.toLowerCase())).size !== ids.length) {
          return yield* new MachineGroupNameTaken();
        }

        yield* sql`delete from machine_groups where not id=any(${ids}::text[])`;
        yield* sql`update machine_groups set name=' '||id`;

        if (Array.isReadonlyArrayNonEmpty(next.groups)) {
          yield* sql`insert into machine_groups ${sql.insert(next.groups)}
            on conflict (id) do update set name=excluded.name,color=excluded.color,
              icon=excluded.icon,position=excluded.position`;
        }

        const assigned = JSON.stringify(next.members);
        yield* sql`update machines set group_id=${assigned}::jsonb->>id
          where group_id is distinct from (${assigned}::jsonb->>id)`;

        if (next.sandboxesBefore === undefined) {
          return position !== null && ids.includes(position) ? position : null;
        }

        yield* sql`insert into settings (id,sandboxes_before) values (1,${next.sandboxesBefore})
          on conflict (id) do update set sandboxes_before=excluded.sandboxes_before`;

        return next.sandboxesBefore;
      }).pipe(sql.withTransaction),
    );
});
