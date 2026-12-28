import { sandboxProviderNames } from "@fleetfrog/protocol/domain/sandbox";

import { withBuiltInGroup } from "../groups/builtInGroup.ts";
import { ungrouped, type GroupChoice } from "../overview/overviewSections.ts";

import type {
  CloudSandboxesStatus,
  ConnectedSandboxProvider,
  NotAwakeSandbox,
  SandboxReading,
  SandboxProvider,
} from "@fleetfrog/protocol/domain/sandbox";

import type { BuiltInGroup } from "../groups/builtInGroup.ts";
import type { Group } from "../groups/groupCommands.ts";
import type { FleetSection } from "./fleetView.ts";

type Before = CloudSandboxesStatus["before"];

export const sandboxGroup: Group = {
  id: "b0a7b0a7-0000-4000-8000-000000000000",
  name: "Cloud sandboxes",
  color: "violet",
  icon: "box",
};

export function splitArrangement(groupIds: ReadonlyArray<string>) {
  const index = groupIds.indexOf(sandboxGroup.id);

  return index === -1
    ? { machineGroupIds: groupIds, sandboxes: null }
    : {
        machineGroupIds: groupIds.toSpliced(index, 1),
        sandboxes: { before: groupIds[index + 1] ?? null },
      };
}

function indexAmong(
  shown: ReadonlyArray<string | null>,
  groups: ReadonlyArray<Group>,
  before: Before,
) {
  const arranged = withBuiltInGroup(groups, { group: sandboxGroup, before }).map(({ id }) => id);
  const later = arranged.slice(arranged.indexOf(sandboxGroup.id) + 1);

  const index =
    later.length === 0
      ? -1
      : shown.findIndex((id) => id !== null && (id === ungrouped || later.includes(id)));

  return index === -1 ? shown.length : index;
}

export const sandboxesIndex = (
  sections: ReadonlyArray<FleetSection>,
  groups: ReadonlyArray<Group>,
  before: Before,
) =>
  indexAmong(
    sections.map(({ group }) => group?.id ?? ungrouped),
    groups,
    before,
  );

export function choicesWithSandboxes(
  choices: ReadonlyArray<GroupChoice>,
  {
    groups,
    before,
    machines,
    awake,
  }: {
    readonly groups: ReadonlyArray<Group>;
    readonly before: Before;
    readonly machines: number;
    readonly awake: number | null;
  },
): ReadonlyArray<GroupChoice> {
  const others =
    choices.length > 0
      ? choices
      : [
          { selection: null, label: "All", count: machines },
          { selection: ungrouped, label: "Machines", count: machines },
        ];

  const index = indexAmong(
    others.map(({ selection }) => selection),
    groups,
    before,
  );

  return others.toSpliced(index, 0, {
    selection: sandboxGroup.id,
    label: sandboxGroup.name,
    count: awake,
  });
}

export interface Listed<Sandbox> {
  readonly from: ConnectedSandboxProvider;
  readonly sandbox: Sandbox;
}

export function listSandboxes({ connected, jobs = [] }: CloudSandboxesStatus, search = "") {
  const words = search.trim().toLowerCase();

  const listed = <Sandbox extends { readonly name: string; readonly createdBy?: string }>(
    pick: (reading: SandboxReading) => ReadonlyArray<Sandbox>,
  ): ReadonlyArray<Listed<Sandbox>> =>
    connected.flatMap((from) =>
      (from.reading === null ? [] : pick(from.reading)).flatMap((sandbox) =>
        sandbox.name.toLowerCase().includes(words) ||
        sandbox.createdBy?.toLowerCase().includes(words)
          ? [{ from, sandbox }]
          : [],
      ),
    );

  const awake = listed((reading) => reading.awake);
  const notAwake = listed((reading) => reading.notAwake);
  const ended = listed((reading) => reading.ended);

  const running = jobs
    .filter(({ job, workflow, label, repository, branch }) =>
      [job, workflow, label, repository, branch].some((text) =>
        text?.toLowerCase().includes(words),
      ),
    )
    .map((job) => ({ job }));

  return {
    awake,
    running,
    notAwake,
    ended,
    total: awake.length + notAwake.length + ended.length + running.length,
  };
}

export const isActive = (status: CloudSandboxesStatus) =>
  (status.jobs?.length ?? 0) > 0 ||
  status.actionsCost !== undefined ||
  status.connected.some(({ reading, failure }) => reading !== null || failure !== null);

const emptyAnswers = {
  boat: "No Boat sandboxes are awake or have ended in the last 24 hours.",
  exeDev: "exe.dev returned no VMs.",
  fly: "Fly.io returned no Sprites.",
} satisfies Record<SandboxProvider, string>;

export const hasSandboxes = ({ awake, notAwake, ended }: SandboxReading) =>
  awake.length + notAwake.length + ended.length > 0;

export function sandboxNotice({ provider, reading, failure }: ConnectedSandboxProvider) {
  if (failure !== null) {
    return `The hub can't read ${sandboxProviderNames[provider]}.`;
  }

  if (reading === null) {
    return `Reading ${sandboxProviderNames[provider]}…`;
  }

  return hasSandboxes(reading) ? null : emptyAnswers[provider];
}

export const describeSandboxStatus = (status: CloudSandboxesStatus | null) =>
  (status?.connected ?? []).map(sandboxNotice).filter(Boolean).join(" ");

export const describeAwake = (awake: number) => (awake === 0 ? "None awake" : `${awake} awake`);

const providerList = new Intl.ListFormat("en-AU", { type: "conjunction" });

export function awakeCount(status: CloudSandboxesStatus) {
  const { awake, running } = listSandboxes(status);

  return status.connected.length === 0 && running.length === 0
    ? null
    : awake.length + running.length;
}

export function describeSandboxGroup(status: CloudSandboxesStatus): BuiltInGroup {
  const count = awakeCount(status);

  return {
    group: sandboxGroup,
    before: status.before,
    count: count === null ? "GitHub Actions" : describeAwake(count),
    source: `From ${providerList.format([
      ...status.connected.map(({ provider }) => sandboxProviderNames[provider]),
      ...(status.actionsCost || status.jobs?.length ? ["GitHub"] : []),
    ])}`,
  };
}

export const stateWords = (state: string) => state.replaceAll("_", " ").toLowerCase();

const inactiveStates = new Set(["asleep", "paused", "stopped", "suspended"]);

export const isInactive = ({ state }: NotAwakeSandbox) => inactiveStates.has(stateWords(state));

export function describeNonRunningSandboxes(
  notAwake: ReadonlyArray<NotAwakeSandbox>,
  ended: number,
  endedWindow: "current" | "lastRead" = "current",
) {
  const states = Map.groupBy(notAwake, ({ state }) => stateWords(state));

  return [
    ...[...states].map(([state, sandboxes]) => `${sandboxes.length} ${state}`),
    ...(ended > 0
      ? [
          endedWindow === "lastRead"
            ? `${ended} ended as of last read`
            : `${ended} ended in the last 24 hours`,
        ]
      : []),
  ].join(", ");
}

export function describeSandboxReading({ awake, notAwake, ended }: SandboxReading) {
  const other = describeNonRunningSandboxes(notAwake, ended.length);

  return [describeAwake(awake.length), other].filter(Boolean).join(", ");
}
