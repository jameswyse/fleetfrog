import { Schema } from "effect";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type {
  PromptSteps,
  ReplyStep,
  TimelineRun,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

export const StepName = Schema.TemplateLiteral([
  Schema.Literals(["reply", "tool", "subagent"]),
  "-",
  Schema.Int,
]);

export function ordinalOf(step: typeof StepName.Type) {
  return Number(step.slice(step.indexOf("-") + 1));
}

export const RowPlace = Schema.Struct({ session: SessionId, step: StepName });
export type RowPlace = typeof RowPlace.Type;

interface SubagentItem {
  readonly kind: "subagent";
  readonly run: TimelineRun;
  readonly open: boolean;
}

export interface TimelineRow {
  readonly key: string;
  readonly place: RowPlace;
  readonly level: number;
  readonly within: TimelineRow | null;
  readonly start: number | null;
  readonly end: number | null;
  readonly item: ReplyStep | ToolStep | SubagentItem;
}

export function rowKey({ session, step }: RowPlace) {
  return `${session}/${step}`;
}

function subagentPlace({ session, ordinal }: TimelineRun): RowPlace {
  return { session, step: `subagent-${ordinal}` };
}

function stepPlace(session: TimelineRun["session"], { kind, ordinal }: ReplyStep | ToolStep) {
  return { session, step: `${kind}-${ordinal}` } satisfies RowPlace;
}

function byStart(left: TimelineRun, right: TimelineRun) {
  return (left.start ?? Infinity) - (right.start ?? Infinity) || left.ordinal - right.ordinal;
}

function runsAround(runs: PromptSteps["runs"], selected: RowPlace | null) {
  const around = new Set<TimelineRun>();

  if (selected === null) {
    return around;
  }

  const own = runs.filter(({ session }) => session === selected.session);
  const subagent = own.find((run) => subagentPlace(run).step === selected.step);

  let run = subagent
    ? runs[subagent.parent ?? 0]
    : own.find(({ session, steps }) =>
        steps.some((step) => stepPlace(session, step).step === selected.step),
      );

  while (run) {
    around.add(run);
    run = run.parent === null ? undefined : runs[run.parent];
  }

  return around;
}

export function timelineRows(
  { runs }: PromptSteps,
  opened: ReadonlyArray<string>,
  selected: RowPlace | null,
) {
  const revealed = runsAround(runs, selected);
  const subagents = Map.groupBy(runs, ({ parent }) => parent);
  const rows: TimelineRow[] = [];

  const add = (run: TimelineRun, within: TimelineRow | null) => {
    const level = (within?.level ?? 0) + 1;
    const waiting = (subagents.get(runs.indexOf(run)) ?? []).toSorted(byStart);

    const addSubagent = (subagent: TimelineRun) => {
      const place = subagentPlace(subagent);
      const key = rowKey(place);
      const open = opened.includes(key) || revealed.has(subagent);
      const { start, end } = subagent;
      const item: SubagentItem = { kind: "subagent", run: subagent, open };
      const row = { key, place, level, within, start, end, item };
      rows.push(row);

      if (open) {
        add(subagent, row);
      }
    };

    for (const step of run.steps) {
      const { start, end } = step;

      const later = waiting.findIndex(
        (subagent) => (subagent.start ?? Infinity) >= (start ?? -Infinity),
      );

      for (const subagent of waiting.splice(0, later === -1 ? waiting.length : later)) {
        addSubagent(subagent);
      }

      const place = stepPlace(run.session, step);
      rows.push({ key: rowKey(place), place, level, within, start, end, item: step });
    }

    for (const subagent of waiting) {
      addSubagent(subagent);
    }
  };

  add(runs[0], null);

  return rows;
}

export function isWithin(row: TimelineRow, key: string): boolean {
  return row.within !== null && (row.within.key === key || isWithin(row.within, key));
}
