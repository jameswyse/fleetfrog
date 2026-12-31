import { Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Select } from "#/ui/Select.ts";
import { LibraryFolderPath, LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { CountItems } from "../libraryQueries.ts";
import { EditItem, EditOutcome } from "./EditItem.ts";
import { chosenFolder, FolderChoice, folderField, foldersIn, noFolder } from "./folderField.ts";

const { project: Project } = LibraryItem.fields;

export const ProjectChoices = Schema.NullOr(
  Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
);

const Message = UiSchema.TaggedEnum({
  Closed: {},
  ChoseProject: { project: Project },
  ChoseFolder: { folder: FolderChoice },
  Submitted: {},
  Finished: { outcome: EditOutcome },
});

const Events = UiSchema.TaggedEnum({ Closed: {}, Moved: {} });

export const MoveItemDialog = Html.component({
  name: "MoveItemDialog",
  props: Schema.Struct({
    owner: Schema.String,
    item: Schema.String,
    project: Project,
    folder: Schema.NullOr(LibraryFolderPath),
    projects: ProjectChoices,
    subject: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    project: Project,
    folder: FolderChoice,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    counts: {
      query: CountItems,
      args: ({ props: { owner } }) => ({ owner, text: Redacted.make("") }),
    },
  },
})
  .make({
    init: ({ props: { project, folder } }) => ({
      project,
      folder: { name: folder ?? "", isNew: false },
      problem: null,
    }),
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      ChoseProject: ($, { project }) => $.evolve({ project, folder: noFolder, problem: null }),
      ChoseFolder: ($, { folder }) => $.evolve({ folder, problem: null }),
      Submitted: ($) => {
        const { owner, item } = $.props;
        const { project, folder } = $.model;

        return $.evolve({ problem: null }).run(
          Command.map(
            EditItem.make({ owner, edit: { item, project, folder: chosenFolder(folder) } }),
            (outcome) => Message.Finished({ outcome }),
          ),
        );
      },
      Finished: ($, { outcome }) =>
        EditOutcome.match(outcome, {
          Changed: () => $.emit(Events.Moved()),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { project, folder, problem }) => {
      const { projects } = h.props;
      const saving = h.isRunning(EditItem);

      return Dialog(h, {
        key: "move",
        title: "Move item",
        subject: h.props.subject,
        open: true,
        dismissible: !saving,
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
                      .value(project ?? "")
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
              project !== null &&
                folderField(h, {
                  folders: foldersIn(loadedValue(h.queries.counts), project),
                  choice: folder,
                  onChange: (chosen) => Message.ChoseFolder({ folder: chosen }),
                }),
              h.p
                .key("problem")
                .attr("role", "alert")
                .class("text-sm text-danger empty:hidden")
                .children(problem),
              h.div
                .key("actions")
                .class("flex flex-wrap justify-end gap-2")
                .children(
                  Button(h, {
                    tone: "quiet",
                    disabled: saving,
                    onPress: Message.Closed(),
                  }).children("Cancel"),
                  Button(h, {
                    tone: "primary",
                    type: "submit",
                    disabled: saving,
                    focusableWhenDisabled: true,
                  }).children("Move item"),
                ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide([CountItems.layer, EditItem.layer]));
