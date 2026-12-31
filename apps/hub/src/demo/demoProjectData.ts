import type { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ReferenceTarget } from "@fleetfrog/protocol/projects";

import type { DemoMachineKey } from "./demoFleetData.ts";

interface DemoProjectFolder {
  readonly machine: DemoMachineKey;
  readonly path: string;
  readonly label: string;
  readonly purpose: string;
}

interface DemoProjectReference {
  readonly target: ReferenceTarget;
  readonly label: string;
  readonly purpose: string;
  readonly environment?: string;
}

export interface DemoProject {
  readonly name: string;
  readonly icon: string;
  readonly repositories: ReadonlyArray<{ readonly key: string; readonly purpose: string }>;
  readonly references: ReadonlyArray<DemoProjectReference>;
  readonly folders?: ReadonlyArray<DemoProjectFolder>;
}

interface DemoProjectGroup extends Pick<DirectoryGroup, "name" | "color" | "icon"> {
  readonly projects: ReadonlyArray<DemoProject>;
}

const jiraSite = "jira.lilypad.example";

export const demoProjectGroups: ReadonlyArray<DemoProjectGroup> = [
  {
    name: "Work",
    color: "blue",
    icon: "briefcase",
    projects: [
      {
        name: "Lilypad",
        icon: "store",
        repositories: [
          { key: "lilypad-api", purpose: "API" },
          { key: "lilypad-web", purpose: "Web app" },
          { key: "lilypad-mobile", purpose: "Mobile app" },
          { key: "design-system", purpose: "Components and tokens" },
        ],
        references: [
          {
            target: { _tag: "JiraProject", site: jiraSite, key: "LILY" },
            label: "Lilypad",
            purpose: "Product issues",
          },
          {
            target: { _tag: "SentryProject", organization: "lilypad-hq", projectId: "4501" },
            label: "lilypad-api",
            purpose: "API errors",
            environment: "Production",
          },
        ],
      },
      {
        name: "Lilypad platform",
        icon: "server",
        repositories: [
          { key: "terraform-modules", purpose: "Infrastructure" },
          { key: "ops-runbooks", purpose: "Runbooks" },
        ],
        references: [
          {
            target: { _tag: "JiraProject", site: jiraSite, key: "OPS" },
            label: "Platform",
            purpose: "Infrastructure issues",
          },
          {
            target: { _tag: "AwsAccount", accountId: "000000000000", region: "ap-southeast-2" },
            label: "lilypad-staging",
            purpose: "Trying changes before production",
            environment: "Staging",
          },
        ],
      },
    ],
  },
  {
    name: "Personal",
    color: "teal",
    icon: "house",
    projects: [
      {
        name: "FleetFrog",
        icon: "rocket",
        repositories: [{ key: "fleetfrog", purpose: "" }],
        references: [],
      },
      {
        name: "Homelab",
        icon: "hard-drive",
        repositories: [
          { key: "homelab", purpose: "Stacks and notes" },
          { key: "home-assistant", purpose: "Reading the source" },
        ],
        references: [],
        folders: [
          {
            machine: "macbook",
            path: "/Users/kit/Documents/Homelab",
            label: "Wiring and warranties",
            purpose: "Diagrams, receipts and manuals",
          },
        ],
      },
      {
        name: "Recipe Box",
        icon: "book-open",
        repositories: [{ key: "recipe-box", purpose: "" }],
        references: [],
      },
      {
        name: "Blog",
        icon: "pen-line",
        repositories: [{ key: "blog", purpose: "" }],
        references: [],
      },
    ],
  },
];
