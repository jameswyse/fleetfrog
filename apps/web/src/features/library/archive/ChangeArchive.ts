import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { LibraryArchiving } from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure } from "../libraryFailure.ts";
import { invalidateItems } from "../libraryQueries.ts";

export const ArchiveChange = UiSchema.TaggedEnum({
  Archive: { archiving: LibraryArchiving },
  Restore: { item: LibraryArchiving.fields.item },
});

export const ArchiveOutcome = UiSchema.TaggedEnum({
  Changed: {},
  Refused: { message: Schema.String },
});

const refuse = (message: string) => Effect.succeed(ArchiveOutcome.Refused({ message }));

const replacementProblems = {
  Missing: "The replacement is no longer in the Library. Choose another item.",
  Archived: "The replacement is archived too. Choose another item.",
} as const;

export class ChangeArchive extends Command.Service<ChangeArchive>()("Library/changeArchive", {
  args: { owner: Schema.String, change: ArchiveChange },
  success: ArchiveOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner, change }) => {
      const task = ArchiveChange.match(change, {
        Archive: () => "archive this item",
        Restore: () => "restore this item",
      });

      return api
        .write(owner, ({ request }) =>
          request((client) =>
            ArchiveChange.match(change, {
              Archive: ({ archiving }) =>
                client("ArchiveLibraryItem", archiving).pipe(
                  Effect.as(ArchiveOutcome.Changed()),
                  Effect.catchTags({
                    LibraryItemArchived: () => Effect.succeed(ArchiveOutcome.Changed()),
                    LibraryReplacementRefused: ({ because }) =>
                      refuse(replacementProblems[because]),
                  }),
                ),
              Restore: ({ item }) =>
                client("UnarchiveLibraryItem", { item }).pipe(Effect.as(ArchiveOutcome.Changed())),
            }),
          ),
        )
        .pipe(
          Effect.catchTag("LibraryItemMissing", () =>
            refuse("This item is no longer in the Library."),
          ),
          Effect.catch((error) => refuse(describeFailure(error, task))),
          Effect.tap(() => invalidateItems),
        );
    }),
  );
}
