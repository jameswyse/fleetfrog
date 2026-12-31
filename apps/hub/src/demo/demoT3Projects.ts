import { hash } from "node:crypto";
import { basename } from "node:path/posix";

import { T3Project, T3ProjectsReply } from "@fleetfrog/protocol/domain/t3Projects";

import type {
  T3ChangeResult,
  T3ProjectChange,
  T3ProjectsRequest,
} from "@fleetfrog/protocol/domain/t3Projects";

import type { DemoMachineKey } from "./demoFleetData.ts";
import type { SimMachine } from "./demoWorld.ts";

const inherited = { scripts: [], defaultModel: false, newThreads: false, others: 0 };

const demoT3Repositories = new Map<DemoMachineKey, "Every" | readonly string[]>([
  ["macbook", "Every"],
  ["studio", "Every"],
  ["workstation", ["fleetfrog"]],
]);

export const hasDemoT3Code = (machine: DemoMachineKey) => demoT3Repositories.has(machine);

const startsAs = new Map<string, Partial<T3Project>>([
  ["mobile", { ownSettings: { ...inherited, scripts: ["Start simulator"] } }],
  ["design-system", { unfinished: true }],
]);

export const singleRepositoryProjects = (paths: readonly string[]) =>
  paths.map((path) =>
    T3Project.make({
      id: `t3:${path}`,
      title: basename(path),
      folder: { path, requestedPath: null },
      addedFolders: [],
      icon: null,
      archived: false,
      unfinished: false,
      ownSettings: inherited,
      ...startsAs.get(basename(path)),
    }),
  );

export function startingT3Projects({ spec, repositories }: SimMachine) {
  const shown = demoT3Repositories.get(spec.key) ?? [];

  return singleRepositoryProjects(
    repositories.flatMap(({ main, placement }) =>
      placement._tag === "Repositories" &&
      (shown === "Every" || shown.includes(basename(main.path)))
        ? main.path
        : [],
    ),
  );
}

const foldersOf = ({ folder, addedFolders }: T3Project) => [
  folder.path,
  ...addedFolders.map(({ path }) => path),
];

function iconFrom(icon: NonNullable<T3ProjectChange["icon"]>): T3Project["icon"] {
  return icon._tag === "Lucide"
    ? icon
    : { _tag: "Picture", hash: hash("sha256", Buffer.from(icon.png, "base64")) };
}

export function demoT3Projects(initial: readonly T3Project[]) {
  const projects = new Map(initial.map((project) => [project.id, project]));

  const apply = (change: T3ProjectChange): T3ChangeResult => {
    const { project } = change;

    if (project._tag === "New") {
      projects.set(
        project.id,
        T3Project.make({
          id: project.id,
          title: project.title,
          folder: { path: project.folder.path, requestedPath: null },
          addedFolders: [],
          icon: null,
          archived: false,
          unfinished: false,
          ownSettings: inherited,
        }),
      );
    }

    const saved = projects.get(project.id);

    if (!saved || (saved.archived && !change.restore)) {
      return { id: change.id, problem: { _tag: "ProjectChanged" }, leftovers: [] };
    }

    const had = new Set(foldersOf(saved));

    const combined = {
      ...saved,
      title: change.title ?? saved.title,
      icon: change.icon ? iconFrom(change.icon) : saved.icon,
      archived: false,
      addedFolders: [
        ...saved.addedFolders,
        ...change.folders.flatMap(({ path }) =>
          had.has(path) ? [] : { path, requestedPath: null },
        ),
      ],
    };

    projects.set(project.id, combined);

    const covered = new Set(foldersOf(combined));

    const leftovers = change.archive.map((id) => {
      const leftover = projects.get(id);

      if (!leftover || !foldersOf(leftover).every((folder) => covered.has(folder))) {
        return { id, outcome: "ProjectChanged" as const };
      }

      if (leftover.unfinished) {
        return { id, outcome: "Unfinished" as const };
      }

      projects.set(id, { ...leftover, archived: true });

      return { id, outcome: "Archived" as const };
    });

    return { id: change.id, problem: null, leftovers };
  };

  return (request: T3ProjectsRequest): T3ProjectsReply => {
    if (request._tag === "Change") {
      return T3ProjectsReply.cases.Changed.make({
        results: request.changes.map(apply),
        stopped: null,
      });
    }

    const requested = new Set(request.folders);

    const describe = ({ path }: T3Project["folder"]) => ({
      path,
      requestedPath: requested.has(path) ? path : null,
    });

    return T3ProjectsReply.cases.Projects.make({
      projects: [...projects.values()].flatMap((project) =>
        foldersOf(project).some((path) => requested.has(path))
          ? {
              ...project,
              folder: describe(project.folder),
              addedFolders: project.addedFolders.map(describe),
            }
          : [],
      ),
    });
  };
}
