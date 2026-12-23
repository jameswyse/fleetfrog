import type { PromptSteps } from "@fleetfrog/protocol/domain/history";

export interface Span {
  readonly start: number | null;
  readonly end: number | null;
}

export type SplitPart = "replies" | "subagents" | "tools" | "unrecorded";

export function covered(spans: ReadonlyArray<Span>) {
  const known = spans.flatMap(({ start, end }) =>
    start === null || end === null ? [] : [{ start, end }],
  );

  let total = 0;
  let reached = 0;

  for (const { start, end } of known.toSorted((left, right) => left.start - right.start)) {
    total += Math.max(0, end - Math.max(start, reached));
    reached = Math.max(reached, end);
  }

  return total;
}

export function splitTime({ runs: [prompt, ...subagents] }: PromptSteps, length: number) {
  const replies = prompt.steps.filter(({ kind }) => kind === "reply");
  const tools = prompt.steps.filter(({ kind }) => kind === "tool");
  const withSubagents = [...replies, ...subagents];
  const all = [...withSubagents, ...tools];

  const replying = covered(replies);
  const delegating = covered(withSubagents) - replying;
  const recorded = covered(all);

  return {
    parts: {
      replies: replying,
      subagents: delegating,
      tools: recorded - replying - delegating,
      unrecorded: Math.max(0, length - recorded),
    } satisfies Record<SplitPart, number>,
    overlaps: all.reduce((sum, span) => sum + covered([span]), 0) > recorded,
  };
}
