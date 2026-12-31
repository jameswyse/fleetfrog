import { Array as Arr, DateTime, Schema } from "effect";

import {
  trashDays,
  trashKeptUntil,
  type AutomationSettings,
} from "@fleetfrog/protocol/domain/automation";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { trashEntries } from "@fleetfrog/protocol/domain/trashEntries";

import { itemKey, machineProblem } from "../client/cleanupPage.ts";
import { describeItem } from "./reviewTrash.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

export const AutomaticEmptying = Schema.Struct({
  emptyTrashDays: Schema.Literals(trashDays),
});
export type AutomaticEmptying = typeof AutomaticEmptying.Type;

type EmptyingFindings = Extract<ApprovalFindings, { _tag: "EmptyTrashAutomatically" }>;

const soonDays = 7;

export const settingSeen = ({ emptyTrashDays }: AutomationSettings) => `${emptyTrashDays}`;

export const emptiesSooner = (
  { emptyTrashDays: was }: AutomationSettings,
  { emptyTrashDays: days }: AutomaticEmptying,
) => was === null || days < was;

export function findAutomaticEmptying(
  fleet: Fleet,
  saved: AutomationSettings,
  input: AutomaticEmptying,
  now: DateTime.Utc,
) {
  const { emptyTrashDays: days } = input;
  const soonEnds = DateTime.add(now, { days: soonDays });

  const copies = trashEntries(fleet)
    .flatMap((entry) => {
      const { machine, target, item } = entry;

      const canGo =
        machine.connection._tag === "Offline" || machineProblem(machine, "Purge") === null;

      const goesAt =
        item._tag === "Checkout" && canGo
          ? trashKeptUntil(
              item.checkout,
              { features: { ...machine.features, repositories: true } },
              input,
            )
          : null;

      return goesAt === null
        ? []
        : [{ machine, key: itemKey(machine.id, target), goesAt, shown: describeItem(entry) }];
    })
    .toSorted((left, right) => DateTime.Order(left.goesAt, right.goesAt));

  const oldEnough = copies.filter(({ goesAt }) => DateTime.isLessThanOrEqualTo(goesAt, now));

  const isReady = ({ machine }: (typeof copies)[number]) =>
    machine.connection._tag === "Online" && machine.features.repositories;

  const soon = copies.filter(
    ({ goesAt }) =>
      DateTime.isGreaterThan(goesAt, now) && DateTime.isLessThanOrEqualTo(goesAt, soonEnds),
  );

  const later = copies.length - oldEnough.length - soon.length;

  const largestFirst = (due: typeof copies) =>
    due
      .map(({ shown }) => shown)
      .toSorted((left, right) => (right.sizeBytes ?? 0) - (left.sizeBytes ?? 0));

  const namesOf = (machines: ReadonlyArray<Machine>) =>
    Arr.dedupe(machines.map((machine) => showUnseen(machineLabel(machine))));

  const holdsCopies = new Set(copies.map(({ machine }) => machine.id));

  const findings = {
    _tag: "EmptyTrashAutomatically",
    days,
    was: saved.emptyTrashDays,
    now: largestFirst(oldEnough.filter(isReady)),
    held: largestFirst(oldEnough.filter((copy) => !isReady(copy))),
    soon: soon.map(({ shown, goesAt }) => ({ ...shown, goesAt })),
    later,
    offline: namesOf(
      [...oldEnough, ...soon].flatMap(({ machine }) =>
        machine.connection._tag === "Offline" ? [machine] : [],
      ),
    ),
    repositoriesOff: namesOf(
      fleet.machines.filter(
        ({ id, features, allowsRepositories }) =>
          allowsRepositories === false || (holdsCopies.has(id) && !features.repositories),
      ),
    ),
  } satisfies Omit<EmptyingFindings, "changedSinceAsked">;

  const identity = ({ key, machine, shown }: (typeof copies)[number]) => [
    key,
    machine.pairedAt,
    shown,
  ];

  return {
    title: undefined,
    machine: undefined,
    facts: [saved.emptyTrashDays, oldEnough.map(identity), soon.map(identity), later],
    problem: emptiesSooner(saved, input)
      ? null
      : `FleetFrog already empties the Trash after ${saved.emptyTrashDays} days.`,
    describe: (seen: ReadonlySet<string>): EmptyingFindings => ({
      ...findings,
      changedSinceAsked: !seen.has(settingSeen(saved)),
    }),
  };
}
