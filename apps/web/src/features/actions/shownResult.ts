import { Context } from "effect";

import type { BatchId, RunId } from "@fleetfrog/protocol/domain/activity";

type ResultId = BatchId | RunId;

export const resultAttribute = "data-shows-result";

export const showsResult = (id: ResultId) => ({ [resultAttribute]: id });

export const IsResultShown = Context.Reference<(id: ResultId) => boolean>("web/IsResultShown", {
  defaultValue: () => (id) => document.querySelector(`[${resultAttribute}="${id}"]`) !== null,
});
