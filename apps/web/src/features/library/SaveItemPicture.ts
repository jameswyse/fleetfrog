import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibraryPreview } from "@fleetfrog/protocol/library/libraryItem";

import { refreshTree } from "./browse/treeQueries.ts";
import { ListItems, ReadItem } from "./libraryQueries.ts";

export class SaveItemPicture extends Command.Service<SaveItemPicture>()("Library/savePicture", {
  args: { owner: Schema.String, ...LibraryPreview.fields },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, ...picture }) =>
          api
            .request(owner, (client) =>
              client("SaveLibraryPreview", picture).pipe(
                Effect.catchTag("LibraryPreviewRefused", () => Effect.void),
              ),
            )
            .pipe(
              Effect.andThen(
                Effect.all([ListItems.invalidate(), ReadItem.invalidate(), refreshTree]),
              ),
              Effect.ignore({ log: "Debug" }),
            ),
    ),
  );
}
