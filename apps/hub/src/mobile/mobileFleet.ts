import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MobileFleetV1 } from "@fleetfrog/protocol/dashboard/mobileV1";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { ApprovalAction } from "@fleetfrog/protocol/domain/hubEvent";

import { Alerts } from "../alerts/alerts.ts";
import { shownClient, showUnseen } from "../approvals/untrustedText.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";

import type { MobileAccount } from "./mobileSessions.ts";

const actions = {
  Discard: "Discard changes",
  DeleteLibraryItem: "Delete Library item",
  DeleteProject: "Delete project",
  DeleteRecord: "Delete record",
  DeleteSession: "Delete session",
  DeleteLibraryVersion: "Delete Library version",
  DeleteCopy: "Delete copy",
  ClearRebuildable: "Clear build files",
  RemoveWorktree: "Remove worktree",
  EmptyTrash: "Empty the Trash",
  EmptyTrashAutomatically: "Empty the Trash automatically",
  ChangeSettings: "Change settings",
  RemoveMachine: "Remove machine",
} satisfies Record<ApprovalAction, string>;

const decodeRequests = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...MobileFleetV1.fields.requests.value.fields,
      action: ApprovalAction,
      requestedAt: Schema.DateTimeUtcFromDate,
    }),
  ),
);

export const mobileFleet = Effect.fn("Mobile.fleet")(function* ({ owner, role }: MobileAccount) {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const alerts = yield* Alerts;
  const fleet = yield* feed.current(role);
  const active = yield* alerts.current({ role, signedIn: true });

  const waiting = yield* sql`select r.id, r.action, r.name, p.title, r.reason, r.machine,
      g.label as client, r.requested_at as "requestedAt"
    from approval_requests r
    join project_grants g on g.owner=r.owner and g.id=r.client
    left join project_records p on p.owner=r.owner and 'ConfirmResult/' || p.record_id::text = r.target
      and r.action='ChangeSettings' and r.input_json::json->'change'->>'_tag'='ConfirmResult'
    where r.owner=${owner} and r.decision is null and r.expires_at>now()
    order by r.requested_at desc`.pipe(Effect.flatMap(decodeRequests));

  return {
    machines: fleet.machines.map((machine) => {
      const { info, usage } = machine;

      return {
        id: machine.id,
        name: machineLabel(machine),
        hostname: info.hostname,
        online: machine.connection._tag === "Online",
        outdated: agentBehindHub(machine, fleet.hubVersion),
        os: info.system?.os ?? info.platform,
        processor: info.system?.cpu.model ?? null,
        agent: info.agentVersion,
        memory: info.system?.memoryBytes ?? null,
        usedMemory: usage?.memoryUsedBytes ?? null,
        cpu: usage?.cpuUsedShare ?? null,
        gpu: usage?.gpuUsedShare ?? null,
        temperature: usage?.cpuCelsius ?? null,
        sampledAt: usage ? DateTime.formatIso(usage.sampledAt) : null,
        disks: (usage?.disks ?? [])
          .map(({ name, totalBytes, freeBytes }) => ({ name, totalBytes, freeBytes }))
          .toSorted(
            (a, b) =>
              a.freeBytes / Math.max(1, a.totalBytes) - b.freeBytes / Math.max(1, b.totalBytes),
          ),
      };
    }),
    alerts: active
      .filter((a) => !a.dismissed)
      .map(({ id, title, detail, machineId }) => ({ id, title, detail, machineId })),
    requests: waiting.map(({ requestedAt, ...row }) => ({
      id: row.id,
      action: row.action === "ChangeSettings" ? showUnseen(row.name) : actions[row.action],
      name: showUnseen(row.name),
      title: row.title && showUnseen(row.title),
      client: shownClient(row.client),
      machine: row.machine && showUnseen(row.machine),
      reason: row.reason && showUnseen(row.reason),
      requestedAt: DateTime.formatIso(requestedAt),
    })),
  };
});
