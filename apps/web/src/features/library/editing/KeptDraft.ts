import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";

import { findDraft, needsFileCheck } from "./drafts.ts";
import { TextPlace } from "./SaveText.ts";

export const matchingDraft = Effect.fnUntraced(function* (
  api: OwnerClient["Service"],
  place: TextPlace,
) {
  const draft = findDraft(place);

  if (!draft || !needsFileCheck(place, draft.entry)) {
    return draft;
  }

  const { version } = draft;

  if (version === undefined) {
    return null;
  }

  const original = yield* api
    .request(place.owner, (client) => client("LibraryItem", { item: place.item, version }))
    .pipe(Effect.option);

  const sameFile = Option.exists(original, ({ shown }) =>
    shown.files.some((file) => file.path === place.path && file.id === place.fileId),
  );

  return sameFile ? draft : null;
});

export class KeptDraft extends Query.Service<KeptDraft>()("Library/keptDraft", {
  args: TextPlace.fields,
  success: Schema.Boolean,
  staleTime: 0,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer((place) =>
    OwnerClient.use((api) => matchingDraft(api, place)).pipe(Effect.map((found) => found !== null)),
  );
}
