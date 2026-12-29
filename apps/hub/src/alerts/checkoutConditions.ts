import { Duration } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { clear, holding, unknown } from "./alertAnswer.ts";
import { machinePath } from "./machineConditions.ts";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { AlertAnswer } from "./alertAnswer.ts";

const brieflyMissing = Duration.minutes(15);

function unavailableAnswer(machine: Machine, checkouts: ReadonlyArray<Checkout>): AlertAnswer {
  const asked = { condition: "checkouts-unavailable", subject: machine.id } as const;
  const missing = checkouts.filter(({ unavailable }) => unavailable);

  if (machine.connection._tag === "Offline") {
    return unknown(asked);
  }

  return missing.length === 0
    ? clear(asked)
    : holding(asked, {
        after: brieflyMissing,
        title: `Checkouts unavailable on ${machineLabel(machine)}`,
        detail:
          missing.length === 1
            ? "Can't reach 1 checkout"
            : `Can't reach ${missing.length} checkouts`,
        fixPath: machinePath(machine),
        machineId: machine.id,
      });
}

export function checkoutAnswers({
  machines,
  repositories,
  archive,
}: Pick<Fleet, "machines" | "repositories" | "archive">): ReadonlyArray<AlertAnswer> {
  const machinesById = new Map<MachineId, Machine>(machines.map((each) => [each.id, each]));

  const copies = Map.groupBy(
    [...repositories, ...archive].flatMap(({ checkouts }) => checkouts),
    ({ machineId }) => machineId,
  );

  const unreadable = repositories.flatMap(({ key, name, checkouts }) =>
    checkouts.flatMap(({ machineId, checkout }): ReadonlyArray<AlertAnswer> => {
      const machine = machinesById.get(machineId);

      const asked = {
        condition: "checkout-unreadable",
        subject: `${machineId}/${checkout.path}`,
      } as const;

      if (machine === undefined) {
        return [];
      }

      if (machine.connection._tag === "Offline" || checkout.unavailable) {
        return [unknown(asked)];
      }

      return [
        checkout.status._tag === "Read"
          ? clear(asked)
          : holding(asked, {
              after: brieflyMissing,
              title: `Can't read ${name} on ${machineLabel(machine)}`,
              detail: checkout.path,
              fixPath: `/repos/grid?repo=${encodeURIComponent(key)}`,
              machineId,
            }),
      ];
    }),
  );

  return [
    ...machines
      .filter(({ features }) => features.repositories)
      .map((machine) =>
        unavailableAnswer(
          machine,
          (copies.get(machine.id) ?? []).map(({ checkout }) => checkout),
        ),
      ),
    ...unreadable,
  ];
}
