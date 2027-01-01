import { Array, Effect, Equal, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupChanged, MachineGroupNameTaken } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { displayedGroup, restoreGroupIcon, type GroupIconMode } from "../icons/dashboardIcons.ts";
import { knownIcon } from "../icons/iconPictures.ts";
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
  const placement = yield* SandboxesPlaceStore;

  return (
    { expected, next }: { expected: Groups; next: Groups },
    iconMode: GroupIconMode = "open",
  ) =>
    Effect.gen(function* () {
      yield* sql`lock table settings in row exclusive mode`;
      yield* sql`lock table machine_groups in share row exclusive mode`;
      const position = yield* placement.readForUpdate;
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
        !Equal.equals(
          current.map((group) => displayedGroup(group, iconMode)),
          expected.groups,
        ) ||
        !Equal.equals(members, expected.members) ||
        (expected.sandboxesBefore !== undefined && expected.sandboxesBefore !== position) ||
        (expected.sandboxesBefore === undefined) !== (next.sandboxesBefore === undefined) ||
        new Set(ids).size !== ids.length ||
        next.groups.some(
          ({ id, icon }) =>
            !knownIcon(icon) && !current.some((group) => group.id === id && group.icon === icon),
        ) ||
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

      const byId = new Map(current.map((group) => [group.id, group]));

      const saved =
        iconMode !== "open"
          ? next.groups.map((group) => restoreGroupIcon(group, byId.get(group.id), iconMode))
          : next.groups;

      if (Array.isReadonlyArrayNonEmpty(saved)) {
        yield* sql`insert into machine_groups ${sql.insert(saved)}
            on conflict (id) do update set name=excluded.name,color=excluded.color,
              icon=excluded.icon,position=excluded.position`;
      }

      const assigned = JSON.stringify(next.members);
      yield* sql`update machines set group_id=${assigned}::jsonb->>id
          where group_id is distinct from (${assigned}::jsonb->>id)`;

      if (next.sandboxesBefore !== undefined) {
        return yield* placement.place(next.sandboxesBefore);
      }

      return yield* sql.afterCommit(placement.reload);
    }).pipe(sql.withTransaction, Effect.uninterruptible);
});
