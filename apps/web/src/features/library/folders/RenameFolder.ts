import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Pencil } from "lucide";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryFolderRename, longestFolder } from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure } from "../libraryFailure.ts";
import { invalidateItems } from "../libraryQueries.ts";
import { EditOutcome } from "./EditItem.ts";

class Rename extends Command.Service<Rename>()("Library/renameFolder", {
  args: { owner: Schema.String, rename: LibraryFolderRename },
  success: EditOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, rename }) =>
          api
            .write(owner, ({ request }) =>
              request((client) =>
                client("RenameLibraryFolder", rename).pipe(
                  Effect.as(EditOutcome.Changed()),
                  Effect.catchTags({
                    LibraryFolderTaken: () =>
                      Effect.succeed(
                        EditOutcome.Refused({
                          message: "This project already has a folder with that name.",
                        }),
                      ),
                    LibraryFolderMissing: () =>
                      Effect.succeed(
                        EditOutcome.Refused({ message: "This folder has moved or been renamed." }),
                      ),
                  }),
                ),
              ),
            )
            .pipe(
              Effect.catch((error) =>
                Effect.succeed(
                  EditOutcome.Refused({ message: describeFailure(error, "rename this folder") }),
                ),
              ),
              Effect.tap(() => invalidateItems),
            ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  Typed: { name: Schema.String },
  Submitted: {},
  Finished: { outcome: EditOutcome, name: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Renamed: { name: Schema.String } });

const closed = { name: null, problem: null };

export const RenameFolder = Html.component({
  name: "RenameFolder",
  props: Schema.Struct({
    owner: Schema.String,
    project: Schema.String,
    folder: Schema.String,
    compact: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => closed,
    update: {
      Opened: ($) => $.evolve({ name: $.props.folder }),
      Closed: ($) => $.set(closed),
      Typed: ($, { name }) => $.evolve({ name, problem: null }),
      Submitted: ($) => {
        const { owner, project, folder } = $.props;
        const name = $.model.name?.trim();

        return !name || name === folder
          ? $.model
          : $.run(
              Command.map(Rename.make({ owner, rename: { project, folder, name } }), (outcome) =>
                Message.Finished({ outcome, name }),
              ),
            );
      },
      Finished: ($, { outcome, name }) =>
        EditOutcome.match(outcome, {
          Changed: () => $.set(closed).emit(Events.Renamed({ name })),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { name, problem }) => {
      const { folder, compact } = h.props;
      const saving = h.isRunning(Rename);

      return h.div.class("shrink-0").children(
        compact
          ? h.button
              .attrs({
                type: "button",
                "aria-label": `Rename folder ${folder}`,
                title: "Rename folder",
              })
              .class(
                "grid size-7 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-10 max-md:min-h-11 max-md:min-w-11",
              )
              .on("click", Message.Opened())
              .children(Icon(h, Pencil, "size-3.5"))
          : Button(h, { tone: "quiet", onPress: Message.Opened() }).children(
              Icon(h, Pencil),
              "Rename folder",
            ),
        name !== null &&
          Dialog(h, {
            key: "rename",
            title: "Rename folder",
            subject: folder,
            open: true,
            dismissible: !saving,
            onClose: Message.Closed(),
            content: [
              h.form
                .on("submit", Message.Submitted())
                .class("space-y-4 text-sm")
                .children(
                  h.label.class("block font-medium").children(
                    "Folder name",
                    h.input
                      .attrs({
                        name: "folder-name",
                        maxlength: String(longestFolder),
                        required: "",
                        autocomplete: "off",
                        dir: "auto",
                      })
                      .value(name)
                      .disabled(saving)
                      .on("input", ({ value }) => Message.Typed({ name: value }))
                      .class(
                        "mt-1.5 block min-h-9 w-full rounded-md border border-line bg-canvas px-2.5 font-normal",
                      ),
                  ),
                  h.p
                    .class("text-ink-muted")
                    .children(
                      "This renames the folder for every item, including items in the archive and trash.",
                    ),
                  h.p.attr("role", "alert").class("text-danger empty:hidden").children(problem),
                  h.div.class("flex flex-wrap justify-end gap-2").children(
                    Button(h, {
                      tone: "quiet",
                      disabled: saving,
                      onPress: Message.Closed(),
                    }).children("Cancel"),
                    Button(h, {
                      tone: "primary",
                      type: "submit",
                      disabled: saving || !name.trim() || name.trim() === folder,
                      focusableWhenDisabled: true,
                    }).children("Rename folder"),
                  ),
                ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide(Rename.layer));
