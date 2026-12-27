import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { CheckoutStore } from "../catalogue/checkoutStore.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { revisionOf } from "./settingActions.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Grant } from "../approvals/approvalRequests.ts";

export const ForgetCopy = Schema.Struct({ machineId: MachineId, path: Schema.NonEmptyString });

function unavailableCopies({ repositories, archive }: Fleet, machineId: MachineId) {
  return [...repositories, ...archive].flatMap(({ key, checkouts }) =>
    checkouts.flatMap((entry) =>
      entry.machineId === machineId && entry.checkout.unavailable
        ? [
            {
              repositoryKey: key,
              path: entry.checkout.path,
              scannedAt: entry.checkout.scannedAt,
            },
          ]
        : [],
    ),
  );
}

const forgetRevision = (machine: Machine, copies: ReturnType<typeof unavailableCopies>) =>
  revisionOf("forget", [machine.id, machine.pairedAt, copies]);

function forgetPage(fleet: Fleet, machine: Machine) {
  const copies = unavailableCopies(fleet, machine.id);

  return {
    current: {
      machineId: machine.id,
      name: machineLabel(machine),
      copies: copies.map(({ scannedAt, ...copy }) => ({
        ...copy,
        lastScannedAt: scannedAt.toJSON(),
      })),
    },
    revision: forgetRevision(machine, copies),
    help: "These copies are unavailable, such as on a disconnected drive. Give the machineId and path of one to take it off the list. No files are deleted, and it comes back if a scan finds it again.",
  };
}

export const forgetCopyActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const checkouts = yield* CheckoutStore;

  const run = Effect.fnUntraced(function* (
    caller: Grant,
    { machineId, path }: typeof ForgetCopy.Type,
    revision: string,
  ) {
    yield* Effect.gen(function* () {
      yield* caller.fleetActions;
      yield* sql`select id from machines where id=${machineId} for no key update`;
      const fleet = yield* feed.current(caller.role, true);
      const machine = fleet.machines.find(({ id }) => id === machineId);
      const copies = machine ? unavailableCopies(fleet, machineId) : [];

      if (!machine || forgetRevision(machine, copies) !== revision) {
        return yield* new ActionChanged();
      }

      const copy = copies.find((candidate) => candidate.path === path);

      if (!copy) {
        return yield* new InvalidAction({ reason: "Choose a copy listed in the forget area." });
      }

      return yield* checkouts.forget({ machineId, path, scannedAt: copy.scannedAt });
    }).pipe(sql.withTransaction);

    yield* feed.invalidate;

    return { help: "FleetFrog no longer lists this copy. No files were deleted." };
  });

  return { read: forgetPage, run };
});
