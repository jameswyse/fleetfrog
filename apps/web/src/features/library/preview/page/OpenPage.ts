import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

import { SavedPage } from "@fleetfrog/protocol/library/savedPage";

class PageUnopened extends Schema.TaggedError<PageUnopened, { readonly brand: unique symbol }>()(
  "PageUnopened",
  { cause: Schema.Defect() },
) {}

export class OpenPage extends Query.Service<OpenPage>()("Library/page", {
  args: { source: Schema.String },
  success: SavedPage,
  error: PageUnopened,
  reactivityKeys: () => ["libraryScripts"],
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (http) => {
      const client = HttpClient.filterStatusOk(http);

      return Effect.fnUntraced(
        function* ({ source }) {
          const response = yield* client.get(`${source}?page`);

          return yield* HttpClientResponse.schemaBodyJson(SavedPage)(response);
        },
        Effect.timeout("30 seconds"),
        Effect.mapError((cause) => new PageUnopened({ cause })),
      );
    }),
  );
}
