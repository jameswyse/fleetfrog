import { Context, Effect } from "effect";
import { Command, Component } from "effect/ui";

import { BatchId, type RunId } from "@fleetfrog/protocol/domain/activity";

type ResultId = BatchId | RunId;

export const resultAttribute = "data-shows-result";

export const showsResult = (id: ResultId) => ({ [resultAttribute]: id });

export const IsResultShown = Context.Reference<(id: ResultId) => boolean>("web/IsResultShown", {
  defaultValue: () => (id) => document.querySelector(`[${resultAttribute}="${id}"]`) !== null,
});

export const SeenResults = Context.Reference<Set<BatchId>>("web/SeenResults", {
  defaultValue: () => new Set(),
});

export const rememberResult = Command.make(
  "web/RememberResult",
  { args: { batchId: BatchId } },
  ({ batchId }) =>
    Effect.map(SeenResults, (seen) => {
      seen.add(batchId);

      return Component.noop;
    }),
);
