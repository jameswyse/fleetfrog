import { Connection } from "@fleetfrog/protocol/domain/fleet";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { AgentUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import type { CleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import type { Fleet, MachineCheckout, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { PollingSettings } from "@fleetfrog/protocol/domain/polling";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { IntegrationSettings } from "@fleetfrog/protocol/domain/t3Code";
import type { T3CodeReleases, T3CodeUpdate } from "@fleetfrog/protocol/domain/t3CodeUpdate";

import type { OnlineAgent } from "../agents/agentSessions.ts";
import type { MachineRecord } from "../machines/machineStore.ts";

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

type CheckoutGroup = [MachineCheckout, ...Array<MachineCheckout>];

function repositoryName(checkouts: CheckoutGroup) {
  const { identity } = checkouts[0].checkout;

  if (identity._tag === "Remote") {
    return identity.path.split("/").at(-1) ?? identity.path;
  }

  const counts = new Map<string, number>();

  for (const { checkout } of checkouts) {
    counts.set(checkout.directoryName, (counts.get(checkout.directoryName) ?? 0) + 1);
  }

  return (
    [...counts].toSorted(([, left], [, right]) => right - left)[0]?.[0] ??
    checkouts[0].checkout.directoryName
  );
}

function qualifiedName({ name, identity }: Pick<Repository, "name" | "identity">) {
  if (identity._tag === "RootCommit") {
    return `${name} (${identity.sha.slice(0, 7)})`;
  }

  const owner = identity.path.split("/").slice(0, -1);

  if (owner.at(-1) === "_git") {
    owner.pop();
  }

  return [...owner, name].join("/");
}

function labelsFor(repositories: ReadonlyArray<Omit<Repository, "label">>) {
  const byName = Map.groupBy(repositories, ({ name }) => name.toLowerCase());

  const byLabel = Map.groupBy(repositories, (repository) =>
    byName.get(repository.name.toLowerCase())?.length === 1
      ? repository.name
      : qualifiedName(repository),
  );

  const labels = new Map<RepositoryKey, string>();

  for (const [label, matches] of byLabel) {
    for (const { key, identity } of matches) {
      labels.set(
        key,
        matches.length > 1 && identity._tag === "Remote"
          ? `${identity.host}/${identity.path}`
          : label,
      );
    }
  }

  return labels;
}

function groupRepositories(
  checkouts: ReadonlyArray<MachineCheckout>,
  labels: ReadonlyMap<RepositoryKey, string>,
) {
  const groups = new Map<RepositoryKey, CheckoutGroup>();

  for (const entry of checkouts) {
    const key = repositoryKey(entry.checkout.identity);
    const group = groups.get(key);

    if (group === undefined) {
      groups.set(key, [entry]);
    } else {
      group.push(entry);
    }
  }

  const named = [...groups].map(([key, members]) => ({
    key,
    identity: members[0].checkout.identity,
    name: repositoryName(members),
    checkouts: members,
  }));

  return named
    .map((repository) => ({
      ...repository,
      label: labels.get(repository.key) ?? repository.name,
    }))
    .toSorted(
      (left, right) =>
        collator.compare(left.name, right.name) || collator.compare(left.label, right.label),
    );
}

export function buildFleet(sources: {
  readonly machines: ReadonlyArray<MachineRecord>;
  readonly checkouts: ReadonlyArray<MachineCheckout>;
  readonly online: ReadonlyMap<MachineId, OnlineAgent>;
  readonly hubVersion: string;
  readonly updates: ReadonlyMap<MachineId, AgentUpdate>;
  readonly t3CodeUpdates: ReadonlyMap<MachineId, T3CodeUpdate>;
  readonly t3CodeReleases: T3CodeReleases;
  readonly polling: PollingSettings;
  readonly integrations: IntegrationSettings;
  readonly cleanup: CleanupSettings;
}): Fleet {
  const { t3Code } = sources.integrations;

  const machines = sources.machines.map((record) => {
    const agent = sources.online.get(record.id);
    const statuses = new Map(record.rootStatuses.map(({ path, status }) => [path, status]));

    return {
      id: record.id,
      info: record.info,
      customName: record.customName,
      customKind: record.customKind,
      connection:
        agent === undefined
          ? Connection.cases.Offline.make({ lastSeenAt: record.lastSeenAt })
          : Connection.cases.Online.make({ since: agent.since, capabilities: agent.capabilities }),
      discoveryRoots: record.discoveryRoots.map((path) => ({
        path,
        status: statuses.get(path) ?? null,
      })),
      archiveFolder: record.archiveFolder,
      archiveFolderStatus:
        record.archiveFolder === null ? null : (statuses.get(record.archiveFolder) ?? null),
      lastDiscoveryAt: record.lastDiscoveryAt,
      lastStatusAt: record.lastStatusAt,
      pairedAt: record.pairedAt,
      usage: record.usage,
      trash: record.trash,
      t3Code: t3Code.enabled ? record.t3Code : null,
      update: sources.updates.get(record.id) ?? null,
      t3CodeUpdate: t3Code.enabled ? (sources.t3CodeUpdates.get(record.id) ?? null) : null,
    };
  });

  const labels = labelsFor(groupRepositories(sources.checkouts, new Map()));

  const repositories = groupRepositories(
    sources.checkouts.filter(({ checkout }) => checkout.placement._tag === "Repositories"),
    labels,
  );

  const archive = groupRepositories(
    sources.checkouts.filter(({ checkout }) => checkout.placement._tag === "Archive"),
    labels,
  );

  return {
    hubVersion: sources.hubVersion,
    t3CodeReleases: sources.t3CodeReleases,
    machines,
    repositories,
    archive,
    polling: sources.polling,
    integrations: sources.integrations,
    cleanup: sources.cleanup,
  };
}
