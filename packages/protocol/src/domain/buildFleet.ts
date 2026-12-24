import { DateTime, Order } from "effect";

import { repositoryKey } from "./repositoryIdentity.ts";

import type { Checkout } from "./checkout.ts";
import type { Fleet, Machine, MachineCheckout, Repository } from "./fleet.ts";
import type { PullRequestReading } from "./github.ts";
import type { MachineId } from "./machine.ts";
import type { RepositoryKey } from "./repositoryIdentity.ts";

export interface FleetMachine {
  readonly machine: Machine;
  readonly checkouts: ReadonlyMap<string, Checkout>;
}

export interface FleetParts extends Omit<Fleet, "machines" | "repositories" | "archive"> {
  readonly machines: ReadonlyMap<MachineId, FleetMachine>;
  readonly pullRequests: ReadonlyMap<RepositoryKey, PullRequestReading>;
}

export type GroupedCheckouts = Pick<Fleet, "repositories" | "archive">;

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

export function groupCheckouts({
  machines,
  pullRequests,
}: Pick<FleetParts, "machines" | "pullRequests">): GroupedCheckouts {
  const checkouts = [...machines]
    .toSorted(([left], [right]) => Order.String(left, right))
    .flatMap(([machineId, machine]) =>
      [...machine.checkouts.values()]
        .toSorted((left, right) => Order.String(left.path, right.path))
        .map((checkout) => ({ machineId, checkout })),
    );

  const labels = labelsFor(groupRepositories(checkouts, new Map()));

  const placedIn = (placement: Checkout["placement"]["_tag"]) =>
    groupRepositories(
      checkouts.filter(({ checkout }) => checkout.placement._tag === placement),
      labels,
    );

  const repositories = placedIn("Repositories").map((repository) => {
    const github = pullRequests.get(repository.key);

    return github === undefined ? repository : { ...repository, github };
  });

  return { repositories, archive: placedIn("Archive") };
}

const pairingOrder = Order.combine(
  Order.mapInput(DateTime.Order, ({ pairedAt }: Machine) => pairedAt),
  Order.mapInput(Order.String, ({ id }: Machine) => id),
);

export function buildFleet(
  { machines, pullRequests, ...settings }: FleetParts,
  grouped = groupCheckouts({ machines, pullRequests }),
): Fleet {
  return {
    ...settings,
    ...grouped,
    machines: [...machines.values()].map(({ machine }) => machine).toSorted(pairingOrder),
  };
}
