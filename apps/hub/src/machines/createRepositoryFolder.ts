import { Effect } from "effect";

import { FolderOutcome, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HubEvent } from "@fleetfrog/protocol/domain/hubEvent";

import { FolderRequests } from "../agents/folderRequests.ts";
import { MachineStore } from "./machineStore.ts";
import { searchedFolders } from "./searchedFolders.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const createRepositoryFolder = Effect.gen(function* () {
  const machines = yield* MachineStore;
  const folders = yield* FolderRequests;

  return Effect.fnUntraced(function* <E, R>(
    { machineId, path }: { readonly machineId: MachineId; readonly path: string },
    recordCreated: (
      event: typeof HubEvent.cases.RepositoryFolderCreated.Type,
    ) => Effect.Effect<void, E, R>,
  ) {
    const machine = yield* machines.find(machineId);
    const { discoveryRoots, archiveFolder } = searchedFolders(machine);

    if (!discoveryRoots.includes(path) && archiveFolder !== path) {
      return FolderOutcome.cases.Failed.make({
        message: `${path} isn't one of ${machineLabel(machine)}'s repository folders or its Archive folder.`,
      });
    }

    const outcome = yield* folders.create(machineId, path);

    if (outcome._tag === "Created") {
      yield* recordCreated(
        HubEvent.cases.RepositoryFolderCreated.make({
          machineId,
          machineName: machineLabel(machine),
          path,
        }),
      );
    }

    return outcome;
  });
});
