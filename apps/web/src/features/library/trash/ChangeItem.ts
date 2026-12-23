import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure } from "../libraryFailure.ts";
import { CountItems, ListItems, ReadItem, ReadNeighbours, ReadTrash } from "../libraryQueries.ts";

export const ItemChange = Schema.Literals([
  "TrashFromLibrary",
  "RestoreToLibrary",
  "EraseFromLibrary",
]);
export type ItemChange = typeof ItemChange.Type;

export const ChangeOutcome = UiSchema.TaggedEnum({
  Changed: { change: ItemChange, target: LibraryTarget },
  Refused: { message: Schema.String },
});

const doing = {
  TrashFromLibrary: "delete this",
  RestoreToLibrary: "restore this",
  EraseFromLibrary: "delete this permanently",
} satisfies Record<ItemChange, string>;

const onlyVersion =
  "This is the item’s only version now, so it can’t be deleted by itself. Delete the item instead.";

const gone = ChangeOutcome.Refused({
  message: "This no longer exists. It may have been deleted permanently.",
});

export class ChangeItem extends Command.Service<ChangeItem>()("Library/change", {
  args: { owner: Schema.String, change: ItemChange, target: LibraryTarget },
  success: ChangeOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, change, target }) =>
          api
            .write(owner, ({ request }) =>
              request((client) =>
                change === "TrashFromLibrary"
                  ? client(change, target).pipe(
                      Effect.as(ChangeOutcome.Changed({ change, target })),
                      Effect.catchTag("LibraryOnlyVersion", () =>
                        Effect.succeed(ChangeOutcome.Refused({ message: onlyVersion })),
                      ),
                    )
                  : client(change, target).pipe(
                      Effect.as(ChangeOutcome.Changed({ change, target })),
                    ),
              ),
            )
            .pipe(
              Effect.catchTags({
                LibraryItemMissing: () => Effect.succeed(gone),
                LibraryVersionMissing: () => Effect.succeed(gone),
              }),
              Effect.catch((error) =>
                Effect.succeed(
                  ChangeOutcome.Refused({ message: describeFailure(error, doing[change]) }),
                ),
              ),
              Effect.tap(() =>
                Effect.all([
                  ReadItem.invalidate(),
                  ReadNeighbours.invalidate(),
                  ReadTrash.invalidate(),
                  ListItems.invalidate(),
                  CountItems.invalidate(),
                ]),
              ),
            ),
    ),
  );
}
