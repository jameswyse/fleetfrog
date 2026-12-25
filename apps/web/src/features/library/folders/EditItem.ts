import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibraryEdit } from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure } from "../libraryFailure.ts";
import { invalidateItems } from "../libraryQueries.ts";

export const EditOutcome = UiSchema.TaggedEnum({
  Changed: {},
  Refused: { message: Schema.String },
});

export class EditItem extends Command.Service<EditItem>()("Library/edit", {
  args: { owner: Schema.String, edit: LibraryEdit },
  success: EditOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, edit }) =>
          api
            .write(owner, ({ request }) =>
              request((client) =>
                client("EditLibraryItem", edit).pipe(
                  Effect.as(EditOutcome.Changed()),
                  Effect.catchTag("LibraryFolderNeedsProject", () =>
                    Effect.succeed(
                      EditOutcome.Refused({ message: "Choose a project to use a folder." }),
                    ),
                  ),
                ),
              ),
            )
            .pipe(
              Effect.catchTag("LibraryItemMissing", () =>
                Effect.succeed(
                  EditOutcome.Refused({ message: "This item is no longer in the Library." }),
                ),
              ),
              Effect.catch((error) =>
                Effect.succeed(
                  EditOutcome.Refused({ message: describeFailure(error, "change this item") }),
                ),
              ),
              Effect.tap(() => invalidateItems),
            ),
    ),
  );
}
