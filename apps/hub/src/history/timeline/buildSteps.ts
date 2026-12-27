import { replyExcerpt } from "../sessionSummary.ts";
import { toolFailure } from "../toolFailure.ts";
import { later, offsetFrom, runsBackwards } from "./eventTime.ts";
import { addCosts, costOf } from "./runTotals.ts";

import type {
  Compaction,
  CompactionStep,
  ReplyStep,
  TimelineRun,
  ToolFailure,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";

import type { PartialCost } from "./runTotals.ts";

interface EventTime {
  readonly ordinal: number;
  readonly at: number | null;
}

type StepEvent = EventTime &
  (
    | { readonly kind: "user" | "developer" | "system" | "compaction" | "gap" }
    | { readonly kind: "usage"; readonly model: string | null; readonly claimsLaterCalls: boolean }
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

export interface ReportedResponse extends Pick<ReplyStep, "model"> {
  readonly reply: string;
  readonly cost: PartialCost | "elsewhere";
  readonly tokens: NonNullable<ReplyStep["tokens"]>;
}

interface RecordedRun {
  readonly startedAt: number | null;
  readonly origin: number | null;
  readonly endOf: (call: string, ordinal: number) => number | null;
  readonly failureOf: (
    call: string,
    result: number | null,
    guess: ToolFailure | null,
  ) => ToolFailure | null;
  readonly compactionAt: (ordinal: number) => Compaction | undefined;
}

type Draft<Step> = { -readonly [Field in keyof Step]: Step[Field] };

interface ReplyDraft extends Draft<Omit<ReplyStep, "texts" | "tokens" | "cost">> {
  readonly texts: number[];
  readonly responses: Set<ReportedResponse>;
  firstOutput: number | null;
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
  const here = responses.flatMap(({ cost }) => (cost === "elsewhere" ? [] : [cost]));

  return here.length === 0 && responses.length > 0 ? "elsewhere" : costOf(addCosts(here));
}

export function buildSteps(
  events: readonly StepEvent[],
  responses: ReadonlyMap<number, ReportedResponse>,
  { startedAt, origin, failureOf, endOf, compactionAt }: RecordedRun,
): TimelineRun["steps"] {
  const steps = new Set<ReplyDraft | Draft<ToolStep> | CompactionStep>();
  const replies = new Map<string, ReplyDraft>();
  const tools = new Map<string, Draft<ToolStep>>();
  let writing: ReplyDraft | null = null;
  let answered = false;
  let reported: ReplyDraft | null = null;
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
      firstOutput: null,
    };

    steps.add(reply);

    return reply;
  };

  const continueReply = (output: OutputEvent) => {
    const continued = writing && !answered ? writing : startReply(output.ordinal);
    answered = false;
    continued.end = later(continued.end, output.at);
    continued.model ??= output.model;
    ready = later(ready, output.at);

    return continued;
  };

  const joinReply = (reply: ReplyDraft, more: ReplyDraft) => {
    steps.delete(more);
    reply.end = later(reply.end, more.end);
    reply.excerpt ??= more.excerpt;
    reply.firstOutput ??= more.firstOutput;
    reply.texts.push(...more.texts);
  };

  for (const event of events) {
    const compaction =
      compactionAt(event.ordinal) ?? (event.kind === "compaction" ? {} : undefined);

    if (compaction) {
      steps.add({
        kind: "compaction",
        ordinal: event.ordinal,
        start: event.at,
        end: event.at,
        ...compaction,
        hasSummary: event.kind !== "gap",
      });

      ready = later(ready, event.at);
      continue;
    }

    switch (event.kind) {
      case "assistant":
        writing = continueReply(event);
        writing.firstOutput ??= event.ordinal;
        writing.excerpt ??= replyExcerpt(event.text);
        writing.texts.push(event.ordinal);
        break;

      case "call": {
        if (reported) {
          reported.firstOutput ??= event.ordinal;
        } else {
          writing = continueReply(event);
          writing.firstOutput ??= event.ordinal;
        }

        ready = null;

        const tool: Draft<ToolStep> = {
          kind: "tool",
          ordinal: event.ordinal,
          start: event.at,
          end: null,
          result: null,
          name: event.name,
          summary: event.summary,
          failure: failureOf(event.call, null, null),
        };

        steps.add(tool);
        tools.set(event.call, tool);
        break;
      }

      case "result": {
        const tool = tools.get(event.call);
        const end = runsBackwards({ start: tool?.start ?? null, end: event.at }) ? null : event.at;

        if (tool?.result === null) {
          const finish = endOf(event.call, tool.ordinal);

          tool.end =
            finish !== null &&
            tool.start !== null &&
            end !== null &&
            finish >= tool.start &&
            finish <= end
              ? finish
              : end;
          tool.result = event.ordinal;
          tool.failure = failureOf(event.call, event.ordinal, toolFailure(event.text));
        }

        answered = true;
        ready = end === null ? null : later(ready, end);
        break;
      }

      case "user":
      case "developer":
      case "system":
        ready = later(ready, event.at);
        break;
      case "compaction":
      case "gap":
        break;

      case "usage": {
        if (event.claimsLaterCalls) {
          writing = continueReply(event);
          reported = writing;
        }

        const response = responses.get(event.ordinal);

        if (response) {
          const reply = replies.get(response.reply) ?? writing ?? startReply(event.ordinal);

          if (writing && writing !== reply) {
            joinReply(reply, writing);
            reported &&= reply;
          }

          if (reply.firstOutput === null) {
            reply.end = later(reply.end, event.at);
            ready = later(ready, event.at);
          }

          reply.model ??= response.model;
          reply.responses.add(response);
          replies.set(response.reply, reply);
        }

        writing = null;
      }
    }
  }

  return Array.from(steps, (step) => {
    const start = offsetFrom(origin, step.start);
    const end = offsetFrom(origin, step.end);

    if (step.kind !== "reply") {
      return { ...step, start, end };
    }

    const { responses: parts, firstOutput, ...reply } = step;
    const reports = [...parts];

    return {
      ...reply,
      ordinal: firstOutput ?? reply.ordinal,
      start: runsBackwards(step) ? null : start,
      end,
      tokens: replyTokens(reports),
      cost: replyCost(reports),
    };
  });
}
