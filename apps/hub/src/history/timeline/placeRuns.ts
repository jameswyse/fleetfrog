import { Array } from "effect";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

export interface FamilySession {
  readonly session: typeof SessionId.Type;
  readonly parent: typeof SessionId.Type | null;
  readonly events: number;
  readonly startedAt: number | null;
  readonly activeAt: number | null;
}

export interface PromptEvent {
  readonly session: typeof SessionId.Type;
  readonly ordinal: number;
  readonly at: number | null;
}

export interface Run {
  readonly session: typeof SessionId.Type;
  readonly from: number;
  readonly to: number;
  readonly at: number | null;
  readonly host: Run | null;
  readonly copyDelay: number;
}

type OwnRun = Omit<Run, "host" | "copyDelay">;

export function ownRuns(
  { session, events, startedAt }: Pick<FamilySession, "session" | "events" | "startedAt">,
  prompts: readonly PromptEvent[],
  copied: PromptEvent | undefined,
) {
  const from = copied ? copied.ordinal + 1 : 0;

  const opening = (copied && prompts.find(({ ordinal }) => ordinal === from)) ?? {
    ordinal: from,
    at: copied ? copied.at : startedAt,
  };

  const starts = Array.prepend(
    prompts.filter(({ ordinal }) => ordinal > from),
    opening,
  );

  return Array.map(starts, ({ ordinal, at }, index): OwnRun => ({
    session,
    from: ordinal,
    to: starts[index + 1]?.ordinal ?? events,
    at,
  }));
}

type Runs = Array.NonEmptyReadonlyArray<Run>;

type Sources = ReadonlyMap<FamilySession["session"], readonly OwnRun[]>;

function hostAt(runs: Runs, times: readonly OwnRun[], at: number | null) {
  const current = times.findLastIndex((run) => at !== null && run.at !== null && run.at <= at);
  const index = current === -1 && runs.length > 1 ? 1 : Math.max(current, 0);
  const host = runs[index] ?? runs[0];
  const recordedAt = times[index]?.at ?? host.at;

  return { host, copyDelay: host.copyDelay + ((host.at ?? 0) - (recordedAt ?? 0)) };
}

export function placeRuns(
  own: Runs,
  sources: Sources,
  subagents: readonly FamilySession[],
  asked: ReadonlyMap<string, readonly PromptEvent[]>,
  copies: ReadonlyMap<string, PromptEvent>,
) {
  const children = Map.groupBy(subagents, ({ parent }) => parent);
  const started: Run[] = [];

  const placeChildren = (
    parent: FamilySession["session"],
    hosts: Runs,
    times: readonly OwnRun[] = hosts,
  ) => {
    for (const child of children.get(parent) ?? []) {
      const runs = Array.map(
        ownRuns(child, asked.get(child.session) ?? [], copies.get(child.session)),
        (run): Run => ({ ...run, ...hostAt(hosts, times, run.at) }),
      );

      started.push(...runs);
      placeChildren(child.session, runs);
    }
  };

  for (const [session, times] of sources) {
    placeChildren(session, own, times);
  }

  return started;
}

export function copiedRuns(
  runs: readonly OwnRun[],
  latest: readonly Run[],
  match: "position" | "time",
) {
  if (match === "position") {
    return runs.map(({ from }, index) => ({ from, run: latest[index] }));
  }

  const sameTime = new Map(latest.map((run) => [run.at, run]));

  return runs.map(({ from, at }) => ({
    from,
    run: at === null ? undefined : sameTime.get(at),
  }));
}

export function promptOf(run: Run): Run {
  return run.host ? promptOf(run.host) : run;
}

export function runsWithWork(runs: readonly Run[], worked: (run: Run) => boolean) {
  const kept = new Set<Run>();

  for (const run of runs.toReversed()) {
    if (kept.has(run) || worked(run)) {
      kept.add(run);

      if (run.host) {
        kept.add(run.host);
      }
    }
  }

  return runs.filter((run) => kept.has(run));
}

export function runDuring(runs: Runs, ordinal: number) {
  const index = runs.findLastIndex(({ from }) => from <= ordinal);

  return { ...(runs[index] ?? runs[0]), index };
}

export function startedDuring<Subagent extends FamilySession>(
  { index }: ReturnType<typeof runDuring>,
  sources: Sources,
  subagents: readonly Subagent[],
) {
  const children = Map.groupBy(subagents, ({ parent }) => parent);
  const running: Subagent[] = [];

  const visit = (parent: FamilySession["session"], after: number, before: number) => {
    for (const child of children.get(parent) ?? []) {
      if ((child.activeAt ?? Infinity) >= after && (child.startedAt ?? -Infinity) < before) {
        running.push(child);
        visit(child.session, after, Infinity);
      }
    }
  };

  for (const [session, runs] of sources) {
    const after = index > 1 ? (runs[index]?.at ?? -Infinity) : -Infinity;
    const before = Math.min(...runs.slice(index + 1).map(({ at }) => at ?? Infinity));
    visit(session, after, before);
  }

  return running;
}
