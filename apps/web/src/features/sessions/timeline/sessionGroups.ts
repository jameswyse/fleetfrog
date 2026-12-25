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

export interface SessionRow {
  readonly row: GroupedSession;
  readonly level: number;
}

export interface DatedGroup extends Period {
  readonly kind: "dated";
  readonly sessions: ReadonlyArray<GroupedSession>;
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

export function joinPeriods(periods: ReadonlyArray<Period>, gap = 0) {
  const joined: Period[] = [];

  for (const period of periods.toSorted((left, right) => left.start - right.start)) {
    const latest = joined.at(-1);

    if (latest !== undefined && period.start - latest.end <= gap) {
      joined[joined.length - 1] = { ...latest, end: Math.max(latest.end, period.end) };
    } else {
      joined.push(period);
    }
  }

  return joined;
}

function workingPeriods({ working }: StartedSession) {
  const periods = working?.flatMap(({ from, to }) => {
    const start = timeOf(from);
    const end = timeOf(to);

    return start === null || end === null ? [] : [{ start, end: Math.max(start, end) }];
  });

  return periods === undefined ? null : joinPeriods(periods);
}

function promptPeriod({ startedAt, ownDuration }: PromptTotals[number]): Period | null {
  const start = timeOf(startedAt);

  return start === null || ownDuration === null ? null : { start, end: start + ownDuration };
}

export function lengthOf({ start, end }: Period) {
  return end === start ? null : end - start;
}

export function wholeFamily(
  sessions: ReadonlyArray<GroupedSession>,
): ReadonlyArray<GroupedSession> {
  return sessions.flatMap((session) => [session, ...wholeFamily(session.beneath)]);
}

function countMostAtOnce(sessions: ReadonlyArray<GroupedSession>) {
  const known = wholeFamily(sessions).flatMap(
    ({ period, working }): ReadonlyArray<Period | null> => working ?? [period],
  );

  const periods = known.flatMap((period) =>
    period === null || lengthOf(period) === null ? [] : [period],
  );

  if (periods.length < known.length) {
    return null;
  }

  let running: ReadonlyArray<number> = [];
  let most = 0;

  for (const { start, end } of periods.toSorted((left, right) => left.start - right.start)) {
    running = [...running.filter((other) => other > start), end];
    most = Math.max(most, running.length);
  }

  return most;
}

interface Family extends Period {
  readonly session: GroupedSession;
}

function datedFamily(session: GroupedSession): Family | null {
  const periods = wholeFamily([session]).flatMap(({ period }) => period ?? []);

  return periods.length === 0
    ? null
    : {
        session,
        start: Math.min(...periods.map(({ start }) => start)),
        end: Math.max(...periods.map(({ end }) => end)),
      };
}

function gather(families: ReadonlyArray<Family>) {
  const groups: Array<{ start: number; end: number; sessions: GroupedSession[] }> = [];

  for (const { session, start, end } of families.toSorted(
    (left, right) => left.start - right.start,
  )) {
    const latest = groups.at(-1);

    if (latest === undefined || start - latest.end >= quietGap) {
      groups.push({ start, end, sessions: [session] });
    } else {
      latest.sessions.push(session);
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

  const dated = sessions.flatMap((session) => datedFamily(session) ?? []);
  const undated = sessions.filter((session) => datedFamily(session) === null);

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
