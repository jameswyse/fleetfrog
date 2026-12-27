import { Schema, Struct } from "effect";

import { Count } from "@fleetfrog/protocol/domain/count";
import {
  CompactionStep,
  PromptSteps,
  ReplyStep,
  TimelineRun,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

import { promptTime, timeTaken } from "./promptTime.ts";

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
  machineUsage: PromptSteps.fields.machineUsage,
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
  cost: TimelineRun.fields.cost,
  runs: Schema.Array(
    Schema.Struct({
      ...times,
      ...Struct.pick(TimelineRun.fields, ["session", "ordinal", "title", "cost"]),
      parent: Schema.NullOr(TimelineRun.fields.session),
      steps: Count,
    }),
  ),
  steps: Schema.Array(Step),
  after: Schema.NullOr(Count),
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
  tokens: ({ tokens }: Step) => tokens && tokens.input + tokens.output,
  duration: ({ durationMs }: Step) => durationMs,
  time: ({ startMs }: Step) => (startMs === null ? null : -startMs),
} satisfies Record<string, (step: Step) => number | null | undefined>;

interface Listing {
  readonly order: HistoryRead["Timeline"]["order"];
  readonly skip: number;
  readonly limit: number;
}

export function describePrompt(prompt: PromptSteps, { order, skip, limit }: Listing) {
  const [{ session: asked, cost }] = prompt.runs;

  const steps = prompt.runs.flatMap(({ session, steps: recorded }) =>
    recorded.map((step): Step => ({
      ...(session !== asked && { session }),
      ...describeStep(step),
    })),
  );

  const size = (step: Step) => sizes[order](step) ?? -Infinity;
  const ordered = steps.toSorted((left, right) => size(right) - size(left) || 0);
  const next = skip + limit;

  return {
    startedAt: prompt.startedAt,
    ...(prompt.machineUsage && { machineUsage: prompt.machineUsage }),
    ...promptTime(prompt),
    cost,
    runs: prompt.runs.map(({ session, ordinal, title, ownCost, parent, steps: own, ...run }) => ({
      startMs: run.start,
      durationMs: timeTaken(run),
      session,
      ordinal,
      title,
      parent: parent === null ? null : (prompt.runs[parent]?.session ?? null),
      cost: ownCost ?? null,
      steps: own.length,
    })),
    steps: ordered.slice(skip, next),
    after: next < ordered.length ? next : null,
  };
}
