import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { T3Project } from "@fleetfrog/protocol/domain/t3Projects";

import type { Clone, MachineWithT3, ProjectForT3 } from "./matchT3Projects.ts";

export const birch = MachineId.make("00000000-0000-4000-8000-000000000001");
export const maple = MachineId.make("00000000-0000-4000-8000-000000000002");
export const cedar = MachineId.make("00000000-0000-4000-8000-000000000003");
export const willow = MachineId.make("00000000-0000-4000-8000-000000000004");

export const keyOf = (name: string) => `remote:git.example/${name}`;

export const testClone = (path: string, name = path.slice(path.lastIndexOf("/") + 1)): Clone => ({
  key: keyOf(name),
  label: name,
  path,
});

export function testProject(
  name: string,
  repositories: readonly string[],
  options: Partial<Omit<ProjectForT3, "name" | "repositories">> = {},
): ProjectForT3 {
  return {
    projectId: name.toLowerCase().replaceAll(" ", "-"),
    name,
    icon: null,
    color: null,
    folders: [],
    mainRepository: null,
    ...options,
    repositories: repositories.map(keyOf),
  };
}

export function testT3Project(
  path: string,
  {
    addedFolders = [],
    title = path.slice(path.lastIndexOf("/") + 1),
    ...options
  }: Partial<Omit<T3Project, "addedFolders" | "folder">> & {
    readonly addedFolders?: readonly string[];
  } = {},
): T3Project {
  const folder = (at: string) => ({ path: at, requestedPath: at });

  return T3Project.make({
    id: `t3:${path}`,
    title,
    folder: folder(path),
    addedFolders: addedFolders.map(folder),
    icon: null,
    archived: false,
    unfinished: false,
    ownSettings: { scripts: [], defaultModel: false, newThreads: false, others: 0 },
    ...options,
  });
}

export const testMachine = (
  machineId: MachineId,
  label: string,
  clones: readonly Clone[],
  projects: readonly T3Project[],
  problem: MachineWithT3["problem"] = null,
): MachineWithT3 => ({ machineId, label, clones, projects, problem });

const orchard = ["web", "api", "jobs", "docs", "mail", "design", "infra"].map(
  (part) => `orchard-${part}`,
);

const harbour = ["app", "server", "maps", "tides", "alerts", "charts", "tools"].map(
  (part) => `harbour-${part}`,
);

export const testProjects: readonly ProjectForT3[] = [
  testProject("Orchard", orchard, { icon: "apple", color: "green" }),
  testProject("Harbour", harbour, { icon: "anchor", color: "blue" }),
  testProject("Lantern", ["lantern", "lantern-firmware"], { icon: "lamp", color: "amber" }),
  testProject("Tidepool", ["tidepool", "tidepool-data"], { icon: "waves", color: "blue" }),
  testProject("Quilt", ["quilt"], { icon: "scissors", color: "rose" }),
  testProject("Kettle", ["kettle"], { icon: "coffee" }),
  testProject("Marble", ["marble", "marble-assets", "shared-ui"], { color: "violet" }),
  testProject("Compass", ["compass", "shared-ui"], { icon: "compass", color: "violet" }),
  testProject("Dotfiles", ["dotfiles"]),
  testProject("Notes", ["notes"]),
  testProject("Garden", ["garden-site", "garden-sensors"], { icon: "leaf", color: "green" }),
  testProject("Puzzle", ["puzzle"]),
  testProject("Woodwork", [], {
    icon: "hammer",
    folders: [{ machineId: cedar, path: "/Users/sam/Documents/Woodwork" }],
  }),
  testProject("Attic", ["attic"]),
];

const each = (folder: string, names: readonly string[]) =>
  names.map((name) => testClone(`${folder}/${name}`));

const eachInT3 = (clones: readonly Clone[]) => clones.map(({ path }) => testT3Project(path));

const birchClones = [
  ...each("/home/sam/Projects", [
    ...orchard,
    ...harbour,
    "lantern",
    "lantern-firmware",
    "quilt",
    "kettle",
    "marble",
    "marble-assets",
    "shared-ui",
    "compass",
    "dotfiles",
    "notes",
    "unsorted",
  ]),
  testClone("/home/sam/Projects/orchard-web-old", "orchard-web"),
];

const mapleClones = [
  testClone("/Users/sam/Code/orchard/frontend", "orchard-web"),
  testClone("/Users/sam/Code/orchard/backend", "orchard-api"),
  testClone("/Users/sam/Code/orchard/worker", "orchard-jobs"),
  ...each("/Users/sam/Code", [
    "harbour-app",
    "harbour-server",
    "tidepool",
    "dotfiles",
    "garden-site",
  ]),
  testClone("/Users/sam/Code/sensors", "garden-sensors"),
];

const cedarClones = [
  ...each("/Users/sam/Work", [
    "orchard-api",
    "orchard-jobs",
    "harbour-server",
    "compass",
    "shared-ui",
  ]),
  ...each("/Users/sam/Play", ["puzzle", "quilt", "dotfiles"]),
];

const willowClones = each("/home/sam/src", ["harbour-app", "harbour-maps", "kettle", "attic"]);

export const testMachines: readonly MachineWithT3[] = [
  testMachine(birch, "Birch", birchClones, [
    ...eachInT3(birchClones),
    testT3Project("/home/sam/scratch"),
  ]),
  testMachine(maple, "Maple", mapleClones, [
    testT3Project("/Users/sam/Code/orchard/frontend", {
      title: "orchard",
      addedFolders: ["/Users/sam/Code/orchard/backend"],
      icon: { _tag: "Lucide", name: "tree-deciduous", color: "green" },
    }),
    testT3Project("/Users/sam/Code/orchard/worker", { unfinished: true }),
    testT3Project("/Users/sam/Code/harbour-app", { title: "Harbour" }),
    testT3Project("/Users/sam/Code/harbour-server", {
      ownSettings: { scripts: ["Start"], defaultModel: false, newThreads: false, others: 0 },
    }),
    testT3Project("/Users/sam/Code/dotfiles"),
    testT3Project("/Users/sam/Code/garden-site", { title: "Garden", archived: true }),
  ]),
  testMachine(cedar, "Cedar", cedarClones, [
    testT3Project("/Users/sam/Work/harbour-server"),
    testT3Project("/Users/sam/Play/puzzle", { title: "Puzzle" }),
  ]),
  testMachine(willow, "Willow", willowClones, [], "Offline"),
];
