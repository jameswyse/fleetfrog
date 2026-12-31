import { Effect, Option, Schema, Stream } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import {
  ContainerSnapshot,
  Inventory,
  type ContainerReading,
} from "@fleetfrog/protocol/domain/containers";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { JsonColumn } from "../persistence/database.ts";

import type { SqlClient } from "effect/sql";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";

import type { AgentSessions } from "../agents/agentSessions.ts";

export const reportsContainers = (capabilities: AgentCapabilities) =>
  capabilities.reportsContainers === true &&
  capabilities.policyReadable &&
  capabilities.allowedTiers.includes("containers");

export const checkContainerUpdates = Effect.fn("Containers.checkUpdates")(function* (
  sessions: AgentSessions["Service"],
  machine: MachineId,
) {
  const session = (yield* sessions.online).get(machine);

  if (!session) {
    return "The machine is offline.";
  }

  const { capabilities } = session;

  if (!capabilities.checksContainerUpdates) {
    return "Update the agent to check for image updates.";
  }

  if (
    !reportsContainers(capabilities) ||
    !capabilities.allowedTiers.includes("container-control")
  ) {
    return `Turn on ${quotedPermission("containers")} and ${quotedPermission("container-control")} on the machine first.`;
  }

  const sent = yield* sessions.send(
    machine,
    HubCommand.cases.CheckContainerUpdates.make({}),
    session.since,
  );

  return sent ? null : "The machine disconnected. Try again.";
});

export const clearDisabledInventory = (
  sql: SqlClient.SqlClient,
  machine: MachineId,
  capabilities: AgentCapabilities,
) =>
  reportsContainers(capabilities)
    ? Effect.void
    : sql.withTransaction(
        sql`select id from machines where id=${machine} for update`.pipe(
          Effect.andThen(sql`update container_snapshots set inventory_json=null, sampled_at=null,
    status='Disabled', revision=revision+1 where machine_id=${machine} and status <> 'Disabled'`),
          Effect.asVoid,
        ),
      );

export const recordContainers = Effect.fn("Containers.record")(function* (
  sql: SqlClient.SqlClient,
  sessions: AgentSessions["Service"],
  machine: MachineId,
  reading: ContainerReading,
) {
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [paired] = yield* sql`select id from machines where id=${machine} for update`;
      const session = (yield* sessions.online).get(machine);

      if (!paired || !session || !reportsContainers(session.capabilities)) {
        return;
      }

      const ready = reading._tag === "Ready";
      const inventory = ready ? JSON.stringify(reading.inventory) : null;
      yield* sql`insert into container_snapshots (machine_id,status,sampled_at,inventory_json)
      values (${machine},${reading._tag},case when ${ready} then now() end,${inventory})
      on conflict(machine_id) do update set status=excluded.status,
      sampled_at=coalesce(excluded.sampled_at,container_snapshots.sampled_at),
      inventory_json=coalesce(excluded.inventory_json,container_snapshots.inventory_json),
      revision=container_snapshots.revision+1`;
    }),
  );
});

const decodeSnapshot = Schema.decodeUnknownOption(
  Schema.Struct({
    machineId: MachineId,
    status: ContainerSnapshot.fields.status,
    sampledAt: Schema.NullOr(Schema.DateTimeUtcFromDate),
    inventory: Schema.NullOr(JsonColumn(Inventory)),
  }),
);

export const readContainers = Effect.fn("Containers.read")(function* (
  sql: SqlClient.SqlClient,
  machines?: readonly MachineId[],
) {
  if (machines?.length === 0) {
    return [];
  }

  const rows =
    yield* sql`select machine_id as "machineId",status,sampled_at as "sampledAt",inventory_json as inventory
      from container_snapshots ${machines ? sql`where ${sql.in("machine_id", machines)}` : sql``} order by machine_id`;

  const snapshots = rows.flatMap((row) => Option.toArray(decodeSnapshot(row)));

  const pending = yield* sql`select input_json::json->>'machine' as machine,
      input_json::json->'request'->'review'->>'target' as image
    from approval_requests where action='UpdateService' and decision is null and expires_at>now()`;

  if (!pending.length) {
    return snapshots;
  }

  return snapshots.map((snapshot) => {
    const { inventory } = snapshot;

    const targets = new Set(
      pending.filter((row) => row.machine === snapshot.machineId).map((row) => row.image),
    );

    if (!inventory || !targets.size) {
      return snapshot;
    }

    const images = inventory.images.map((item) =>
      targets.has(item.id) ? { ...item, held: true } : item,
    );

    return { ...snapshot, inventory: { ...inventory, images } };
  });
});

export function watchContainers(sql: SqlClient.SqlClient, beats: Stream.Stream<void>) {
  let versions = new Map<MachineId, string>();

  return beats.pipe(
    Stream.mapEffect(
      Effect.fnUntraced(function* () {
        const rows =
          yield* sql`select machine_id as id, revision::text as revision from container_snapshots`.pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(
                Schema.Array(Schema.Struct({ id: MachineId, revision: Schema.String })),
              ),
            ),
          );

        const changed = rows.filter((row) => versions.get(row.id) !== row.revision);
        versions = new Map(rows.map((row) => [row.id, row.revision]));

        return yield* readContainers(
          sql,
          changed.map((row) => row.id),
        );
      }),
    ),
  );
}
