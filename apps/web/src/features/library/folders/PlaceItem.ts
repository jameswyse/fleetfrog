import { Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FolderInput, Pin, PinOff } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { Select } from "#/ui/Select.ts";
import { LibraryFolder, LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { CountItems } from "../libraryQueries.ts";
import { EditItem, EditOutcome } from "./EditItem.ts";
import { chosenFolder, FolderChoice, folderField, foldersIn, noFolder } from "./folderField.ts";

const { project: Project } = LibraryItem.fields;

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  ChoseProject: { project: Project },
  ChoseFolder: { folder: FolderChoice },
  Submitted: {},
  TogglePinned: {},
  Finished: { outcome: EditOutcome },
});

const Draft = Schema.Struct({ project: Project, folder: FolderChoice });

export const PlaceItem = Html.component({
  name: "PlaceItem",
  props: Schema.Struct({
    owner: Schema.String,
    item: Schema.String,
    project: Project,
    folder: Schema.NullOr(LibraryFolder),
    pinned: Schema.Boolean,
    projects: Schema.NullOr(
      Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    ),
  }),
  model: Schema.Struct({
    draft: Schema.NullOr(Draft),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    counts: {
      query: CountItems,
      args: ({ props: { owner }, model: { draft } }) =>
        draft === null ? undefined : { owner, text: Redacted.make("") },
    },
  },
})
  .make({
    init: () => ({ draft: null, problem: null }),
    update: {
      Opened: ($) => {
        const { project, folder } = $.props;

        return $.evolve({
          draft: { project, folder: { name: folder ?? "", isNew: false } },
          problem: null,
        });
      },
      Closed: ($) => $.evolve({ draft: null, problem: null }),
      ChoseProject: ($, { project }) =>
        $.evolve({ draft: { project, folder: noFolder }, problem: null }),
      ChoseFolder: ($, { folder }) =>
        $.evolve({ draft: (draft) => draft && { ...draft, folder }, problem: null }),
      Submitted: ($) => {
        const { draft } = $.model;
        const { owner, item } = $.props;

        return draft === null
          ? $.model
          : $.evolve({ problem: null }).run(
              Command.map(
                EditItem.make({
                  owner,
                  edit: { item, project: draft.project, folder: chosenFolder(draft.folder) },
                }),
                (outcome) => Message.Finished({ outcome }),
              ),
            );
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
          Changed: () => $.evolve({ draft: null }),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { draft, problem }) => {
      const { pinned, projects } = h.props;
      const saving = h.isRunning(EditItem);
      const alert = h.p.attr("role", "alert").class("text-sm text-danger empty:hidden");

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
            disabled: saving || projects === null,
            focusableWhenDisabled: true,
            onPress: Message.Opened(),
          }).children(Icon(h, FolderInput), "Move"),
        ),
        draft === null && alert.key("problem").children(problem),
        draft !== null &&
          Dialog(h, {
            key: "move",
            title: "Move item",
            open: true,
            onClose: Message.Closed(),
            content: [
              h.form
                .on("submit", Message.Submitted())
                .class("space-y-4 text-sm")
                .children(
                  h.label
                    .key("project")
                    .class("block font-medium")
                    .children(
                      "Project",
                      Select(h, {
                        className: "mt-1.5 font-normal",
                        element: h.select
                          .attr("name", "project")
                          .value(draft.project ?? "")
                          .on("change", ({ value }) =>
                            Message.ChoseProject({ project: value || null }),
                          ),
                        children: [
                          h.option.key("none").attr("value", "").children("No project"),
                          ...(projects ?? []).map(({ id, name }) =>
                            h.option.key(id).attr("value", id).children(name),
                          ),
                        ],
                      }),
                    ),
                  draft.project !== null &&
                    folderField(h, {
                      folders: foldersIn(loadedValue(h.queries.counts), draft.project),
                      choice: draft.folder,
                      onChange: (folder) => Message.ChoseFolder({ folder }),
                    }),
                  alert.key("problem").children(problem),
                  h.div
                    .key("actions")
                    .class("flex flex-wrap justify-end gap-2")
                    .children(
                      Button(h, { tone: "quiet", onPress: Message.Closed() }).children("Cancel"),
                      Button(h, {
                        tone: "primary",
                        type: "submit",
                        disabled: saving,
                        focusableWhenDisabled: true,
                      }).children("Move item"),
                    ),
                ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide([CountItems.layer, EditItem.layer]));
