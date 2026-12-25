import { Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { DateTime } from "effect";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SessionVersion } from "@fleetfrog/protocol/domain/sessionVersion";

export const ComparedTool = Schema.Literals([...HistoryTool.literals, "t3-code"]);
export type ComparedTool = typeof ComparedTool.Type;

export const comparedToolNames = {
  ...agentNames,
  "t3-code": "T3 Code",
} satisfies Record<ComparedTool, string>;

const toolOrder: ReadonlyArray<ComparedTool> = [
  "claude-code",
  "codex",
  "opencode",
  "pi",
  "grok-build",
  "deepseek",
  "t3-code",
];

export interface ToolVersion {
  readonly tool: ComparedTool;
  readonly version: string;
  readonly seenAt: DateTime.Utc | null;
}

export function toolVersions(
  { id, features, t3CodeVersion }: Machine,
  sessionVersions: ReadonlyArray<SessionVersion>,
): ReadonlyArray<ToolVersion> {
  return toolOrder.flatMap((tool): ReadonlyArray<ToolVersion> => {
    if (tool === "t3-code") {
      return t3CodeVersion === null ? [] : [{ tool, version: t3CodeVersion, seenAt: null }];
    }

    const seen = sessionVersions.find(
      (known) => features.sessions && known.machine === id && known.tool === tool,
    );

    return seen === undefined ? [] : [{ tool, version: seen.version, seenAt: seen.seenAt }];
  });
}

interface VersionedMachine {
  readonly machine: Machine;
  readonly name: string;
  readonly seenAt: DateTime.Utc | null;
}

export interface VersionGroup {
  readonly version: string | null;
  readonly machines: ReadonlyArray<VersionedMachine>;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function newestFirst({ version: first }: VersionGroup, { version: second }: VersionGroup) {
  if (first === null || second === null) {
    return Number(first === null) - Number(second === null);
  }

  return collator.compare(second, first);
}

export function comparableMachines(machines: ReadonlyArray<Machine>) {
  return machines.filter(
    ({ features, t3CodeVersion }) => features.sessions || t3CodeVersion !== null,
  );
}

export function compareVersions(
  machines: ReadonlyArray<Machine>,
  sessionVersions: ReadonlyArray<SessionVersion>,
) {
  const known = comparableMachines(machines).map((machine) => ({
    machine,
    name: machineLabel(machine),
    versions: toolVersions(machine, sessionVersions),
  }));

  return {
    tools: toolOrder.filter((tool) =>
      known.some(({ versions }) => versions.some((version) => version.tool === tool)),
    ),
    groupsOf: (tool: ComparedTool) => {
      const compared = known
        .map(({ versions, ...machine }) => ({
          ...machine,
          seen: versions.find((version) => version.tool === tool),
        }))
        .toSorted((first, second) => collator.compare(first.name, second.name));

      return [...Map.groupBy(compared, ({ seen }) => seen?.version ?? null)]
        .map(([version, members]) => ({
          version,
          machines: members.map(({ machine, name, seen }) => ({
            machine,
            name,
            seenAt: seen?.seenAt ?? null,
          })),
        }))
        .toSorted(newestFirst);
    },
  };
}
