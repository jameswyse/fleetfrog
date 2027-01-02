import { DateTime, Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";

import { MobileFleetV1 } from "@fleetfrog/protocol/dashboard/mobileV1";
import { agentUpdateAvailable } from "@fleetfrog/protocol/domain/agentUpdate";
import { problemOf, summariseCheckout } from "@fleetfrog/protocol/domain/checkoutSummary";
import { machineLabel, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { fleetStats } from "@fleetfrog/protocol/domain/fleetStats";
import { ApprovalAction } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";

import { Alerts } from "../alerts/alerts.ts";
import { canSeeApproval } from "../approvals/approvalRequests.ts";
import { shownClient, showUnseen } from "../approvals/untrustedText.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { withPicture } from "../icons/iconPictures.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { chosenIcon } from "./mobileMachineIcons.ts";

import type { MobileAccount } from "./mobileSessions.ts";

function picture({ customIcon, info: { platform, system } }: Machine) {
  if (customIcon?._tag === "Device") {
    return customIcon.name;
  }

  const model = system?.model?.name ?? "";

  if (model.startsWith("Raspberry Pi")) {
    return "sbc";
  }

  if (platform === "darwin") {
    if (model.startsWith("Mac Pro")) {
      return "mac-pro";
    }

    if (model.startsWith("MacBook") || system?.kind === "laptop") {
      return "macbook";
    }

    if (model.startsWith("iMac") || system?.kind === "desktop") {
      return "imac";
    }

    return system?.kind === "mac-studio" || model.startsWith("Mac Studio")
      ? "mac-studio"
      : "mac-mini";
  }

  if (
    system?.kind === "cloud" &&
    system.hypervisor &&
    !["Amazon EC2", "Google Compute Engine"].includes(system.hypervisor)
  ) {
    return "vm";
  }

  return system?.kind ?? "server";
}

const readingsPath = HttpRouter.schemaPathParams(
  Schema.Struct({ machineId: MachineId, range: ReadingRange }),
);

export const readings = Effect.gen(function* () {
  const input = yield* readingsPath.pipe(Effect.option);

  if (Option.isNone(input)) {
    return null;
  }

  const { network } = yield* HttpServerRequest.ParsedSearchParams;

  const { until, readings: samples } = yield* MachineStore.use((store) =>
    store.readings(input.value),
  );

  return {
    until: DateTime.formatIso(until),
    readings: samples.map(({ at, cpu, memory, gpu, cpuCelsius, network: speed }) => ({
      at: DateTime.formatIso(at),
      cpu,
      memory,
      gpu,
      temperature: cpuCelsius,
      ...(network === "1" && {
        receivedBytesPerSecond: speed?.receivedBytesPerSecond ?? null,
        sentBytesPerSecond: speed?.sentBytesPerSecond ?? null,
      }),
    })),
  };
});

const actions = {
  Discard: "Discard changes",
  DeleteLibraryComment: "Delete comment",
  DeleteLibraryItem: "Delete Library item",
  DeleteProject: "Delete project",
  DeleteRecord: "Delete problem",
  DeleteSession: "Delete session",
  DeleteLibraryVersion: "Delete Library version",
  DeleteArchive: "Delete saved copies",
  DeleteCopy: "Delete copy",
  Trash: "Move to Trash and delete caches",
  ClearRebuildable: "Clear build files",
  CleanPackageCache: "Clean up a package cache",
  CleanContainers: "Delete Docker resources",
  UpdateService: "Change service",
  RemoveWorktree: "Remove worktree",
  EmptyTrash: "Empty the Trash",
  EmptyTrashAutomatically: "Empty the Trash automatically",
  ChangeSettings: "Change settings",
  RemoveMachine: "Remove machine",
  SyncToT3Code: "Sync to T3 Code",
  PublishSkills: "Publish skills",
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

  const checkouts = Map.groupBy(
    fleet.repositories.flatMap(({ label, key, checkouts: copies }) =>
      copies.map((copy) => ({ ...copy, label, key })),
    ),
    (row) => row.machineId,
  );

  const active = yield* alerts.current({ role, signedIn: true });

  const waiting = yield* sql`select r.id, r.action, r.name, r.reason, r.machine,
      g.label as client, r.requested_at as "requestedAt"
    from approval_requests r
    join project_grants g on g.owner=r.owner and g.id=r.client
    where r.owner=${owner} and r.decision is null and r.expires_at>now()
    order by r.requested_at desc`.pipe(Effect.flatMap(decodeRequests));

  return {
    groups: fleet.groups.map(withPicture),
    stats: fleetStats(
      fleet.machines.map(({ info, usage, includeInFleetStats }) => ({
        system: info.system,
        usage,
        includeInFleetStats,
      })),
    ),
    machines: fleet.machines.map((machine) => {
      const { info, usage } = machine;

      const copies = checkouts.get(machine.id) ?? [];
      const listed = copies.filter(({ checkout }) => checkout.placement._tag === "Repositories");

      const problems = [...Map.groupBy(listed, (copy) => copy.key).values()].flatMap((rows) => {
        const problem = problemOf(rows.map(({ checkout }) => summariseCheckout(checkout)));

        if (!problem) {
          return [];
        }

        const words = {
          Unavailable: "Unavailable",
          Unreadable: "A checkout couldn't be read",
          Conflicts: "Merge conflicts",
          Operation: "A Git operation is in progress",
          UpstreamGone: "The upstream branch was deleted without a merge",
        };

        return rows.slice(0, 1).map(({ label }) => ({ label, reason: words[problem] }));
      });

      return {
        id: machine.id,
        name: machineLabel(machine),
        hostname: info.hostname,
        picture: picture(machine),
        ...chosenIcon(machine.customIcon),
        groupId: machine.groupId,
        runningAgents: null,
        repoProblems: copies.some(({ checkout }) => checkout.unavailable) ? null : problems.length,
        repositories: problems,
        online: machine.connection._tag === "Online",
        bootedAt: info.system ? DateTime.formatIso(info.system.bootedAt) : null,
        outdated: agentUpdateAvailable(machine, fleet.hubVersion),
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
    requests: waiting
      .filter((row) => canSeeApproval(role, row.action))
      .map(({ requestedAt, ...row }) => ({
        id: row.id,
        action: row.action === "ChangeSettings" ? showUnseen(row.name) : actions[row.action],
        name: showUnseen(row.name),
        client: shownClient(row.client),
        machine: row.machine && showUnseen(row.machine),
        reason: row.reason && showUnseen(row.reason),
        requestedAt: DateTime.formatIso(requestedAt),
      })),
  };
});
