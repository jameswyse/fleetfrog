import { replyExcerpt } from "../sessionSummary.ts";
import { later, offsetFrom } from "./eventTime.ts";
import { toolFailure } from "./toolFailure.ts";

import type { ReplyStep, TimelineRun, ToolStep } from "@fleetfrog/protocol/domain/history";

interface EventTime {
  readonly ordinal: number;
  readonly at: number | null;
}

export type StepEvent = EventTime &
  (
    | { readonly kind: "user" | "developer" | "system" | "usage" }
    | { readonly kind: "assistant"; readonly model: string | null; readonly text: string }
    | {
        readonly kind: "call";
        readonly model: string | null;
        readonly call: string;
        readonly name: string;
        readonly summary: string;
      }
    | { readonly kind: "result"; readonly call: string; readonly text: string }
  );

interface OutputEvent extends EventTime {
  readonly model: string | null;
}

export interface ReportedResponse extends Pick<ReplyStep, "model" | "cost"> {
  readonly reply: string;
  readonly tokens: NonNullable<ReplyStep["tokens"]>;
}

type Draft<Step> = { -readonly [Field in keyof Step]: Step[Field] };

interface ReplyDraft extends Draft<Omit<ReplyStep, "texts" | "tokens" | "cost">> {
  readonly texts: number[];
  readonly responses: Set<ReportedResponse>;
  outputs: number;
}

function replyTokens(responses: readonly ReportedResponse[]) {
  return responses.length === 0
    ? null
    : responses.reduce(
        (sum, { tokens }) => ({
          input: sum.input + tokens.input,
          cached: sum.cached + tokens.cached,
          output: sum.output + tokens.output,
        }),
        { input: 0, cached: 0, output: 0 },
      );
}

function replyCost(responses: readonly ReportedResponse[]): ReplyStep["cost"] {
  let sum = 0;

  for (const { cost } of responses) {
    if (cost === null || cost === "elsewhere") {
      return cost;
    }

    sum += cost;
  }

  return responses.length === 0 ? null : sum;
}

function runsBackwards({ start, end }: { start: number | null; end: number | null }) {
  return start !== null && end !== null && end < start;
}

export function buildSteps(
  events: readonly StepEvent[],
  responses: ReadonlyMap<number, ReportedResponse>,
  { startedAt, origin }: { readonly startedAt: number | null; readonly origin: number | null },
): TimelineRun["steps"] {
  const steps = new Set<ReplyDraft | Draft<ToolStep>>();
  const replies = new Map<string, ReplyDraft>();
  const tools = new Map<string, Draft<ToolStep>>();
  let writing: ReplyDraft | null = null;
  let ready = startedAt;

  const startReply = (ordinal: number) => {
    const reply: ReplyDraft = {
      kind: "reply",
      ordinal,
      start: ready,
      end: null,
      texts: [],
      excerpt: null,
      model: null,
      responses: new Set(),
      outputs: 0,
    };

    steps.add(reply);

    return reply;
  };

  const continueReply = (reply: ReplyDraft | null, output: OutputEvent) => {
    const continued = reply ?? startReply(output.ordinal);
    continued.end = later(continued.end, output.at);
    continued.model ??= output.model;
    continued.outputs++;

    return continued;
  };

  const joinReply = (reply: ReplyDraft, more: ReplyDraft) => {
    steps.delete(more);
    reply.end = later(reply.end, more.end);
    reply.excerpt ??= more.excerpt;
    reply.outputs += more.outputs;
    reply.texts.push(...more.texts);
  };

  for (const event of events) {
    switch (event.kind) {
      case "assistant":
        writing = continueReply(writing, event);
        writing.excerpt ??= replyExcerpt(event.text);
        writing.texts.push(event.ordinal);
        break;

      case "call": {
        writing = continueReply(writing, event);

        const tool: Draft<ToolStep> = {
          kind: "tool",
          ordinal: event.ordinal,
          start: event.at,
          end: null,
          result: null,
          name: event.name,
          summary: event.summary,
          failure: null,
        };

        steps.add(tool);
        tools.set(event.call, tool);
        break;
      }

      case "result": {
        const tool = tools.get(event.call);

        if (tool?.result === null) {
          tool.end = event.at;
          tool.result = event.ordinal;
          tool.failure = toolFailure(event.text);
        }

        ready = later(ready, event.at);
        break;
      }

      case "user":
      case "developer":
      case "system":
        ready = later(ready, event.at);
        break;

      case "usage": {
        const response = responses.get(event.ordinal);

        if (response) {
          const reply = replies.get(response.reply) ?? writing ?? startReply(event.ordinal);

          if (writing && writing !== reply) {
            joinReply(reply, writing);
          }

          if (reply.outputs === 0) {
            reply.end = later(reply.end, event.at);
          }

          reply.model ??= response.model;
          reply.responses.add(response);
          replies.set(response.reply, reply);
          ready = later(ready, reply.end);
        }

        ready = later(ready, writing?.end ?? null);
        writing = null;
      }
    }
  }

  return Array.from(steps, (step) => {
    const start = offsetFrom(origin, step.start);
    const end = offsetFrom(origin, step.end);

    if (step.kind === "tool") {
      return { ...step, start, end: runsBackwards(step) ? null : end };
    }

    const { responses: reported, outputs: _, ...reply } = step;
    const parts = [...reported];

    return {
      ...reply,
      start: runsBackwards(step) ? null : start,
      end,
      tokens: replyTokens(parts),
      cost: replyCost(parts),
    };
  });
}
