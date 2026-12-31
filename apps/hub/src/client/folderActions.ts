import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { machineAllows } from "@fleetfrog/protocol/domain/actionAvailability";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { archivePath } from "@fleetfrog/protocol/domain/archivePlan";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { expandHome, isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import {
  DiscoveryRootChange,
  machineLabel,
  newRootProblem,
} from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { createRepositoryFolder } from "../machines/createRepositoryFolder.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";
import { blockedAction, reportsNoRepositories } from "./gitActions.ts";
import { revisionOf } from "./settingActions.ts";
import { turnOnRepositories } from "./turnOnRepositories.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Grant } from "../approvals/approvalRequests.ts";
import type { RecordChange } from "../settings/changeSettings.ts";

export const ChangeFolder = Schema.Struct({
  machineId: MachineId,
  change: Schema.Literals([...DiscoveryRootChange.fields.action.literals, "Create"]),
  path: DiscoveryRootChange.fields.path,
});

const invalid = (reason: string) => new InvalidAction({ reason });

function copiesOn({ repositories, archive }: Fleet, machineId: MachineId) {
  return [...repositories, ...archive].flatMap(({ key, checkouts }) =>
    checkouts.flatMap((entry) =>
      entry.machineId === machineId ? [{ repositoryKey: key, checkout: entry.checkout }] : [],
    ),
  );
}

export function copiesOnlyIn(fleet: Fleet, machine: Machine, folder: string) {
  const { discoveryRoots, info } = machine;

  const within = (path: string, parent: string) =>
    isWithin(path, expandHome(parent, info.homeDirectory));

  const removed = discoveryRoots.find(({ path }) => path === folder)?.resolvedPath ?? folder;

  const remaining = discoveryRoots.filter(({ path }) => path !== folder);
  const kept = remaining.map(({ path, resolvedPath }) => resolvedPath ?? path);
  const archive = archivePath({ ...machine, discoveryRoots: remaining });

  if (archive !== null) {
    kept.push(archive);
  }

  const clones = Map.groupBy(copiesOn(fleet, machine.id), ({ checkout }) => clonePath(checkout));

  return [...clones.values()].flatMap((copies) =>
    copies.some(({ checkout }) => within(checkout.path, removed)) &&
    !copies.some(({ checkout }) => kept.some((parent) => within(checkout.path, parent)))
      ? copies.map(({ repositoryKey, checkout }) => ({ repositoryKey, path: checkout.path }))
      : [],
  );
}

function folderReview(fleet: Fleet, machine: Machine) {
  const copies = new Map(
    machine.discoveryRoots.map(({ path }) => [
      path,
      copiesOnlyIn(fleet, machine, path).toSorted((a, b) => a.path.localeCompare(b.path)),
    ]),
  );

  const revision = revisionOf("folders", [
    machine.id,
    machine.pairedAt,
    machine.features.repositories,
    [...copies],
    machine.archiveFolder,
  ]);

  return { copies, revision };
}

function folderProblem(machine: Machine) {
  if (!supports(machine, "repositories")) {
    return reportsNoRepositories;
  }

  return machine.features.repositories ? null : turnOnRepositories(machine);
}

function folderPage(fleet: Fleet, machine: Machine) {
  const { copies, revision } = folderReview(fleet, machine);

  return {
    current: {
      machineId: machine.id,
      name: machineLabel(machine),
      online: machine.connection._tag === "Online",
      blocked: folderProblem(machine),
      folders: machine.discoveryRoots.map(({ path, status }, index) => ({
        path,
        status,
        default: index === 0,
        copiesOnlyHere: copies.get(path)?.length ?? 0,
      })),
      archiveFolder: machine.archiveFolder,
    },
    revision,
    help: "Give machineId, change and path. Add lists a folder and tries to create it. Create retries a listed folder or the Archive folder. Remove stops tracking copiesOnlyHere without deleting files. MakeDefault suggests that folder for new clones.",
  };
}

function changeProblem(
  { discoveryRoots, archiveFolder, info }: Machine,
  { change, path }: Pick<typeof ChangeFolder.Type, "change" | "path">,
) {
  const paths = discoveryRoots.map((root) => root.path);

  if (change === "Create" && path === archiveFolder) {
    return null;
  }

  if (change !== "Add") {
    return paths.includes(path) ? null : "Choose a folder listed in the folders area.";
  }

  if (path.includes("\0") || !path.isWellFormed()) {
    return "Choose a valid folder name.";
  }

  if (discoveryRoots.some((root) => root.path === path && root.status === "Missing")) {
    return null;
  }

  const expand = (folder: string) => expandHome(folder, info.homeDirectory).replace(/\/+$/, "");

  if (archiveFolder !== null && isWithin(expand(path), expand(archiveFolder))) {
    return "Choose a folder outside the Archive folder. Adding this one would turn the Archive off.";
  }

  return newRootProblem(path, paths);
}

export const folderActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const sessions = yield* AgentSessions;
  const createFolder = yield* createRepositoryFolder;
  const machineSettings = yield* changeMachineSettings;

  const run = Effect.fnUntraced(function* (
    caller: Grant,
    input: typeof ChangeFolder.Type,
    revision: string,
    record: RecordChange<never>,
  ) {
    const { machineId, change } = input;
    const path = change === "Add" ? input.path.trim() : input.path;

    const changed = yield* Effect.gen(function* () {
      yield* caller.fleetActions;
      yield* sql`select id from machines where id=${machineId} for no key update`;
      const fleet = yield* feed.current(caller.role, true);
      const machine = fleet.machines.find(({ id }) => id === machineId);

      const review = machine && folderReview(fleet, machine);

      if (!machine || review?.revision !== revision) {
        return yield* new ActionChanged();
      }

      const blocked = folderProblem(machine);

      if (blocked) {
        return yield* blockedAction(blocked);
      }

      const problem = changeProblem(machine, { change, path });

      if (problem) {
        return yield* invalid(problem);
      }

      if (change !== "Create") {
        yield* machineSettings(record).SetDiscoveryRoots({ machineId, action: change, path });
      }

      return { machine, untracked: review.copies.get(path) ?? [] };
    }).pipe(sql.withTransaction);

    if (change !== "Create") {
      yield* feed.invalidate;
      yield* sessions.reconfigure(machineId);
    }

    const { machine, untracked } = changed;

    if (change === "MakeDefault") {
      return { help: "New clones on this machine suggest this folder." };
    }

    if (change === "Remove") {
      return {
        result: {
          filesDeleted: 0,
          stopsTracking: { total: untracked.length, copies: untracked },
        },
        help: `No files were deleted. FleetFrog stops tracking these copies ${
          machine.connection._tag === "Online"
            ? "once the machine has scanned again"
            : "once the machine reconnects"
        }. Copies on a disconnected drive can stay listed until it's back. Add the folder again to find them.`,
      };
    }

    if (!machineAllows(machine, "git")) {
      if (change === "Create") {
        return yield* blockedAction(
          `To create a folder, this machine must be online with ${quotedPermission("git")} turned on.`,
        );
      }

      return {
        help: `The folder is on the list. If it's missing, use Create once the machine is online with ${quotedPermission("git")} turned on.`,
      };
    }

    return {
      result: {
        folder: yield* createFolder({ machineId, path }, (event) =>
          record(event).pipe(Effect.catch(logStorageFailure)),
        ),
      },
      help: "Check the folder in the folders area after the next scan.",
    };
  });

  return { read: folderPage, run };
});
