import { Context, Effect, Equal, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineGroupChanged, MachineGroupNameTaken } from "@fleetfrog/protocol/dashboard/rpcs";
import { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";
import { iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import { knownIcon } from "../icons/iconPictures.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import type { StorageError } from "../persistence/storageFailure.ts";

const fixedNames = new Set([
  "logo:arch-linux",
  "logo:boat",
  "logo:debian-linux",
  "logo:docker",
  "logo:fedora",
  "logo:git",
  "logo:grafana",
  "logo:hetzner",
  "logo:home-assistant",
  "logo:immich",
  "logo:jellyfin",
  "logo:kubernetes",
  "logo:linux",
  "logo:microsoft-windows",
  "logo:nixos",
  "logo:nvidia",
  "logo:opnsense",
  "logo:pi-hole",
  "logo:plex",
  "logo:postgresql",
  "logo:proxmox",
  "logo:qnap",
  "logo:raspberry-pi",
  "logo:synology",
  "logo:tailscale",
  "logo:truenas",
  "logo:ubiquiti-unifi",
  "logo:ubuntu-linux",
  "logo:unraid",
  "device:macbook",
  "device:laptop",
  "device:mac-mini",
  "device:mac-studio",
  "device:mac-pro",
  "device:imac",
  "device:desktop",
  "device:gaming",
  "device:mini-pc",
  "device:sbc",
  "device:nas-2",
  "device:nas-4",
  "device:server",
  "device:shelf",
  "device:cabinet",
  "device:gpu",
  "device:router",
  "device:switch",
  "device:vm",
  "device:container",
  "device:cloud",
  "device:sandbox",
  "device:handheld",
  "device:tv-box",
  "device:phone",
  "device:tablet",
  "device:printer",
]);

export function groupIconMode(version: string | undefined) {
  return version === iconVersion ? "open" : version === "1" ? "fixed" : "symbols";
}

export type GroupIconMode = ReturnType<typeof groupIconMode>;

export function displayedGroup(group: MachineGroup, mode: GroupIconMode) {
  const { icon } = group;

  if (
    !icon?.includes(":") ||
    mode === "open" ||
    (mode === "fixed" && (icon.startsWith("data:") || fixedNames.has(icon)))
  ) {
    return group;
  }

  return { ...group, icon: null };
}

export function keepHiddenIcon(
  group: MachineGroup,
  current: MachineGroup | undefined,
  mode: GroupIconMode,
) {
  return group.icon === null && current?.icon && displayedGroup(current, mode).icon === null
    ? { ...group, icon: current.icon }
    : group;
}

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MachineGroup));

type SaveGroup = {
  readonly group: MachineGroup;
  readonly expected?: MachineGroup;
  readonly iconMode?: GroupIconMode;
  readonly membershipChanges?: ReadonlyArray<{
    readonly machineId: MachineId;
    readonly groupId: MachineGroupId | null;
  }>;
  readonly machines: ReadonlyArray<MachineId>;
};

export class MachineGroupStore extends Context.Service<
  MachineGroupStore,
  {
    readonly all: Effect.Effect<ReadonlyArray<MachineGroup>, StorageError>;
    readonly save: (
      group: SaveGroup,
    ) => Effect.Effect<void, StorageError | MachineGroupNameTaken | MachineGroupChanged>;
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
          function* ({
            group,
            machines,
            expected,
            membershipChanges,
            iconMode = "open",
          }: SaveGroup) {
            const { id, name } = group;

            let saved = group;

            if (expected || iconMode !== "open" || !knownIcon(group.icon)) {
              yield* sql`lock table machine_groups in row exclusive mode`;

              const [current] =
                yield* sql`select id, name, color, icon from machine_groups where id = ${id} for no key update`.pipe(
                  Effect.flatMap(decodeRows),
                );

              if (!knownIcon(group.icon) && group.icon !== current?.icon) {
                return yield* new MachineGroupChanged();
              }

              if (iconMode !== "open") {
                saved = keepHiddenIcon(group, current, iconMode);
              }

              if (
                expected &&
                !Equal.equals(current ? displayedGroup(current, iconMode) : current, expected)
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
