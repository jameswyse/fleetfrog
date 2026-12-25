import { Effect, Schema } from "effect";
import { Query } from "effect/ui";

import { readDraft } from "./drafts.ts";
import { TextPlace } from "./SaveText.ts";

export class KeptDraft extends Query.Service<KeptDraft>()("Library/keptDraft", {
  args: TextPlace.fields,
  success: Schema.Boolean,
  staleTime: 0,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer((place) => Effect.sync(() => readDraft(place) !== null));
}
