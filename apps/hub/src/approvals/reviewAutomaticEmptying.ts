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
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const AutomaticEmptying = Schema.Struct({
  emptyTrashDays: Schema.Literals(trashDays),
});
export type AutomaticEmptying = typeof AutomaticEmptying.Type;

const soonDays = 7;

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
        item._tag === "Checkout" && canGo ? trashKeptUntil(item.checkout, machine, input) : null;

      return goesAt === null
        ? []
        : [{ machine, key: itemKey(machine.id, target), goesAt, shown: describeItem(entry) }];
    })
    .toSorted((left, right) => DateTime.Order(left.goesAt, right.goesAt));

  const goingNow = copies.filter(({ goesAt }) => DateTime.isLessThanOrEqualTo(goesAt, now));

  const soon = copies.filter(
    ({ goesAt }) =>
      DateTime.isGreaterThan(goesAt, now) && DateTime.isLessThanOrEqualTo(goesAt, soonEnds),
  );

  const later = copies.length - goingNow.length - soon.length;

  const findings: ApprovalFindings = {
    _tag: "EmptyTrashAutomatically",
    days,
    was: saved.emptyTrashDays,
    now: goingNow
      .map(({ shown }) => shown)
      .toSorted((left, right) => (right.sizeBytes ?? 0) - (left.sizeBytes ?? 0)),
    soon: soon.map(({ shown, goesAt }) => ({ ...shown, goesAt })),
    later,
    offline: Arr.dedupe(
      goingNow
        .filter(({ machine }) => machine.connection._tag === "Offline")
        .map(({ machine }) => showUnseen(machineLabel(machine))),
    ),
  };

  const identity = ({ key, machine, shown }: (typeof copies)[number]) => [
    key,
    machine.pairedAt,
    shown,
  ];

  return {
    title: undefined,
    machine: undefined,
    facts: [saved.emptyTrashDays, goingNow.map(identity), soon.map(identity), later],
    problem: emptiesSooner(saved, input)
      ? null
      : `FleetFrog already empties the Trash after ${saved.emptyTrashDays} days.`,
    describe: () => findings,
  };
}
