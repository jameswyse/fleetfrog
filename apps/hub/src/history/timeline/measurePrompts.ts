import { Effect } from "effect";

import { addTokens } from "../../usage/modelResponses.ts";
import { responseCosts } from "../../usage/responseCosts.ts";
import { delayed } from "./eventTime.ts";
import { placeFamily } from "./placeFamily.ts";
import { runsWithWork } from "./placeRuns.ts";
import { readActivity, workingTime } from "./promptActivity.ts";
import { addRuns, responsesCountedHere, totalsWithSubagents } from "./runTotals.ts";

import type { SessionId, TokenCounts } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";
import type { Run } from "./placeRuns.ts";
import type { RunTotal } from "./runTotals.ts";

export interface PromptTotal extends RunTotal {
  readonly tokens: TokenCounts | null;
  readonly usageIncluded: boolean;
}

export const measurePrompts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const { owner } = reader;

  const { prompts, runs, responses, summarizedRuns, reported, isSettled } = yield* placeFamily(
    reader,
    session,
  );

  const activity = yield* readActivity(
    owner,
    runs.filter((run) => !summarizedRuns.has(run)),
  );

  const workedItself = (run: Run) => reported.has(run) || activity.get(run)?.acted === true;
  const working = runsWithWork(runs, workedItself);

  const position = new Map(runs.map((run, index) => [run, index]));

  const counted = [...(yield* responsesCountedHere(owner, responses))];

  const usage = [
    ...counted,
    ...[...summarizedRuns].flatMap(([run, { buckets }]) =>
      buckets.map((bucket) => ({ ...bucket, run })),
    ),
  ];

  const costs = yield* responseCosts(usage, ({ run }) => position.get(run) ?? 0);
  const responsesOf = Map.groupBy(usage, ({ run }) => run);

  const countedKeys = new Set(counted.map(({ key }) => key));

  const responsesDuring = Map.groupBy(
    responses.filter(({ run, ordinal }) => ordinal >= run.from),
    ({ run }) => run,
  );

  const totals = totalsWithSubagents(
    working,
    (run): PromptTotal => {
      const cost = costs.get(position.get(run) ?? 0);

      return {
        end: delayed(summarizedRuns.get(run)?.end ?? activity.get(run)?.at ?? null, run.copyDelay),
        known: cost?.known ?? null,
        complete: isSettled(run) && cost?.complete !== false,
        tokens: (responsesOf.get(run) ?? []).reduce(addTokens, null),
        usageIncluded:
          responsesDuring.get(run)?.every(({ key }) => countedKeys.has(key)) ??
          activity.get(run)?.acted !== true,
      };
    },
    (host, run) => ({
      ...addRuns(host, run),
      tokens: addTokens(host.tokens, run.tokens),
      usageIncluded: host.usageIncluded && run.usageIncluded,
    }),
  );

  const [opening, ...asked] = prompts;

  return {
    prompts: asked.length === 0 || totals.has(opening) ? prompts : asked,
    runs,
    totals,
    ownDuration: (prompt: Run) => workingTime(prompt, activity.get(prompt)),
  };
});
