import { Effect } from "effect";

import { formatTime } from "./eventTime.ts";
import { measurePrompts } from "./measurePrompts.ts";
import { timeTaken } from "./promptActivity.ts";
import { costOf } from "./runTotals.ts";

import type { HistoryRead, PromptTotals } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

export const readPromptTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["PromptTotals"],
) {
  const { prompts, totals, ownDuration } = yield* measurePrompts(reader, session);

  return prompts.map((prompt): PromptTotals[number] => {
    const total = totals.get(prompt);

    return {
      ordinal: prompt.from,
      startedAt: formatTime(prompt.at),
      duration: timeTaken(prompt.at, total?.end ?? null),
      ownDuration: ownDuration(prompt),
      cost: costOf(total),
    };
  });
});
