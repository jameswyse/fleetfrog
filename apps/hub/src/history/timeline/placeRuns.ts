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
}

type OwnRun = Omit<Run, "host">;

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

function runAt(runs: Runs, at: number | null) {
  const current = runs.findLast((run) => at !== null && run.at !== null && run.at <= at);

  return current ?? runs[1] ?? runs[0];
}

export function placeRuns(
  root: FamilySession,
  subagents: readonly FamilySession[],
  prompts: readonly PromptEvent[],
  copies: ReadonlyMap<string, PromptEvent>,
) {
  const asked = Map.groupBy(prompts, ({ session }) => session);
  const children = Map.groupBy(subagents, ({ parent }) => parent);
  const started: Run[] = [];

  const runsOf = (member: FamilySession, hosts: Runs | null) =>
    Array.map(
      ownRuns(member, asked.get(member.session) ?? [], copies.get(member.session)),
      (run): Run => ({ ...run, host: hosts && runAt(hosts, run.at) }),
    );

  const placeChildren = (parent: FamilySession, hosts: Runs) => {
    for (const child of children.get(parent.session) ?? []) {
      const runs = runsOf(child, hosts);
      started.push(...runs);
      placeChildren(child, runs);
    }
  };

  const own = runsOf(root, null);
  placeChildren(root, own);

  return { prompts: own, started };
}

export function copiedRuns(
  copy: FamilySession,
  prompts: readonly PromptEvent[],
  latest: readonly Run[],
  match: "position" | "time",
) {
  const runs = ownRuns(copy, prompts, undefined);

  if (match === "position" && runs.length === latest.length) {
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

export function runDuring(root: FamilySession, prompts: readonly PromptEvent[], ordinal: number) {
  const runs = ownRuns(
    root,
    prompts.filter(({ session }) => session === root.session),
    undefined,
  );

  const index = runs.findLastIndex(({ from }) => from <= ordinal);
  const run = runs[index] ?? runs[0];

  return {
    ...run,
    startsAfter: index > 1 ? run.at : null,
    startsBefore: Math.min(...runs.slice(index + 1).map(({ at }) => at ?? Infinity)),
  };
}

export function startedDuring<Subagent extends FamilySession>(
  { session, startsAfter, startsBefore }: ReturnType<typeof runDuring>,
  subagents: readonly Subagent[],
) {
  const children = Map.groupBy(subagents, ({ parent }) => parent);
  const running: Subagent[] = [];

  const visit = (parent: FamilySession["session"], before: number) => {
    for (const child of children.get(parent) ?? []) {
      if (
        (child.activeAt ?? Infinity) >= (startsAfter ?? -Infinity) &&
        (child.startedAt ?? -Infinity) < before
      ) {
        running.push(child);
        visit(child.session, Infinity);
      }
    }
  };

  visit(session, startsBefore);

  return running;
}
