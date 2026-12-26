import { Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export const ComparedTool = Schema.Literals([...HistoryTool.literals, "t3-code"]);
export type ComparedTool = typeof ComparedTool.Type;

export const comparedToolNames = {
  ...agentNames,
  "t3-code": "T3 Code",
} satisfies Record<ComparedTool, string>;

export const compareVersionsTitle = "Compare coding agent versions";

const listFormat = new Intl.ListFormat(undefined, { type: "conjunction" });

export const listAgents = (tools: ReadonlyArray<ComparedTool>) =>
  listFormat.format(tools.map((tool) => comparedToolNames[tool]));

const toolOrder: ReadonlyArray<ComparedTool> = [
  ...new Set<ComparedTool>(["claude-code", "codex", "opencode", ...ComparedTool.literals]),
];

export interface InstalledAgent {
  readonly tool: ComparedTool;
  readonly version: string | null;
}

type Reported = Pick<Machine, "codingAgents" | "t3CodeVersion">;

export function installedAgents({
  codingAgents,
  t3CodeVersion,
}: Reported): ReadonlyArray<InstalledAgent> {
  const installed = (codingAgents ?? []).filter((program) => program._tag === "Installed");

  return toolOrder.flatMap((tool): ReadonlyArray<InstalledAgent> => {
    if (tool === "t3-code") {
      return t3CodeVersion === null ? [] : [{ tool, version: t3CodeVersion }];
    }

    return installed
      .filter((program) => program.tool === tool)
      .map(({ version }) => ({ tool, version }));
  });
}

export function missingAgents({ codingAgents }: Reported): ReadonlyArray<ComparedTool> {
  return toolOrder.filter((tool) =>
    codingAgents?.some((program) => program._tag === "NotInstalled" && program.tool === tool),
  );
}

export interface VersionGroup {
  readonly version: string | null;
  readonly machines: ReadonlyArray<Machine>;
}

export interface ComparedAgent {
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

export function compareAgents(compared: ReadonlyArray<Machine>) {
  const machines = compared.toSorted((first, second) =>
    collator.compare(machineLabel(first), machineLabel(second)),
  );

  const installations = machines.flatMap((machine) =>
    installedAgents(machine).map((agent) => ({ ...agent, machine })),
  );

  const agents = toolOrder.flatMap((tool): ReadonlyArray<ComparedAgent> => {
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
  });

  return {
    differing: agents.filter(({ groups }) => groups.length > 1),
    matching: agents.filter(({ groups }) => groups.length === 1),
    missing: toolOrder.filter(
      (tool) =>
        machines.some((machine) => missingAgents(machine).includes(tool)) &&
        !agents.some((agent) => agent.tool === tool),
    ),
    unreported: machines.filter(({ codingAgents }) => codingAgents === null),
  };
}
