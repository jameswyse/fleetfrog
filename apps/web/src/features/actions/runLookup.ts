import { clonePath } from "@fleetfrog/protocol/domain/checkout";

import type { ActionRun, RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

interface CheckoutTarget {
  readonly machineId: Machine["id"];
  readonly checkout: Checkout;
}

interface CloneTarget {
  readonly machineId: Machine["id"];
  readonly repositoryKey: RepositoryKey;
}

function actsOn(run: ActionRun, target: CheckoutTarget) {
  return (
    run.machineId === target.machineId &&
    (run.path === target.checkout.path ||
      (run.request._tag === "Fetch" && run.path === clonePath(target.checkout)))
  );
}

function clones(run: ActionRun, target: CloneTarget) {
  return (
    run.request._tag === "Clone" &&
    run.machineId === target.machineId &&
    run.repositoryKey === target.repositoryKey
  );
}

function finishedAt(run: ActionRun) {
  return run.state._tag === "Finished" ? run.state.finishedAt.epochMilliseconds : 0;
}

function newest(runs: ReadonlyArray<ActionRun>) {
  return runs.toSorted((left, right) => finishedAt(right) - finishedAt(left))[0];
}

export function activeRunFor(runs: RunsSnapshot, target: CheckoutTarget): ActionRun | undefined {
  return runs.active.find((run) => actsOn(run, target));
}

export function activeRunOn(
  runs: RunsSnapshot,
  targets: ReadonlyArray<CheckoutTarget>,
): ActionRun | undefined {
  return targets.map((target) => activeRunFor(runs, target)).find((run) => run !== undefined);
}

const recentRunWindowMilliseconds = 5 * 60_000;

export function recentRunFor({
  runs,
  target,
  now,
}: {
  readonly runs: RunsSnapshot;
  readonly target: CheckoutTarget;
  readonly now: number;
}): ActionRun | undefined {
  return newest(
    runs.latest.filter(
      (run) => actsOn(run, target) && now - finishedAt(run) < recentRunWindowMilliseconds,
    ),
  );
}

export function activeCloneFor(runs: RunsSnapshot, target: CloneTarget): ActionRun | undefined {
  return runs.active.find((run) => clones(run, target));
}

export function latestCloneFor(runs: RunsSnapshot, target: CloneTarget): ActionRun | undefined {
  return newest(runs.latest.filter((run) => clones(run, target)));
}

export function unfinishedCloneFor(runs: RunsSnapshot, target: CloneTarget): ActionRun | undefined {
  const last = latestCloneFor(runs, target);
  const failed = last?.state._tag === "Finished" && last.state.outcome._tag !== "Succeeded";

  return activeCloneFor(runs, target) ?? (failed ? last : undefined);
}
