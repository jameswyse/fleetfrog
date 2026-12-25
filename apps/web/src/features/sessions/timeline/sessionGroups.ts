import { instant } from "../sessionsView.ts";
import { covered } from "./timeSplit.ts";

import type { PromptTotals, StartedTotals } from "@fleetfrog/protocol/domain/history";

const quietGap = 5 * 60_000;

type StartedSession = StartedTotals[number];

export interface Period {
  readonly start: number;
  readonly end: number;
}

export interface GroupedSession {
  readonly session: StartedSession;
  readonly period: Period | null;
  readonly working: ReadonlyArray<Period> | null;
  readonly beneath: ReadonlyArray<GroupedSession>;
}

interface DatedSession extends GroupedSession {
  readonly period: Period;
}

export interface SessionRow {
  readonly row: GroupedSession;
  readonly level: number;
}

export interface DatedGroup extends Period {
  readonly kind: "dated";
  readonly sessions: ReadonlyArray<DatedSession>;
  readonly mostAtOnce: number | null;
  readonly working: ReadonlyArray<Period>;
  readonly worked: number | null;
}

interface UndatedGroup {
  readonly kind: "undated";
  readonly sessions: ReadonlyArray<GroupedSession>;
}

export type SessionGroup = DatedGroup | UndatedGroup;

function timeOf(at: string | null) {
  return instant(at)?.epochMilliseconds ?? null;
}

function sessionPeriod({ startedAt, activeAt }: StartedSession): Period | null {
  const start = timeOf(startedAt);
  const end = timeOf(activeAt);

  return start === null || end === null ? null : { start, end: Math.max(start, end) };
}

function workingPeriods({ working }: StartedSession) {
  const periods = working?.flatMap(({ from, to }) => {
    const start = timeOf(from);
    const end = timeOf(to);

    return start === null || end === null ? [] : [{ start, end: Math.max(start, end) }];
  });

  return periods ?? null;
}

function promptPeriod({ startedAt, ownDuration }: PromptTotals[number]): Period | null {
  const start = timeOf(startedAt);

  return start === null || ownDuration === null ? null : { start, end: start + ownDuration };
}

export function lengthOf({ start, end }: Period) {
  return end === start ? null : end - start;
}

function countMostAtOnce(sessions: ReadonlyArray<DatedSession>) {
  const periods = sessions
    .flatMap(({ period, working }) => working ?? [period])
    .toSorted((left, right) => left.start - right.start);

  if (periods.some((period) => lengthOf(period) === null)) {
    return null;
  }

  let running: ReadonlyArray<number> = [];
  let most = 0;

  for (const { start, end } of periods) {
    running = [...running.filter((other) => other > start), end];
    most = Math.max(most, running.length);
  }

  return most;
}

function familyPeriods({ period, beneath }: GroupedSession): ReadonlyArray<Period> {
  return [...(period === null ? [] : [period]), ...beneath.flatMap(familyPeriods)];
}

function gather(sessions: ReadonlyArray<DatedSession>) {
  const groups: Array<{ start: number; end: number; sessions: DatedSession[] }> = [];

  for (const session of sessions) {
    const family = familyPeriods(session);
    const start = Math.min(...family.map((period) => period.start));
    const end = Math.max(...family.map((period) => period.end));
    const latest = groups.at(-1);

    if (latest === undefined || start - latest.end >= quietGap) {
      groups.push({ start, end, sessions: [session] });
    } else {
      latest.sessions.push(session);
      latest.start = Math.min(latest.start, start);
      latest.end = Math.max(latest.end, end);
    }
  }

  return groups;
}

export function sessionRows(
  sessions: ReadonlyArray<GroupedSession>,
  isOpen: (session: GroupedSession) => boolean,
  level = 1,
): ReadonlyArray<SessionRow> {
  return sessions.flatMap((row) => [
    { row, level },
    ...(isOpen(row) ? sessionRows(row.beneath, isOpen, level + 1) : []),
  ]);
}

export function sessionGroups(
  started: StartedTotals,
  prompts: PromptTotals,
): ReadonlyArray<SessionGroup> {
  const periods = prompts.filter(({ ownDuration }) => ownDuration !== 0).map(promptPeriod);
  const everyPeriodKnown = periods.every((period) => period !== null);

  const startedBy = Map.groupBy(started, (session) => session.startedBy);

  const sessionsOf = (starter: StartedSession["startedBy"]): ReadonlyArray<GroupedSession> =>
    (startedBy.get(starter) ?? []).map((session) => ({
      session,
      period: sessionPeriod(session),
      working: workingPeriods(session),
      beneath: sessionsOf(session.session),
    }));

  const sessions = sessionsOf(null);

  const dated = sessions.flatMap(({ period, ...session }) =>
    period === null ? [] : [{ ...session, period }],
  );

  const undated = sessions.filter(({ period }) => period === null);

  const groups = gather(dated).map(({ start, end, sessions: gathered }): DatedGroup => {
    const working = periods.flatMap((period) =>
      period === null || period.end <= start || period.start >= end
        ? []
        : [{ start: Math.max(period.start, start), end: Math.min(period.end, end) }],
    );

    return {
      kind: "dated",
      start,
      end,
      sessions: gathered,
      mostAtOnce: countMostAtOnce(gathered),
      working,
      worked: everyPeriodKnown && lengthOf({ start, end }) !== null ? covered(working) : null,
    };
  });

  return undated.length === 0 ? groups : [...groups, { kind: "undated", sessions: undated }];
}
