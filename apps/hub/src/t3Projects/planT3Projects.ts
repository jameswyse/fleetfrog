import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { PlannedT3Change } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

import { pictureIcon } from "../icons/iconPictures.ts";
import {
  chooseMainRepositories,
  hasOnlyRepositoriesOf,
  knownT3Projects,
  placeProjects,
} from "./matchT3Projects.ts";

import type { T3ProjectsPlan } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { T3Project, T3ProjectChange } from "@fleetfrog/protocol/domain/t3Projects";

import type {
  KnownT3Project,
  MachineWithT3,
  Placed,
  ProjectForT3,
  RankedProject,
} from "./matchT3Projects.ts";

type NewT3Project = Omit<Extract<T3ProjectChange["project"], { _tag: "New" }>, "id">;
type SavedT3Project = Extract<T3ProjectChange["project"], { _tag: "Existing" }>;

export interface PlannedUpdate {
  readonly project: ProjectForT3;
  readonly machineId: MachineId;
  readonly previousName: string;
  readonly previousIcon: T3Project["icon"];
  readonly combined: Extract<PlannedT3Change, { _tag: "Add" | "Update" }> | null;
  readonly command: Omit<T3ProjectChange, "id" | "project" | "archive"> & {
    readonly project: NewT3Project | SavedT3Project;
  };
  readonly leftovers: ReadonlyArray<{
    readonly id: string;
    readonly change: Extract<PlannedT3Change, { _tag: "Archive" }>;
  }>;
}

const noColor = "gray";
const pictureStart = "data:image/png;base64,";

function wantedIcon({ icon: choice, color }: ProjectForT3): T3ProjectChange["icon"] {
  const icon = pictureIcon(choice);

  if (icon === null) {
    return null;
  }

  return icon.startsWith(pictureStart)
    ? { _tag: "Picture", png: icon.slice(pictureStart.length) }
    : { _tag: "Lucide", name: icon, color: color ?? noColor };
}

function hasIcon(saved: T3Project["icon"], wanted: T3ProjectChange["icon"]) {
  if (wanted === null) {
    return true;
  }

  const shown =
    wanted._tag === "Picture"
      ? { _tag: wanted._tag, hash: hash("sha256", Buffer.from(wanted.png, "base64")) }
      : wanted;

  return isDeepStrictEqual({ ...saved }, { ...shown });
}

const changeKey = (...parts: readonly unknown[]) => hash("sha256", JSON.stringify(parts));

function planCombined(
  machineId: MachineId,
  { project, saved, folders }: Placed,
  beside: string | null,
) {
  const { projectId, name } = project;
  const icon = wantedIcon(project);

  const key = (change: unknown) =>
    changeKey(machineId, projectId, saved?.saved.id, name, icon, change);

  const asRequested = folders.map(({ path, repository }) => ({
    path,
    repository: repository !== null,
  }));

  if (!saved) {
    const [folder, ...added] = asRequested;

    return folder
      ? {
          combined: PlannedT3Change.cases.Add.make({
            key: key({ folders, beside }),
            chosen: beside === null,
            folders,
            beside,
          }),
          command: {
            project: { _tag: "New" as const, title: name, folder },
            title: null,
            icon,
            folders: added,
            restore: false,
          },
        }
      : null;
  }

  const missing = folders.filter(({ path }) => !saved.folders.has(path));

  const change = {
    renamedFrom: saved.saved.title === name ? null : saved.saved.title,
    icon: !hasIcon(saved.saved.icon, icon),
    folders: missing,
    restores: saved.saved.archived,
    holdsOtherRepositories: [...saved.repositories].some(
      (repository) => !project.repositories.includes(repository),
    ),
  };

  const differs =
    change.renamedFrom !== null || change.icon || missing.length > 0 || change.restores;

  return {
    combined: differs
      ? PlannedT3Change.cases.Update.make({
          ...change,
          key: key({
            ...change,
            mainFolder: saved.saved.folder.path,
            previousIcon: change.icon ? saved.saved.icon : null,
          }),
          chosen: !change.restores && !change.holdsOtherRepositories,
        })
      : null,
    command: {
      project: {
        _tag: "Existing" as const,
        id: saved.saved.id,
        folder: saved.saved.folder.path,
      },
      title: change.renamedFrom === null ? null : name,
      icon: change.icon ? icon : null,
      folders: asRequested.filter(({ path }) => !saved.folders.has(path)),
      restore: change.restores,
    },
  };
}

const staysByDefault = ({ unfinished, ownSettings }: KnownT3Project["saved"]) =>
  unfinished ||
  ownSettings === null ||
  ownSettings.scripts.length > 0 ||
  ownSettings.defaultModel ||
  ownSettings.newThreads ||
  ownSettings.others > 0;

function planMachine(machine: MachineWithT3, ranked: readonly RankedProject[]) {
  const { machineId } = machine;
  const placed = placeProjects(machine, ranked);

  const spoken = new Set(
    placed.flatMap((entry) => ("saved" in entry && entry.saved ? entry.saved.saved.id : [])),
  );

  const free = knownT3Projects(machine).filter(
    ({ saved }) => !saved.archived && !spoken.has(saved.id),
  );

  return placed.flatMap((entry): PlannedUpdate | BlockedUpdate | readonly [] => {
    const { project } = entry;

    if ("takenBy" in entry) {
      return { project, machineId, takenBy: entry.takenBy };
    }

    const after = new Set([
      ...(entry.saved?.folders ?? []),
      ...entry.folders.map(({ path }) => path),
    ]);

    const isReplaced = (known: KnownT3Project) =>
      known.mainRepository !== null &&
      hasOnlyRepositoriesOf(known, project) &&
      known.folders.isSubsetOf(after);

    const similar = entry.saved
      ? undefined
      : free.find((known) => {
          const { repositories, saved } = known;
          const shared = project.repositories.filter((key) => repositories.has(key)).length;
          const hasMost = shared > 1 && shared * 2 > repositories.size;

          return (
            hasMost ||
            (shared > 0 &&
              saved.title === project.name &&
              (!isReplaced(known) || staysByDefault(saved)))
          );
        });

    const planned = planCombined(machineId, entry, similar?.saved.title ?? null);

    if (!planned) {
      return [];
    }

    const leftovers = free.flatMap((known) => {
      const { saved, folders } = known;

      if (spoken.has(saved.id) || !isReplaced(known)) {
        return [];
      }

      spoken.add(saved.id);

      const { title, unfinished, ownSettings } = saved;
      const change = { title, folders: [...folders], unfinished, ownSettings };

      return {
        id: saved.id,
        change: PlannedT3Change.cases.Archive.make({
          ...change,
          key: changeKey(machineId, project.projectId, saved.id, change),
          chosen: planned.combined?.chosen !== false && !staysByDefault(saved),
        }),
      };
    });

    return planned.combined || leftovers.length > 0
      ? {
          project,
          machineId,
          previousName: entry.saved?.saved.title ?? project.name,
          previousIcon: entry.saved?.saved.icon ?? null,
          ...planned,
          leftovers,
        }
      : [];
  });
}

interface BlockedUpdate {
  readonly project: ProjectForT3;
  readonly machineId: MachineId;
  readonly takenBy: string;
}

function changesOf(update: PlannedUpdate | BlockedUpdate): readonly PlannedT3Change[] {
  if ("takenBy" in update) {
    return [PlannedT3Change.cases.FolderTaken.make({ by: update.takenBy })];
  }

  const leftovers = update.leftovers.map(({ change }) => change);

  return update.combined ? [update.combined, ...leftovers] : leftovers;
}

export function planT3Projects(
  projects: readonly ProjectForT3[],
  machines: readonly MachineWithT3[],
) {
  const ranked = chooseMainRepositories(projects, machines);

  const planned = machines.flatMap((machine) =>
    machine.problem === null ? planMachine(machine, ranked) : [],
  );

  const page: T3ProjectsPlan = {
    projects: projects.flatMap((project) => {
      const changes = planned.flatMap((update) =>
        update.project === project
          ? {
              machineId: update.machineId,
              changes: changesOf(update),
            }
          : [],
      );

      const { projectId, name, icon, color } = project;

      return changes.length > 0 ? { projectId, name, icon, color, machines: changes } : [];
    }),
    machines: machines.map(({ machineId, label, problem }) => ({ machineId, label, problem })),
  };

  return {
    page,
    updates: planned.flatMap((update) => ("takenBy" in update ? [] : update)),
    mainRepositories: new Map(
      ranked.flatMap(({ project, order: [main] }) =>
        main === undefined ? [] : [[project.projectId, main] as const],
      ),
    ),
  };
}
