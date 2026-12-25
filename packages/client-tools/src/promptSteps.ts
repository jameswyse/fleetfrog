import { Schema, Struct } from "effect";

import { Count } from "@fleetfrog/protocol/domain/count";
import {
  CompactionStep,
  PromptSteps,
  ReplyStep,
  TimelineRun,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

import { promptTime } from "./promptTime.ts";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

const times = {
  startMs: Schema.NullOr(Count),
  durationMs: Schema.NullOr(Count),
};

const Step = Schema.Struct({
  ...times,
  session: Schema.optionalKey(TimelineRun.fields.session),
  ordinal: TimelineRun.fields.ordinal,
  kind: Schema.Literals(["reply", "tool", "compaction"]),
  name: Schema.optionalKey(ToolStep.fields.name),
  summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
  failure: Schema.optionalKey(ToolStep.fields.failure),
  model: Schema.optionalKey(ReplyStep.fields.model),
  tokens: Schema.optionalKey(ReplyStep.fields.tokens),
  cost: Schema.optionalKey(ReplyStep.fields.cost),
  ...Struct.pick(CompactionStep.fields, ["trigger", "before", "after"]),
});
type Step = typeof Step.Type;

export const PromptAnswer = Schema.Struct({
  startedAt: PromptSteps.fields.startedAt,
  durationMs: Schema.NullOr(Count),
  time: Schema.NullOr(
    Schema.Struct({
      modelMs: Count,
      toolsMs: Count,
      subagentsMs: Count,
      personMs: Count,
      otherMs: Count,
    }),
  ),
  runs: Schema.Array(
    Schema.Struct({
      ...times,
      ...Struct.pick(TimelineRun.fields, ["session", "ordinal", "title", "cost"]),
      steps: Count,
    }),
  ),
  steps: Schema.Array(Step),
  moreSteps: Count,
  link: Schema.String,
});

type RecordedStep = (typeof TimelineRun.Type.steps)[number];

const summaryLength = 200;

function timesOf({ start, end }: Pick<TimelineRun, "start" | "end">) {
  return { startMs: start, durationMs: start === null || end === null ? null : end - start };
}

function describeStep(step: RecordedStep): Omit<Step, "session"> {
  const placed = { ...timesOf(step), ordinal: step.ordinal };

  switch (step.kind) {
    case "reply": {
      const { kind, excerpt, model, tokens, cost } = step;

      return {
        ...placed,
        kind,
        summary: excerpt?.slice(0, summaryLength) ?? null,
        model,
        tokens,
        cost,
      };
    }

    case "tool": {
      const { kind, name, summary, failure } = step;

      return { ...placed, kind, name, summary, ...(failure && { failure }) };
    }

    case "compaction": {
      const { start: _start, end: _end, hasSummary: _hasSummary, ...compaction } = step;

      return { ...placed, ...compaction };
    }

    default: {
      const _exhaustive: never = step;

      return _exhaustive;
    }
  }
}

const sizes = {
  cost: ({ cost }: Step) => (cost && cost !== "elsewhere" ? cost.known : null),
  tokens: ({ tokens }: Step) => tokens && tokens.input + tokens.cached + tokens.output,
  duration: ({ durationMs }: Step) => durationMs,
} satisfies Record<string, (step: Step) => number | null | undefined>;

interface Listing {
  readonly order: HistoryRead["Timeline"]["order"];
  readonly limit: number;
}

export function describePrompt(prompt: PromptSteps, { order, limit }: Listing) {
  const [{ session: asked }] = prompt.runs;

  const steps = prompt.runs.flatMap(({ session, steps: recorded }) =>
    recorded.map((step): Step => ({
      ...(session !== asked && { session }),
      ...describeStep(step),
    })),
  );

  const sizeOf = order === "time" ? null : sizes[order];

  const ordered = sizeOf
    ? steps.toSorted((left, right) => (sizeOf(right) ?? -1) - (sizeOf(left) ?? -1))
    : steps;

  return {
    startedAt: prompt.startedAt,
    ...promptTime(prompt),
    runs: prompt.runs.map(({ session, ordinal, title, cost, steps: own, ...run }) => ({
      ...timesOf(run),
      session,
      ordinal,
      title,
      cost,
      steps: own.length,
    })),
    steps: ordered.slice(0, limit),
    moreSteps: Math.max(0, steps.length - limit),
  };
}
