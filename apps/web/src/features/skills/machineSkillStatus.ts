import { plural } from "#/ui/plural.ts";
import { supportsPermission } from "@fleetfrog/protocol/domain/agentFeature";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type {
  InstalledState,
  MachineSkills,
  OwnedMachineSkills,
} from "@fleetfrog/protocol/skills/installedSkills";
import type { ItemName, SkillVersion } from "@fleetfrog/protocol/skills/skillSet";

export const problemKinds = ["Failed", "Clash", "Edited"] as const;
export type ProblemKind = (typeof problemKinds)[number];

export type MachineSkillStatusName =
  | ProblemKind
  | "NotSyncing"
  | "Offline"
  | "Waiting"
  | "UpToDate";

export interface ItemLines {
  readonly name: ItemName;
  readonly lines: readonly string[];
}

export interface MachineSkillStatus {
  readonly status: MachineSkillStatusName;
  readonly needsAttention: boolean;
  readonly canAllow: boolean;
  readonly installed: number | null;
  readonly detail: string;
  readonly problems: Readonly<Record<ProblemKind, readonly ItemLines[]>>;
  readonly restInstalled: boolean;
  readonly extras: readonly ItemLines[];
  readonly unlinked: readonly ItemLines[];
  readonly overrides: readonly string[];
}

function problemIn(
  state: InstalledState,
): { readonly kind: ProblemKind; readonly lines: readonly string[] } | null {
  switch (state._tag) {
    case "Installed":
      return null;
    case "Edited":
      return { kind: "Edited", lines: state.files };
    case "InTheWay":
      return { kind: "Clash", lines: state.paths };
    case "Failed":
      return { kind: "Failed", lines: [state.message] };

    default: {
      const _exhaustive: never = state;

      return _exhaustive;
    }
  }
}

const onlyOr = (lines: readonly string[], noun: string) => {
  const [first] = lines;

  return lines.length === 1 && first !== undefined ? first : plural(lines.length, noun);
};

const lineSummaries = {
  Failed: ({ lines }) => lines.join(" "),
  Clash: ({ lines }) =>
    lines.length === 1 ? "Path in the way" : `${plural(lines.length, "path")} in the way`,
  Edited: ({ lines }) => onlyOr(lines, "file"),
} satisfies Record<ProblemKind, (item: ItemLines) => string>;

function summarizeProblem(kind: ProblemKind, [first, ...others]: readonly ItemLines[]) {
  if (first === undefined) {
    return "";
  }

  return others.length === 0
    ? `${first.name} · ${lineSummaries[kind](first)}`
    : `${first.name} and ${others.length} more`;
}

export function ownMachines<M extends Pick<Machine, "id">>(
  machines: readonly M[],
  owned: Pick<OwnedMachineSkills, "machines">,
) {
  const ids = new Set(owned.machines);

  return machines.filter(({ id }) => ids.has(id));
}

const installedVersion = ({ version, items }: MachineSkills["report"]) =>
  items.length > 0 && items.every(({ state }) => state._tag === "Failed") ? null : version;

const withLines = (items: readonly ItemLines[]) => items.filter(({ lines }) => lines.length > 0);

export function machineSkillStatus(
  machine: Pick<Machine, "allowsSkills" | "connection" | "info">,
  reported: MachineSkills | undefined,
  published: Pick<SkillVersion, "number" | "checksum">,
): MachineSkillStatus {
  const allowed = machine.allowsSkills === true;
  const canAllow = supportsPermission(machine, "skills");
  const report = reported?.report;

  const current =
    allowed && report?.version === published.number && report.checksum === published.checksum
      ? report
      : null;

  const items = current?.items ?? [];

  const itemsWith = (kind: ProblemKind) =>
    items.flatMap(({ name, state }) => {
      const problem = problemIn(state);

      return problem?.kind === kind ? [{ name, lines: problem.lines }] : [];
    });

  const problems = {
    Failed: itemsWith("Failed"),
    Clash: itemsWith("Clash"),
    Edited: itemsWith("Edited"),
  };

  const worst = problemKinds.find((kind) => problems[kind].length > 0);

  const statusAndDetail = (): readonly [MachineSkillStatusName, string] => {
    if (!allowed) {
      return ["NotSyncing", canAllow ? "Skills permission off" : "Not available on this machine"];
    }

    if (current === null) {
      return machine.connection._tag === "Offline"
        ? ["Offline", `Installs v${published.number} on reconnect`]
        : ["Waiting", `Installing v${published.number}`];
    }

    if (worst === undefined) {
      return ["UpToDate", "All files installed"];
    }

    return [
      machine.connection._tag === "Offline" ? "Offline" : worst,
      summarizeProblem(worst, problems[worst]),
    ];
  };

  const [status, detail] = statusAndDetail();

  return {
    status,
    needsAttention: status !== "UpToDate",
    canAllow,
    installed: report ? installedVersion(report) : null,
    detail,
    problems,
    restInstalled: items.some(({ state }) => state._tag === "Installed"),
    extras: withLines(items.map(({ name, extras }) => ({ name, lines: extras }))),
    unlinked: withLines(items.map(({ name, unlinked }) => ({ name, lines: unlinked }))),
    overrides: current?.overrides ?? [],
  };
}
