import { DateTime, Duration } from "effect";
import { CloudOff, DatabaseBackup, Download, RefreshCw, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { plural } from "#/ui/plural.ts";
import { agentsToUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
import { machineLabel, type Fleet, type Machine } from "@fleetfrog/protocol/domain/fleet";

import { describeAgentUpdate, type AgentUpdateNote } from "./AgentUpdate.ts";
import { expiresSoon } from "./expiresSoon.ts";
import { currentReadings, type MachineFilter } from "./fleetView.ts";
import { describeNearlyFullDisk, homeDiskHref } from "./nearlyFullDisk.ts";
import { endingKey } from "./tailscaleKey.ts";

import type { IconNode } from "lucide";

interface Notice {
  readonly kind: string;
  readonly tone: "danger" | "changes" | "sync";
  readonly icon: IconNode;
  readonly label: string;
  readonly title: string;
  readonly detail: string;
}

export interface MachinesNotice extends Notice {
  readonly kind:
    | "unavailable"
    | "disks"
    | "expiredKeys"
    | "expiringKeys"
    | "missingAgents"
    | "failedUpdates"
    | "offline"
    | "updating";
  readonly href: string;
}

export interface AgentUpdatesNotice extends Notice {
  readonly kind: "agentUpdates";
  readonly href: string;
  readonly version: string;
}

export interface ReleaseNotice extends Notice {
  readonly kind: "release";
  readonly version: string;
}

export interface BackupNotice extends Notice {
  readonly kind: "backup";
  readonly href: string;
}

export interface GithubNotice extends Notice {
  readonly kind: "github" | "expiringGithubTokens";
  readonly href: string;
}

export interface TailscaleNotice extends Notice {
  readonly kind: "tailscale";
  readonly href: string;
}

export type FleetNotice =
  | MachinesNotice
  | AgentUpdatesNotice
  | BackupNotice
  | GithubNotice
  | TailscaleNotice
  | ReleaseNotice;

const ownerList = new Intl.ListFormat("en-AU", { type: "conjunction" });

const offlineGrace = Duration.toMillis("5 minutes");

const alwaysOn = ({ purpose }: Machine) => purpose !== null && purpose !== "development";

const lastSeen = ({ connection }: Machine) =>
  connection._tag === "Offline" ? connection.lastSeenAt : null;

function offlineForAWhile(machine: Machine, now: number) {
  const seen = lastSeen(machine);

  return seen !== null && now - DateTime.toEpochMillis(seen) >= offlineGrace;
}

export function fleetNotices(fleet: Fleet, now: number): ReadonlyArray<FleetNotice> {
  const {
    hubVersion,
    hubCommit,
    newerVersion,
    failedBackup,
    rejectedGithubOwners,
    githubTokenExpiries,
    tailscaleFailure,
    machines,
    automation,
  } = fleet;

  const about = <Kind extends string>(
    concerned: ReadonlyArray<Machine>,
    notice: Pick<Notice, "tone" | "icon" | "label"> & {
      readonly kind: Kind;
      readonly one: (machine: Machine) => string;
      readonly several: string;
      readonly tab?: "settings";
      readonly filter?: MachineFilter;
    },
  ) => {
    const { one, several, tab, filter, ...shown } = notice;
    const [machine, ...others] = concerned;

    if (machine === undefined) {
      return [];
    }

    const machinePage = AppRoute.Machine.href({
      params: { machineId: machine.id },
      search: tab === undefined ? {} : { tab },
    });

    return others.length === 0
      ? [
          {
            ...shown,
            title: machineLabel(machine),
            detail: one(machine),
            href:
              notice.kind === "disks" &&
              currentReadings(machine).nearlyFullDisks.some((disk) => disk.holdsHome)
                ? homeDiskHref(machine)
                : machinePage,
          },
        ]
      : [
          {
            ...shown,
            title: several,
            detail: new Intl.ListFormat("en-AU").format(concerned.map(machineLabel)),
            href: AppRoute.Fleet.href({
              search: filter === undefined ? {} : { filters: [filter] },
            }),
          },
        ];
  };

  const unavailable = new Set(
    [...fleet.repositories, ...fleet.archive].flatMap(({ checkouts }) =>
      checkouts.filter(({ checkout }) => checkout.unavailable).map(({ machineId }) => machineId),
    ),
  );

  const affected = machines.filter(
    ({ id, repositoryTotals }) => repositoryTotals?.unavailable || unavailable.has(id),
  );

  const disks = machines.filter((machine) => currentReadings(machine).nearlyFullDisks.length > 0);

  const withAgentUpdate = (state: AgentUpdateNote["state"]) =>
    machines.filter((machine) => describeAgentUpdate(machine, fleet)?.state === state);

  const missing = withAgentUpdate("missing");
  const failed = withAgentUpdate("failed");
  const waiting = withAgentUpdate("waiting");
  const updating = automation.updateAgents ? [] : withAgentUpdate("updating");

  const updatable = automation.updateAgents ? [] : agentsToUpdate(fleet);

  const offline = machines.filter(
    (machine) =>
      alwaysOn(machine) &&
      offlineForAWhile(machine, now) &&
      machine.update?._tag !== "Updating" &&
      !missing.includes(machine),
  );

  const keys = machines.flatMap((machine) => {
    const key = endingKey(machine, DateTime.makeUnsafe(now));

    return key === null ? [] : [{ machine, ...key }];
  });

  const withKey = (state: "expired" | "expiring") =>
    keys.filter(({ expired }) => expired === (state === "expired")).map(({ machine }) => machine);

  const expiredKeys = withKey("expired");
  const expiringKeys = withKey("expiring");

  const keyExpiry = ({ tailscale }: Machine) =>
    tailscale?.keyExpiresAt ? formatRelative(tailscale.keyExpiresAt, now) : "soon";

  const expiringTokens = githubTokenExpiries.filter(
    ({ owner, expiresAt }) =>
      !rejectedGithubOwners.includes(owner) &&
      DateTime.toEpochMillis(expiresAt) > now &&
      expiresSoon(expiresAt, DateTime.makeUnsafe(now)),
  );

  const [expiringToken] = expiringTokens;

  return [
    ...about(affected, {
      kind: "unavailable",
      tone: "changes",
      icon: CloudOff,
      label: "Checkouts unavailable",
      one: () => "Reconnect the drive or check that the agent can still read the folder.",
      several: `${plural(affected.length, "machine")} have unavailable checkouts`,
    }),
    ...about(disks, {
      kind: "disks",
      tone: "danger",
      icon: TriangleAlert,
      label: "Disk nearly full",
      one: (machine) => {
        const full = currentReadings(machine).nearlyFullDisks;
        const [disk] = full;

        return full.length === 1 && disk !== undefined
          ? describeNearlyFullDisk(disk, machine.usage?.disks.length ?? 1)
          : `${plural(full.length, "disk")} are nearly full.`;
      },
      several: `${plural(disks.length, "machine")} have a nearly full disk`,
      filter: "attention",
    }),
    ...about(expiredKeys, {
      kind: "expiredKeys",
      tone: "danger",
      icon: TriangleAlert,
      label: "Tailscale key expired",
      one: (machine) => `Its Tailscale key expired ${keyExpiry(machine)}.`,
      several: `${plural(expiredKeys.length, "machine")} have an expired Tailscale key`,
      filter: "attention",
    }),
    ...(failedBackup === null
      ? []
      : [
          {
            kind: "backup" as const,
            tone: "danger" as const,
            icon: DatabaseBackup,
            label: "Backup failed",
            title: "The last backup failed",
            detail: failedBackup.reason,
            href: AppRoute.BackupSettings.href(),
          },
        ]),
    ...about(missing, {
      kind: "missingAgents",
      tone: "danger",
      icon: TriangleAlert,
      label: "Agent hasn't come back",
      one: ({ update }) =>
        "The agent hasn't come back from its update." +
        (waiting.length > 0 && update?.version === hubVersion ? " The others wait for it." : ""),
      several: `${plural(missing.length, "agent")} haven't come back from an update`,
      tab: "settings",
      filter: "attention",
    }),
    ...about(failed, {
      kind: "failedUpdates",
      tone: "danger",
      icon: TriangleAlert,
      label: "Agent update failed",
      one: () => "The agent couldn't update.",
      several: `${plural(failed.length, "agent")} couldn't update`,
      tab: "settings",
      filter: "attention",
    }),
    ...(rejectedGithubOwners.length > 0
      ? [
          {
            kind: "github" as const,
            tone: "danger" as const,
            icon: TriangleAlert,
            label: "GitHub token not accepted",
            title:
              rejectedGithubOwners.length === 1
                ? `GitHub doesn't accept the token for ${rejectedGithubOwners[0]}`
                : `GitHub doesn't accept ${rejectedGithubOwners.length} tokens`,
            detail:
              rejectedGithubOwners.length === 1
                ? "Pull requests may be out of date until you replace it."
                : `Pull requests may be out of date until you replace the tokens for ${ownerList.format(rejectedGithubOwners)}.`,
            href: AppRoute.GithubSettings.href(),
          },
        ]
      : []),
    ...(tailscaleFailure === null
      ? []
      : [
          {
            kind: "tailscale" as const,
            tone: "danger" as const,
            icon: TriangleAlert,
            label: "Can't read Tailscale",
            title: "The hub can't read your Tailscale devices",
            detail: tailscaleFailure,
            href: AppRoute.TailscaleSettings.href(),
          },
        ]),
    ...about(expiringKeys, {
      kind: "expiringKeys",
      tone: "changes",
      icon: TriangleAlert,
      label: "Tailscale key expires soon",
      one: (machine) =>
        `Its Tailscale key expires ${keyExpiry(machine)}, and it then drops off your network.`,
      several: `${plural(expiringKeys.length, "machine")} have a Tailscale key that expires soon`,
      filter: "attention",
    }),
    ...(expiringToken === undefined
      ? []
      : [
          {
            kind: "expiringGithubTokens" as const,
            tone: "changes" as const,
            icon: TriangleAlert,
            label: "GitHub token expires soon",
            title:
              expiringTokens.length === 1
                ? `The GitHub token for ${expiringToken.owner} expires ${formatRelative(expiringToken.expiresAt, now)}`
                : `${expiringTokens.length} GitHub tokens expire soon`,
            detail:
              expiringTokens.length === 1
                ? "Replace it to keep pull requests up to date."
                : `Replace the tokens for ${ownerList.format(expiringTokens.map(({ owner }) => owner))} to keep pull requests up to date.`,
            href: AppRoute.GithubSettings.href(),
          },
        ]),
    ...about(offline, {
      kind: "offline",
      tone: "changes",
      icon: CloudOff,
      label: "Server offline",
      one: (machine) => {
        const seen = lastSeen(machine);

        return seen === null ? "Offline." : `Offline. Last seen ${formatRelative(seen, now)}.`;
      },
      several: `${plural(offline.length, "server")} are offline`,
      filter: "offline",
    }),
    ...about(updating, {
      kind: "updating",
      tone: "sync",
      icon: RefreshCw,
      label: "Updating agents",
      one: () => `Updating the agent to ${hubVersion}.`,
      several: `Updating ${plural(updating.length, "agent")}`,
      tab: "settings",
    }),
    ...(newerVersion === null
      ? []
      : [
          {
            kind: "release" as const,
            tone: "changes" as const,
            icon: Download,
            label: "Update available",
            title: `FleetFrog ${newerVersion} is available`,
            detail: `This hub runs ${buildName(hubVersion, hubCommit)}.`,
            version: newerVersion,
          },
        ]),
    ...about(updatable, {
      kind: "agentUpdates",
      tone: "changes",
      icon: Download,
      label: "Agent out of date",
      one: () => "The agent is out of date.",
      several: `${plural(updatable.length, "agent")} are out of date`,
      tab: "settings",
    }).map((notice) => ({ ...notice, version: hubVersion })),
  ];
}
