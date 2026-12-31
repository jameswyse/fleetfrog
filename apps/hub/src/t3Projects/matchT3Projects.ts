import type { ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type {
  PlannedFolder,
  T3MachineProblem,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { T3Project } from "@fleetfrog/protocol/domain/t3Projects";

export interface Clone {
  readonly key: string;
  readonly label: string;
  readonly path: string;
}

export interface MachineWithT3 {
  readonly machineId: MachineId;
  readonly label: string;
  readonly clones: readonly Clone[];
  readonly projects: readonly T3Project[];
  readonly problem: T3MachineProblem | null;
}

export interface ProjectForT3 {
  readonly projectId: string;
  readonly name: string;
  readonly icon: ProjectDirectory["appearances"][number]["icon"];
  readonly color: ProjectDirectory["groups"][number]["color"];
  readonly repositories: readonly string[];
  readonly folders: ReadonlyArray<{ readonly machineId: string; readonly path: string }>;
  readonly mainRepository: string | null;
}

export interface RankedProject {
  readonly project: ProjectForT3;
  readonly order: readonly string[];
}

export interface Placed {
  readonly project: ProjectForT3;
  readonly saved: KnownT3Project | null;
  readonly folders: readonly PlannedFolder[];
}

export interface FolderTaken {
  readonly project: ProjectForT3;
  readonly takenBy: string;
}

export interface KnownT3Project {
  readonly saved: T3Project;
  readonly machineId: MachineId;
  readonly main: string;
  readonly mainHoldsRepositories: boolean;
  readonly mainRepository: string | null;
  readonly folders: ReadonlySet<string>;
  readonly repositories: ReadonlySet<string>;
}

const comparable = ({ path, requestedPath }: T3Project["folder"]) => requestedPath ?? path;

export function knownT3Projects({
  machineId,
  projects,
  clones,
}: Pick<MachineWithT3, "machineId" | "projects" | "clones">): readonly KnownT3Project[] {
  const keys = new Map(clones.map(({ path, key }) => [path, key]));

  const held = (folder: string) => {
    const key = keys.get(folder);

    return key === undefined
      ? clones.flatMap((clone) => (clone.path.startsWith(`${folder}/`) ? clone.key : []))
      : [key];
  };

  return projects.map((saved) => {
    const main = comparable(saved.folder);
    const folders = new Set([main, ...saved.addedFolders.map(comparable)]);

    return {
      saved,
      machineId,
      main,
      mainHoldsRepositories: held(main).length > 0,
      mainRepository: keys.get(main) ?? null,
      folders,
      repositories: new Set([...folders].flatMap(held)),
    };
  });
}

export const hasOnlyRepositoriesOf = (
  { repositories }: KnownT3Project,
  project: Pick<ProjectForT3, "repositories">,
) => repositories.size > 0 && [...repositories].every((key) => project.repositories.includes(key));

const holdsOnly = (
  known: KnownT3Project,
  project: Pick<ProjectForT3, "repositories" | "folders">,
) =>
  !known.saved.archived &&
  hasOnlyRepositoriesOf(known, project) &&
  (known.mainHoldsRepositories ||
    project.folders.some(
      ({ machineId, path }) => machineId === known.machineId && path === known.main,
    ));

const combines = (saved: KnownT3Project, project: Pick<ProjectForT3, "repositories" | "folders">) =>
  saved.repositories.size > 1 && holdsOnly(saved, project);

export function chooseMainRepositories(
  projects: readonly ProjectForT3[],
  machines: readonly MachineWithT3[],
): readonly RankedProject[] {
  const t3 = machines.map((machine) => ({
    keys: new Set(machine.clones.map(({ key }) => key)),
    projects: knownT3Projects(machine),
  }));

  const taken = new Set<string>();

  const isShared = (key: string) =>
    projects.filter(({ repositories }) => repositories.includes(key)).length > 1;

  const isWholeProject = (key: string) =>
    projects.some(({ repositories: [only, ...others] }) => only === key && others.length === 0);

  const remembered = ({ mainRepository, repositories }: ProjectForT3) =>
    mainRepository !== null &&
    repositories.includes(mainRepository) &&
    (repositories.length === 1 || !isWholeProject(mainRepository))
      ? mainRepository
      : null;

  return projects
    .toSorted(
      (a, b) =>
        Number(remembered(b) !== null) - Number(remembered(a) !== null) ||
        a.repositories.length - b.repositories.length,
    )
    .map((project) => {
      const count = (matches: (machine: (typeof t3)[number], key: string) => boolean) =>
        new Map(
          project.repositories.map((key) => [
            key,
            t3.filter((machine) => matches(machine, key)).length,
          ]),
        );

      const leads = count((machine, key) =>
        machine.projects.some((saved) => saved.mainRepository === key && combines(saved, project)),
      );

      const present = count((machine, key) => machine.keys.has(key));

      const compare = (counts: ReadonlyMap<string, number>, a: string, b: string) =>
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0);

      const order = project.repositories.toSorted(
        (a, b) =>
          compare(leads, a, b) ||
          Number(isShared(a)) - Number(isShared(b)) ||
          compare(present, a, b),
      );

      const chosen = [remembered(project), ...order].find((key) => key !== null && !taken.has(key));

      if (!chosen) {
        return { project, order };
      }

      taken.add(chosen);

      return { project, order: [chosen, ...order.filter((key) => key !== chosen)] };
    });
}

const inArchive = (path: string) => /\/archive\//iu.test(path);

function cloneOf(
  key: string,
  clones: readonly Clone[],
  preferred: ReadonlyArray<ReadonlySet<string>>,
) {
  const rank = ({ path }: Clone) => {
    const used = preferred.findIndex((paths) => paths.has(path));

    return used === -1 ? preferred.length + (inArchive(path) ? 1 : 0) : used;
  };

  return clones
    .filter((clone) => clone.key === key)
    .toSorted((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : 1))
    .at(0);
}

export function placeProjects(machine: MachineWithT3, ranked: readonly RankedProject[]) {
  const { machineId, clones } = machine;
  const known = knownT3Projects(machine);
  const active = known.filter(({ saved }) => !saved.archived);

  const usedByT3 = [
    new Set(active.map(({ main }) => main)),
    new Set(active.flatMap(({ folders }) => [...folders])),
  ];

  const claimed = new Map<ProjectForT3, KnownT3Project>();
  const taken = new Map<string, ProjectForT3>();
  const labels = new Map(clones.map(({ path, label }) => [path, label]));

  const claim = (project: ProjectForT3, saved: KnownT3Project) => {
    claimed.set(project, saved);
    taken.set(saved.main, project);
  };

  const foldersOf = (
    project: ProjectForT3,
    order: readonly string[],
    own: KnownT3Project | null,
  ) => [
    ...new Set([
      ...order.flatMap(
        (key) => cloneOf(key, clones, [...(own ? [own.folders] : []), ...usedByT3])?.path ?? [],
      ),
      ...project.folders.flatMap((folder) => (folder.machineId === machineId ? folder.path : [])),
    ]),
  ];

  const pairs = ranked.flatMap(({ project, order }) =>
    active.flatMap((saved) =>
      combines(saved, project)
        ? {
            project,
            saved,
            isNamed: Number(saved.saved.title === project.name),
            atMain: Number(saved.mainRepository === order[0]),
            missing: project.repositories.length - saved.repositories.size,
          }
        : [],
    ),
  );

  for (const { project, saved } of pairs.toSorted(
    (a, b) =>
      b.isNamed - a.isNamed ||
      b.atMain - a.atMain ||
      b.saved.repositories.size - a.saved.repositories.size ||
      a.missing - b.missing,
  )) {
    if (!claimed.has(project) && !taken.has(saved.main)) {
      claim(project, saved);
    }
  }

  const savedFor = (project: ProjectForT3, main: string) => {
    const free = known.filter((saved) => !taken.has(saved.main));

    return (
      free.find((saved) => saved.main === main && !saved.saved.archived) ??
      free.find((saved) => saved.mainRepository === null && holdsOnly(saved, project)) ??
      free.find((saved) => saved.main === main) ??
      null
    );
  };

  const isPartOfAnother = (project: ProjectForT3, folders: readonly string[]) =>
    !project.repositories.every((repository) => clones.some(({ key }) => key === repository)) &&
    ranked.some((other) => {
      const theirs = other.project === project ? [] : foldersOf(other.project, other.order, null);

      return theirs.length > folders.length && folders.every((folder) => theirs.includes(folder));
    });

  const hasMain = ({ order }: RankedProject) => clones.some(({ key }) => key === order[0]);

  const waiting = [...ranked.filter(hasMain), ...ranked.filter((entry) => !hasMain(entry))];

  return waiting.flatMap(({ project, order }): ReadonlyArray<Placed | FolderTaken> => {
    const describe = (paths: readonly string[]) =>
      paths.map((path) => ({ path, repository: labels.get(path) ?? null }));

    const matched = claimed.get(project);

    if (matched) {
      return [{ project, saved: matched, folders: describe(foldersOf(project, order, matched)) }];
    }

    const folders = foldersOf(project, order, null);
    const main = folders.find((folder) => !taken.has(folder));
    const saved = main === undefined ? null : savedFor(project, main);

    if (!saved && (folders.length === 0 || isPartOfAnother(project, folders))) {
      return [];
    }

    if (main === undefined) {
      return [{ project, takenBy: taken.get(folders[0] ?? "")?.name ?? "" }];
    }

    if (saved) {
      claim(project, saved);
    } else {
      taken.set(main, project);
    }

    const others = foldersOf(project, order, saved).filter((folder) => folder !== main);

    return [{ project, saved, folders: describe([main, ...others]) }];
  });
}
