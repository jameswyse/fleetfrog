import { DateTime } from "effect";

import { summariseCheckout } from "@fleetfrog/protocol/domain/checkoutSummary";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { AppRoute } from "#/app/routes.ts";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { CheckoutDiskUse, CopySizes } from "@fleetfrog/protocol/domain/diskUse";
import type { Fleet, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

export type Search = Extract<AppRoute, { _tag: "CleanUp" }>["search"];

export interface Copy {
  readonly machine: Machine;
  readonly repository: Repository;
  readonly checkout: Checkout;
  readonly use: CheckoutDiskUse | undefined;
  readonly measuredAt: DateTime.Utc | undefined;
  readonly branch: string;
  readonly git: string;
  readonly edits: boolean;
  readonly merged: boolean;
  readonly finished: boolean;
}

const day = 86_400_000;

const ageInDays = (use: CheckoutDiskUse | undefined, measuredAt: DateTime.Utc | undefined) =>
  use?.changedAt && !use.incomplete && measuredAt
    ? (DateTime.toEpochMillis(measuredAt) - DateTime.toEpochMillis(use.changedAt)) / day
    : 0;

function gitState(summary: Extract<ReturnType<typeof summariseCheckout>, { _tag: "Read" }>) {
  if (summary.operation) {
    return "Git operation in progress";
  }

  if (summary.conflicts) {
    return "Conflicts";
  }

  if (summary.hasChanges) {
    return "Local edits";
  }

  if (summary.merged) {
    return "Merged";
  }

  return summary.ahead > 0 ? "Unpushed commits" : "No edits";
}

function describeCheckout(
  checkout: Checkout,
  use: CheckoutDiskUse | undefined,
  measuredAt: DateTime.Utc | undefined,
) {
  const summary = summariseCheckout(checkout);

  if (summary._tag === "Unreadable" || checkout.unavailable) {
    return {
      branch: checkout.directoryName,
      git: "Status unavailable",
      edits: false,
      merged: false,
      finished: false,
    };
  }

  const edits = summary.hasChanges;
  const age = ageInDays(use, measuredAt);

  return {
    branch: summary.branch,
    git: gitState(summary),
    merged: summary.merged,
    edits,
    finished:
      !summary.conflicts &&
      !edits &&
      !summary.operation &&
      use?.incomplete === false &&
      (summary.merged || age >= 7),
  };
}

export function workingCopies(
  fleet: Pick<Fleet, "machines" | "repositories">,
  readings: readonly CopySizes[],
  repo?: Repository["key"],
) {
  const machines = new Map(
    fleet.machines
      .filter((machine) => machine.features.repositories)
      .map((machine) => [machine.id, machine]),
  );

  const measured = new Map(
    readings.map(({ machineId, measuredAt, checkouts }) => [
      machineId,
      { measuredAt, byPath: new Map(checkouts.map((use) => [use.path, use])) },
    ]),
  );

  const copies: Copy[] = [];

  for (const repository of fleet.repositories) {
    if (repo !== undefined && repository.key !== repo) {
      continue;
    }

    for (const { machineId, checkout } of repository.checkouts) {
      const machine = machines.get(machineId);

      if (!machine || checkout.placement._tag !== "Repositories") {
        continue;
      }

      const reading = measured.get(machineId);
      const use = reading?.byPath.get(checkout.path);
      const measuredAt = use && reading?.measuredAt;
      copies.push({
        machine,
        repository,
        checkout,
        use,
        measuredAt,
        ...describeCheckout(checkout, use, measuredAt),
      });
    }
  }

  return copies;
}

export function listedCopies(copies: readonly Copy[], search: Search) {
  const query = search.q?.trim().toLowerCase();

  const compare = (a: Copy, b: Copy) => {
    if (search.sort === "oldest") {
      return (
        (a.use?.changedAt ? DateTime.toEpochMillis(a.use.changedAt) : Infinity) -
        (b.use?.changedAt ? DateTime.toEpochMillis(b.use.changedAt) : Infinity)
      );
    }

    if (search.sort === "rebuildable") {
      return (b.use?.rebuildableBytes ?? -1) - (a.use?.rebuildableBytes ?? -1);
    }

    if (search.sort === "repo") {
      return a.repository.label.localeCompare(b.repository.label);
    }

    return (b.use?.bytes ?? -1) - (a.use?.bytes ?? -1);
  };

  return copies
    .filter((copy) => {
      if (search.machine && search.machine !== copy.machine.id) {
        return false;
      }

      if (
        query &&
        ![copy.repository.label, copy.branch, copy.checkout.path, machineLabel(copy.machine)].some(
          (value) => value.toLowerCase().includes(query),
        )
      ) {
        return false;
      }

      if (search.age && ageInDays(copy.use, copy.measuredAt) < Number(search.age)) {
        return false;
      }

      return (
        !search.show ||
        {
          merged: copy.merged,
          finished: copy.finished,
          edits: copy.edits,
          main: copy.checkout.worktree._tag === "Main",
          worktrees: copy.checkout.worktree._tag === "Linked",
          rebuildable: (copy.use?.rebuildableBytes ?? 0) > 0,
        }[search.show]
      );
    })
    .toSorted(
      (a, b) =>
        compare(a, b) ||
        a.checkout.path.localeCompare(b.checkout.path) ||
        a.machine.id.localeCompare(b.machine.id),
    );
}
