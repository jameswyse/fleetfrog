import { Effect, Option, Schema } from "effect";
import { Query } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";

import { findDraft, itemDrafts, needsFileCheck } from "./drafts.ts";
import { TextPlace } from "./SaveText.ts";

export const matchingDraft = Effect.fnUntraced(function* (
  api: OwnerClient["Service"],
  place: TextPlace,
  sha256: string | null,
  entries: ReturnType<typeof itemDrafts> = itemDrafts(place.owner, place.item),
) {
  const draft = findDraft(place, entries);

  if (!draft || !needsFileCheck(place, draft.entry)) {
    return draft;
  }

  if (place.fileId === place.item) {
    return draft;
  }

  const { version } = draft;

  if (version === undefined) {
    return draft.sha256 === sha256 ? draft : null;
  }

  const original = yield* api
    .request(place.owner, (client) => client("LibraryItem", { item: place.item, version }))
    .pipe(Effect.option);

  const sameFile = Option.exists(original, ({ shown }) =>
    shown.files.some((file) => file.path === place.path && file.id === place.fileId),
  );

  return sameFile ? draft : null;
});

export const folderDraft = Effect.fnUntraced(function* (
  owner: string,
  item: string,
  files: readonly { path: string; id: string | null; sha256: string | null }[],
) {
  const entries = itemDrafts(owner, item);

  if (entries.length) {
    const api = yield* OwnerClient;

    for (const { path, id, sha256 } of files) {
      const place = { owner, item, path, ...(id && { fileId: id }) };

      if (yield* matchingDraft(api, place, sha256, entries)) {
        return path;
      }
    }
  }

  return undefined;
});

export class KeptDraft extends Query.Service<KeptDraft>()("Library/keptDraft", {
  args: { ...TextPlace.fields, sha256: Schema.String },
  success: Schema.Boolean,
  staleTime: 0,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer((place) =>
    OwnerClient.use((api) => matchingDraft(api, place, place.sha256)).pipe(
      Effect.map((found) => found !== null),
    ),
  );
}
