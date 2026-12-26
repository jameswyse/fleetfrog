import { Function, Schema } from "effect";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type {
  CompactionStep,
  PromptSteps,
  ReplyStep,
  TimelineRun,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

export const StepName = Schema.TemplateLiteral([
  Schema.Literals(["reply", "tool", "subagent", "compaction"]),
  "-",
  Schema.Int,
]);

const decodeStepName = Schema.decodeUnknownSync(StepName);

export function ordinalOf(step: typeof StepName.Type) {
  return Number(step.slice(step.indexOf("-") + 1));
}

export function nameStep(step: typeof StepName.Type, ordinal: number): typeof StepName.Type {
  return decodeStepName(step.replace(/\d+$/, String(ordinal)));
}

export const RowPlace = Schema.Struct({ session: SessionId, step: StepName });
export type RowPlace = typeof RowPlace.Type;

interface SubagentItem {
  readonly kind: "subagent";
  readonly run: TimelineRun;
}

export interface TimelineRow {
  readonly key: string;
  readonly number: number;
  readonly place: RowPlace;
  readonly level: number;
  readonly within: TimelineRow | null;
  readonly start: number | null;
  readonly end: number | null;
  readonly item: ReplyStep | ToolStep | CompactionStep | SubagentItem;
}

export function rowKey({ session, step }: RowPlace) {
  return `${session}/${step}`;
}

function subagentPlace({ session, ordinal }: TimelineRun) {
  return { session, step: `subagent-${ordinal}` } satisfies RowPlace;
}

function stepPlace(
  session: TimelineRun["session"],
  { kind, ordinal }: TimelineRun["steps"][number],
) {
  return { session, step: `${kind}-${ordinal}` } satisfies RowPlace;
}

function byStart(left: TimelineRun, right: TimelineRun) {
  return (left.start ?? Infinity) - (right.start ?? Infinity) || left.ordinal - right.ordinal;
}

function hasLength({ start, end }: Pick<TimelineRow, "start" | "end">) {
  return start !== end;
}

const timelineRows = Function.memoize(({ runs }: PromptSteps) => {
  const subagents = Map.groupBy(runs, ({ parent }) => parent);
  const rows: TimelineRow[] = [];

  const add = (run: TimelineRun, within: TimelineRow | null) => {
    const level = (within?.level ?? 0) + 1;
    const timed = hasLength(run);
    const waiting = (subagents.get(runs.indexOf(run)) ?? []).toSorted(byStart);

    const addSubagent = (subagent: TimelineRun) => {
      const place = subagentPlace(subagent);
      const { start } = subagent;
      const end = hasLength(subagent) ? subagent.end : null;

      const row = {
        key: rowKey(place),
        number: rows.length + 1,
        place,
        level,
        within,
        start,
        end,
        item: { kind: "subagent", run: subagent },
      } satisfies TimelineRow;

      rows.push(row);
      add(subagent, row);
    };

    for (const step of run.steps) {
      const { start } = step;
      const end = timed ? step.end : null;

      const later = waiting.findIndex(
        (subagent) => (subagent.start ?? Infinity) >= (start ?? -Infinity),
      );

      for (const subagent of waiting.splice(0, later === -1 ? waiting.length : later)) {
        addSubagent(subagent);
      }

      const place = stepPlace(run.session, step);
      rows.push({
        key: rowKey(place),
        number: rows.length + 1,
        place,
        level,
        within,
        start,
        end,
        item: step,
      });
    }

    for (const subagent of waiting) {
      addSubagent(subagent);
    }
  };

  add(runs[0], null);

  return rows;
});

function ancestors(row: TimelineRow | undefined) {
  const found: TimelineRow[] = [];

  for (let outer = row?.within; outer; outer = outer.within) {
    found.push(outer);
  }

  return found;
}

export function isWithin(row: TimelineRow, key: string) {
  return ancestors(row).some((ancestor) => ancestor.key === key);
}

export function openedRows(
  steps: PromptSteps,
  opened: ReadonlyArray<string>,
  selected: RowPlace | null,
) {
  const all = timelineRows(steps);
  const chosen = selected ? all.find(({ key }) => key === rowKey(selected)) : undefined;
  const open = new Set([...opened, ...ancestors(chosen).map(({ key }) => key)]);

  return { open, rows: all.filter((row) => ancestors(row).every(({ key }) => open.has(key))) };
}
