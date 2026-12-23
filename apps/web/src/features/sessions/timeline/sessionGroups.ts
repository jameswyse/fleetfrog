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
}

interface DatedSession extends GroupedSession {
  readonly period: Period;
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

function promptPeriod({ startedAt, ownDuration }: PromptTotals[number]): Period | null {
  const start = timeOf(startedAt);

  return start === null || ownDuration === null ? null : { start, end: start + ownDuration };
}

export function lengthOf({ start, end }: Period) {
  return end === start ? null : end - start;
}

function countMostAtOnce(sessions: ReadonlyArray<DatedSession>) {
  if (sessions.some(({ period }) => lengthOf(period) === null)) {
    return null;
  }

  let running: ReadonlyArray<number> = [];
  let most = 0;

  for (const {
    period: { start, end },
  } of sessions) {
    running = [...running.filter((other) => other > start), end];
    most = Math.max(most, running.length);
  }

  return most;
}

function gather(sessions: ReadonlyArray<DatedSession>) {
  const groups: Array<{ start: number; end: number; sessions: DatedSession[] }> = [];

  for (const session of sessions) {
    const { start, end } = session.period;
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

export function sessionGroups(
  started: StartedTotals,
  prompts: PromptTotals,
): ReadonlyArray<SessionGroup> {
  const periods = prompts.filter(({ ownDuration }) => ownDuration !== 0).map(promptPeriod);
  const everyPeriodKnown = periods.every((period) => period !== null);

  const sessions = started.map((session) => ({ session, period: sessionPeriod(session) }));

  const dated = sessions.flatMap(({ session, period }) =>
    period === null ? [] : [{ session, period }],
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
