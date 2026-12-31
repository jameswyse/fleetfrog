import { agentNames } from "#/ui/agentNames.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const developerTools = ["nodejs", "pnpm", "git", "docker"] as const;
type Agent = HistoryTool | "t3-code";
type ComparedTool = Agent | (typeof developerTools)[number];

export const comparedToolNames = {
  ...agentNames,
  "t3-code": "T3 Code",
  nodejs: "Node.js",
  pnpm: "pnpm",
  git: "Git",
  docker: "Docker",
} satisfies Record<ComparedTool, string>;

const listFormat = new Intl.ListFormat(undefined, { type: "conjunction" });

export const listAgents = (tools: ReadonlyArray<ComparedTool>) =>
  listFormat.format(tools.map((tool) => comparedToolNames[tool]));

const agentOrder: ReadonlyArray<Agent> = [
  ...new Set<Agent>(["claude-code", "codex", "opencode", ...HistoryTool.literals, "t3-code"]),
];

export interface Installation {
  readonly tool: ComparedTool;
  readonly version: string | null;
}

type Reported = Pick<Machine, "codingAgents" | "t3CodeVersion">;

export function installedAgents({
  codingAgents,
  t3CodeVersion,
}: Reported): ReadonlyArray<Installation> {
  const installed = (codingAgents ?? []).filter((program) => program._tag === "Installed");

  return agentOrder.flatMap((tool): ReadonlyArray<Installation> => {
    if (tool === "t3-code") {
      return t3CodeVersion === null ? [] : [{ tool, version: t3CodeVersion }];
    }

    return installed
      .filter((program) => program.tool === tool)
      .map(({ version }) => ({ tool, version }));
  });
}

export function missingAgents({ codingAgents }: Reported): ReadonlyArray<ComparedTool> {
  return agentOrder.filter((tool) =>
    codingAgents?.some((program) => program._tag === "NotInstalled" && program.tool === tool),
  );
}

function installedTools(machine: Machine): ReadonlyArray<Installation> {
  const versions = machine.info.system?.versions;

  return [
    ...(supports(machine, "sessions") ? installedAgents(machine) : []),
    ...developerTools.flatMap((tool) => {
      const version = versions?.[tool];

      return version === null || version === undefined ? [] : [{ tool, version }];
    }),
  ];
}

export interface VersionGroup {
  readonly version: string | null;
  readonly machines: ReadonlyArray<Machine>;
}

export interface ToolComparison {
  readonly tool: ComparedTool;
  readonly groups: ReadonlyArray<VersionGroup>;
  readonly behind: number;
}

const collator = new Intl.Collator("en", { numeric: true });

function splitPrerelease(version: string) {
  const [numbers = "", ...prerelease] = version.split("-");

  return { numbers, prerelease: prerelease.join("-") };
}

export function newestVersionFirst(first: string, second: string) {
  const left = splitPrerelease(first);
  const right = splitPrerelease(second);

  return (
    collator.compare(right.numbers, left.numbers) ||
    Number(left.prerelease !== "") - Number(right.prerelease !== "") ||
    collator.compare(right.prerelease, left.prerelease)
  );
}

function newestFirst({ version: first }: VersionGroup, { version: second }: VersionGroup) {
  return first === null || second === null
    ? Number(first === null) - Number(second === null)
    : newestVersionFirst(first, second);
}

export function compareTools(compared: ReadonlyArray<Machine>) {
  const machines = compared.toSorted((first, second) =>
    collator.compare(machineLabel(first), machineLabel(second)),
  );

  const reporting = machines.filter((machine) => supports(machine, "sessions"));

  const installations = machines.flatMap((machine) =>
    installedTools(machine).map((installation) => ({ ...installation, machine })),
  );

  const tools = [...agentOrder, ...developerTools].flatMap(
    (tool): ReadonlyArray<ToolComparison> => {
      const groups = [
        ...Map.groupBy(
          installations.filter((installation) => installation.tool === tool),
          ({ version }) => version,
        ),
      ]
        .map(([version, members]) => ({ version, machines: members.map(({ machine }) => machine) }))
        .toSorted(newestFirst);

      const older = groups.slice(1).filter(({ version }) => version !== null);

      return groups.length === 0
        ? []
        : [{ tool, groups, behind: older.reduce((sum, group) => sum + group.machines.length, 0) }];
    },
  );

  return {
    differing: tools.filter(({ groups }) => groups.length > 1),
    matching: tools.filter(({ groups }) => groups.length === 1),
    missing: agentOrder.filter(
      (tool) =>
        reporting.some((machine) => missingAgents(machine).includes(tool)) &&
        !tools.some((comparison) => comparison.tool === tool),
    ),
    unreported: reporting.filter((machine) => machine.codingAgents === null),
  };
}
