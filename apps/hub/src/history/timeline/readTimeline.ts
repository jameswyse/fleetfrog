import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { historyPageSize } from "@fleetfrog/protocol/domain/history";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { addTokens } from "../../usage/modelResponses.ts";
import { sessionTotals } from "../../usage/sessionTotals.ts";
import { readEarlierCopies } from "../copies/conversationCopies.ts";
import { openSession } from "../openSession.ts";
import { promptBody } from "../sessionHeader.ts";
import { promptExcerpt } from "../sessionSummary.ts";
import { usageFormats } from "../usageFormats.ts";
import { eventTime, formatTime } from "./eventTime.ts";
import { measurePrompts } from "./measurePrompts.ts";
import { timeTaken } from "./promptActivity.ts";
import { promptDuring } from "./promptDuring.ts";
import { readStartedSessions } from "./readStartedTotals.ts";
import { addCosts } from "./runTotals.ts";

import type { HistoryRead, SessionTimeline, TokenCounts } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";
import type { PromptTotal } from "./measurePrompts.ts";
import type { Run } from "./placeRuns.ts";
import type { PartialCost } from "./runTotals.ts";

type Prompt = SessionTimeline["prompts"][number];
type StartedSession = Prompt["started"][number];

const startedPerPrompt = 5;

const decodeTexts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int, body: Schema.String })),
);

interface Spent extends PartialCost {
  readonly tokens: TokenCounts | null;
}

const nothingSpent: Spent = { known: null, complete: true, tokens: null };

function addSpent(left: Spent, right: Spent): Spent {
  return { ...addCosts([left, right]), tokens: addTokens(left.tokens, right.tokens) };
}

function describeSpent({ known, complete, tokens }: Spent) {
  return { tokens, cost: known, complete: complete && tokens !== null };
}

function spentDuring(total: PromptTotal | undefined): Spent {
  return total === undefined
    ? nothingSpent
    : { ...total, complete: total.complete && total.usageIncluded };
}

function allTokens({ tokens }: Pick<Prompt, "tokens">) {
  return tokens && totalTokens(tokens);
}

function mostFirst(left: number | null, right: number | null) {
  return (right ?? -1) - (left ?? -1);
}

const amounts = {
  cost: ({ cost }: Prompt) => cost,
  tokens: allTokens,
  duration: ({ duration }: Prompt) => duration,
};

function inOrder(prompts: readonly Prompt[], order: HistoryRead["Timeline"]["order"]) {
  if (order === "time") {
    return prompts;
  }

  const amount = amounts[order];

  return prompts.toSorted((left, right) => mostFirst(amount(left), amount(right)));
}

type Totals = ReadonlyMap<Run, PromptTotal>;

function subagentRuns(runs: readonly Run[], totals: Totals) {
  const bySession = [...Map.groupBy(runs, ({ session }) => session).values()];

  const listed = bySession.flatMap((own) =>
    own.filter((run, index) => index === 0 || totals.has(run)),
  );

  return Map.groupBy(listed, ({ host }) => host);
}

function describeSubagents(runs: readonly Run[], totals: Totals) {
  return [...Map.groupBy(runs, ({ session }) => session)].map(([session, own]): StartedSession => ({
    session,
    kind: "subagent",
    startedAt: formatTime(own[0]?.at ?? null),
    ...describeSpent(
      own.reduce((sum, run) => addSpent(sum, spentDuring(totals.get(run))), nothingSpent),
    ),
  }));
}

export const readTimeline = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, order, after, limit = historyPageSize }: HistoryRead["Timeline"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { tool, latest, numbering } = yield* openSession(reader, session);
  const { prompts, runs, totals } = yield* measurePrompts(reader, session);

  const recordings = [session, ...(yield* readEarlierCopies(reader, session))];
  const { tokens, cost, complete } = yield* sessionTotals(reader, recordings);

  const throughApps = Map.groupBy(
    (yield* readStartedSessions(reader, sql`${recordings}::uuid[]`)).filter(
      ({ kind }) => kind === "app",
    ),
    ({ startedAt }) => {
      const time = eventTime(startedAt);

      return time === null ? undefined : (promptDuring(prompts, time) ?? prompts[0]);
    },
  );

  const subagents = subagentRuns(runs, totals);

  const measured = prompts.map((prompt): Prompt => {
    const total = totals.get(prompt);

    const started = [
      ...describeSubagents(subagents.get(prompt) ?? [], totals),
      ...(throughApps.get(prompt) ?? []).map(
        ({ session: other, kind, startedAt, ...spent }): StartedSession => ({
          session: other,
          kind,
          startedAt,
          ...describeSpent(spent),
        }),
      ),
    ];

    return {
      ordinal: prompt.from,
      startedAt: formatTime(prompt.at),
      duration: timeTaken(prompt.at, total?.end ?? null),
      ...describeSpent(spentDuring(total)),
      startedCount: started.length,
      started: started
        .toSorted(
          (left, right) =>
            mostFirst(left.cost, right.cost) || mostFirst(allTokens(left), allTokens(right)),
        )
        .slice(0, startedPerPrompt),
    };
  });

  const everyPromptComplete =
    usageFormats[tool].scope === "prompt" &&
    prompts
      .flatMap((prompt) => totals.get(prompt) ?? [])
      .every((total) => describeSpent(spentDuring(total)).complete);

  const ordered = inOrder(measured, order);
  const from = ordered.findIndex(({ ordinal }) => ordinal === after) + 1;
  const page = ordered.slice(from, from + limit);

  const texts = yield* sql`select ordinal,${promptBody(sql)} as body from history_events
    where owner=${reader.owner} and session=${session} and prompt
      and ordinal=any(${page.map(({ ordinal }) => ordinal)}::integer[])`.pipe(
    Effect.flatMap(decodeTexts),
  );

  const textOf = new Map(texts.map(({ ordinal, body }) => [ordinal, promptExcerpt(body)]));

  return {
    total: {
      prompts: measured.length,
      ...describeSpent({
        known: cost?.known ?? null,
        tokens,
        complete: complete && everyPromptComplete,
      }),
    },
    prompts: page.map((prompt) => ({ ...prompt, text: textOf.get(prompt.ordinal) ?? null })),
    after: from + limit < ordered.length ? (page.at(-1)?.ordinal ?? null) : null,
    latest,
    ...(numbering !== undefined && { numbering }),
    earlierCopies: [],
  } satisfies SessionTimeline;
});
