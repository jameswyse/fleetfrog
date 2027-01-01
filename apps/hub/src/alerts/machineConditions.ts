import { DateTime, Duration } from "effect";

import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import {
  agentBehindHub,
  updateRefusal,
  willRetryUpdate,
} from "@fleetfrog/protocol/domain/agentUpdate";
import {
  diskLabel,
  diskShare,
  diskUsedBytes,
  isDiskPast,
  nearlyFullDisk,
} from "@fleetfrog/protocol/domain/disk";
import { diskUseLabels } from "@fleetfrog/protocol/domain/diskUseSummary";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { clear, describeDay, easing, expiresSoon, holding, unknown } from "./alertAnswer.ts";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";
import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { DiskUseKind } from "@fleetfrog/protocol/domain/diskUse";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { DiskGrowth } from "../machines/diskGrowth.ts";
import type { AlertAnswer } from "./alertAnswer.ts";

const brieflyFull = Duration.minutes(5);
const brieflyOffline = Duration.minutes(5);
const longestPath = 60;

export const machinePath = ({ id }: Machine, tab?: "disk" | "settings") =>
  `/fleet/${id}${tab === undefined ? "" : `?tab=${tab}`}`;

function describeSize(bytes: number) {
  const gigabytes = Math.round(bytes / 1e9);

  return gigabytes < 1000 ? `${gigabytes} GB` : `${(bytes / 1e12).toFixed(1)} TB`;
}

function homeDiskPath(machine: Machine) {
  return machine.features.repositories
    ? `/repos/clean-up?machine=${machine.id}`
    : machinePath(machine, supports(machine, "disk-use") ? "disk" : undefined);
}

function describePath(path: string, home: string) {
  const shown = path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

  return shown.length > longestPath ? `…/${shown.split("/").slice(-2).join("/")}` : shown;
}

function describeGrowth({ grew, bytes, atLeast, since }: DiskGrowth, { info }: Machine) {
  const name =
    grew._tag === "Group" ? diskUseLabels[grew.kind] : describePath(grew.path, info.homeDirectory);

  return `${name} grew ${atLeast ? "over " : ""}${describeSize(bytes)} since ${describeDay(since)}`;
}

const cleanUpShows: ReadonlyArray<DiskUseKind> = ["repositories", "rebuildable", "package-caches"];

function growthPath({ grew }: DiskGrowth, machine: Machine) {
  return grew._tag === "Group" && cleanUpShows.includes(grew.kind)
    ? homeDiskPath(machine)
    : machinePath(machine, "disk");
}

const diskSubject = (machine: Pick<Machine, "id">, disk: Disk) => `${machine.id}/${disk.name}`;

export function homeDiskLowSince(
  open: ReadonlyArray<ActiveAlert>,
  { machines }: Pick<Fleet, "machines">,
): ReadonlyMap<MachineId, DateTime.Utc> {
  const startedAt = new Map(
    open.flatMap(({ condition, subject, startedAt: since }) =>
      condition === "disk-nearly-full" ? [[subject, since] as const] : [],
    ),
  );

  return new Map(
    machines.flatMap((machine) => {
      const homeDisk = machine.usage?.disks.find(({ holdsHome }) => holdsHome);
      const since = homeDisk && startedAt.get(diskSubject(machine, homeDisk));

      return since ? [[machine.id, since] as const] : [];
    }),
  );
}

function diskAnswer(machine: Machine, disk: Disk, measured: DiskGrowth | undefined): AlertAnswer {
  const asked = {
    condition: "disk-nearly-full",
    subject: diskSubject(machine, disk),
  } as const;

  if (machine.connection._tag === "Offline") {
    return unknown(asked);
  }

  if (!isDiskPast(nearlyFullDisk.ends, disk)) {
    return clear(asked);
  }

  const percent = Math.round(100 * (diskShare(disk) ?? 0));
  const available = describeSize(disk.totalBytes - diskUsedBytes(disk));

  const growth = disk.holdsHome ? measured : undefined;
  const space = `${diskLabel(disk)} is ${percent}% full, ${available} free`;
  const homePath = growth ? growthPath(growth, machine) : homeDiskPath(machine);

  const wording = {
    title: `Disk nearly full on ${machineLabel(machine)}`,
    detail: growth ? `${space}. ${describeGrowth(growth, machine)}` : space,
    fixPath: disk.holdsHome ? homePath : machinePath(machine),
    machineId: machine.id,
  };

  return isDiskPast(nearlyFullDisk.starts, disk)
    ? holding(asked, { ...wording, after: brieflyFull })
    : easing(asked, wording);
}

function offlineAnswer(machine: Machine, hubStartedAt: DateTime.Utc): AlertAnswer {
  const asked = { condition: "server-offline", subject: machine.id } as const;
  const { connection, purpose, update } = machine;

  if (
    connection._tag === "Online" ||
    connection.lastSeenAt === null ||
    purpose === null ||
    purpose === "development" ||
    update?._tag === "Missing"
  ) {
    return clear(asked);
  }

  return update?._tag === "Updating"
    ? unknown(asked)
    : holding(asked, {
        after: brieflyOffline,
        since: DateTime.max(connection.lastSeenAt, hubStartedAt),
        title: `${machineLabel(machine)} is offline`,
        detail: "No contact with its agent",
        fixPath: machinePath(machine),
        machineId: machine.id,
      });
}

function keyAnswers(
  machine: Machine,
  { now, tailscaleCurrent }: { readonly now: DateTime.Utc; readonly tailscaleCurrent: boolean },
): ReadonlyArray<AlertAnswer> {
  const expired = { condition: "tailscale-key-expired", subject: machine.id } as const;
  const expiring = { condition: "tailscale-key-expires-soon", subject: machine.id } as const;

  if (!tailscaleCurrent) {
    return [unknown(expired), unknown(expiring)];
  }

  const expiresAt = machine.tailscale?.keyExpiresAt ?? null;

  if (expiresAt === null || !expiresSoon(expiresAt, now)) {
    return [clear(expired), clear(expiring)];
  }

  const shown = { fixPath: machinePath(machine), machineId: machine.id };
  const name = machineLabel(machine);

  return DateTime.isLessThanOrEqualTo(expiresAt, now)
    ? [
        holding(expired, {
          ...shown,
          since: expiresAt,
          title: `Tailscale key expired on ${name}`,
          detail: `Expired ${describeDay(expiresAt)}`,
        }),
        clear(expiring),
      ]
    : [
        clear(expired),
        holding(expiring, {
          ...shown,
          title: `Tailscale key expires soon on ${name}`,
          detail: `Expires ${describeDay(expiresAt)}`,
        }),
      ];
}

function updateAnswer(
  machine: Machine,
  { hubVersion, automation }: Pick<Fleet, "hubVersion" | "automation">,
): AlertAnswer {
  const asked = { condition: "agent-update-failed", subject: machine.id } as const;
  const { update } = machine;
  const shown = { fixPath: machinePath(machine, "settings"), machineId: machine.id };
  const name = machineLabel(machine);

  if (update?._tag === "Missing") {
    return holding(asked, {
      ...shown,
      title: `Agent hasn't come back on ${name}`,
      detail: `It was updating to ${update.version}`,
    });
  }

  if (update === null || !agentBehindHub(machine, hubVersion) || updateRefusal(machine) !== null) {
    return clear(asked);
  }

  return machine.waitingForRelease ||
    update._tag === "Updating" ||
    (update.failures === 0 && !update.rolledBack) ||
    machine.connection._tag === "Offline" ||
    willRetryUpdate(update, automation)
    ? unknown(asked)
    : holding(asked, {
        ...shown,
        title: `Agent update failed on ${name}`,
        detail: `It couldn't update to ${update.version}`,
      });
}

export function machineAnswers(
  fleet: Pick<Fleet, "machines" | "hubVersion" | "automation">,
  reading: {
    readonly now: DateTime.Utc;
    readonly hubStartedAt: DateTime.Utc;
    readonly tailscaleCurrent: boolean;
    readonly diskGrowth: ReadonlyMap<MachineId, DiskGrowth>;
  },
): ReadonlyArray<AlertAnswer> {
  return fleet.machines.flatMap((machine) => [
    ...(machine.usage?.disks ?? []).map((disk) =>
      diskAnswer(machine, disk, reading.diskGrowth.get(machine.id)),
    ),
    offlineAnswer(machine, reading.hubStartedAt),
    ...keyAnswers(machine, reading),
    updateAnswer(machine, fleet),
  ]);
}
