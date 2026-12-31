import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FolderInput, Pin, PinOff } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryFolderPath, LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { OpenProjectList } from "../../projects/OpenProjectList.ts";
import { OpenLibraryList } from "../OpenLibraryList.ts";
import { EditItem, EditOutcome } from "./EditItem.ts";
import { MoveItemDialog, ProjectChoices } from "./MoveItemDialog.ts";
import { RenameFolder } from "./RenameFolder.ts";

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  TogglePinned: {},
  Renamed: { name: Schema.String },
  Finished: { outcome: EditOutcome },
});

export const PlaceItem = Html.component({
  name: "PlaceItem",
  props: Schema.Struct({
    owner: Schema.String,
    item: Schema.String,
    project: LibraryItem.fields.project,
    folder: Schema.NullOr(LibraryFolderPath),
    pinned: Schema.Boolean,
    projects: ProjectChoices,
  }),
  model: Schema.Struct({
    moving: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ moving: false, problem: null }),
    update: {
      Opened: ($) => $.evolve({ moving: true, problem: null }),
      Closed: ($) => $.evolve({ moving: false }),
      Renamed: ($, { name }) => {
        const { project, folder } = $.props;

        if (!project || !folder) {
          return $.model;
        }

        const rename = { _tag: "Renamed", project, folder, name } as const;

        return $.send(OpenLibraryList, rename).send(OpenProjectList, rename);
      },
      TogglePinned: ($) => {
        const { owner, item, pinned } = $.props;

        return $.evolve({ problem: null }).run(
          Command.map(EditItem.make({ owner, edit: { item, pinned: !pinned } }), (outcome) =>
            Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        EditOutcome.match(outcome, {
          Changed: () => $.model,
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { moving, problem }) => {
      const { pinned, ...place } = h.props;
      const saving = h.isRunning(EditItem);

      return h.div.children(
        h.div.class("flex flex-wrap gap-1").children(
          Button(h, {
            tone: "quiet",
            disabled: saving,
            focusableWhenDisabled: true,
            onPress: Message.TogglePinned(),
          }).children(Icon(h, pinned ? PinOff : Pin), pinned ? "Unpin" : "Pin"),
          Button(h, {
            tone: "quiet",
            disabled: saving || place.projects === null,
            focusableWhenDisabled: true,
            onPress: Message.Opened(),
          }).children(Icon(h, FolderInput), "Move"),
          place.project &&
            place.folder &&
            RenameFolder(h, {
              key: JSON.stringify([place.project, place.folder]),
              props: {
                owner: place.owner,
                project: place.project,
                folder: place.folder,
                compact: false,
              },
              onEmit: (event) => event,
            }),
        ),
        h.p.attr("role", "alert").class("text-sm text-danger empty:hidden").children(problem),
        moving &&
          MoveItemDialog(h, {
            key: "move",
            props: place,
            onEmit: { Closed: () => Message.Closed(), Moved: () => Message.Closed() },
          }),
      );
    },
  })
  .pipe(Component.provide(EditItem.layer));
