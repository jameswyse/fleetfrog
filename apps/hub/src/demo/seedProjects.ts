import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import { recordInstallation } from "../client/clientAuthenticationLive.ts";
import { manageDirectory } from "../projects/projectDirectory.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { demoProjectGroups } from "./demoProjectData.ts";
import { DemoVisitor } from "./demoVisitor.ts";
import { repositoryKeys, uuidFrom } from "./demoWorld.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { DemoMachineKey } from "./demoFleetData.ts";
import type { DemoProject } from "./demoProjectData.ts";
import type { DemoWorld } from "./demoWorld.ts";

export const seedProjects = Effect.fn("seedProjects")(function* ({
  world,
  machineIds,
}: {
  readonly world: DemoWorld;
  readonly machineIds: ReadonlyMap<DemoMachineKey, MachineId>;
}) {
  const { userId: owner } = yield* DemoVisitor;
  const store = yield* ProjectStore;
  const everything = Effect.succeed("all" as const);

  yield* recordInstallation;

  const visitor = {
    _tag: "Owner",
    role: "admin",
    owner,
    projects: everything,
    history: everything,
    write: Effect.void,
  } as const;

  const create = Effect.fnUntraced(function* ({
    name,
    repositories,
    references,
    folders = [],
  }: DemoProject) {
    const projectId = uuidFrom("project", name);

    yield* store.execute(visitor, { _tag: "Create", projectId, commandId: randomUUID(), name });

    for (const { key: repository, purpose } of repositories) {
      for (const key of repositoryKeys(world, [repository])) {
        yield* store.execute(visitor, {
          _tag: "Link",
          projectId,
          commandId: randomUUID(),
          linkId: randomUUID(),
          key,
          purpose,
        });
      }
    }

    const places = folders.flatMap(({ machine, path, ...folder }) => {
      const machineId = machineIds.get(machine);

      return machineId ? { ...folder, target: { _tag: "Folder" as const, machineId, path } } : [];
    });

    for (const reference of [...references, ...places]) {
      yield* store.execute(visitor, {
        _tag: "AddReference",
        projectId,
        commandId: randomUUID(),
        linkId: randomUUID(),
        ...reference,
      });
    }

    return projectId;
  });

  for (const { projects, ...group } of demoProjectGroups) {
    const groupId = uuidFrom("project group", group.name);

    yield* manageDirectory(visitor, {
      _tag: "SaveGroup",
      group: { id: groupId, ...group },
      projects: [],
    });

    for (const project of projects) {
      yield* manageDirectory(visitor, {
        _tag: "SetAppearance",
        projectId: yield* create(project),
        groupId,
        icon: project.icon,
        revision: 0,
      });
    }
  }
});
