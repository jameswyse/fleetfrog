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
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { clear, describeDay, easing, expiresSoon, holding, unknown } from "./alertAnswer.ts";

import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { AlertAnswer } from "./alertAnswer.ts";

const brieflyFull = Duration.minutes(5);
const brieflyOffline = Duration.minutes(5);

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

function diskAnswer(machine: Machine, disk: Disk): AlertAnswer {
  const asked = {
    condition: "disk-nearly-full",
    subject: `${machine.id}/${disk.name}`,
  } as const;

  if (machine.connection._tag === "Offline") {
    return unknown(asked);
  }

  if (!isDiskPast(nearlyFullDisk.ends, disk)) {
    return clear(asked);
  }

  const percent = Math.round(100 * (diskShare(disk) ?? 0));
  const available = describeSize(disk.totalBytes - diskUsedBytes(disk));

  const wording = {
    title: `Disk nearly full on ${machineLabel(machine)}`,
    detail: `${diskLabel(disk)} is ${percent}% full, ${available} free`,
    fixPath: disk.holdsHome ? homeDiskPath(machine) : machinePath(machine),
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
  },
): ReadonlyArray<AlertAnswer> {
  return fleet.machines.flatMap((machine) => [
    ...(machine.usage?.disks ?? []).map((disk) => diskAnswer(machine, disk)),
    offlineAnswer(machine, reading.hubStartedAt),
    ...keyAnswers(machine, reading),
    updateAnswer(machine, fleet),
  ]);
}
