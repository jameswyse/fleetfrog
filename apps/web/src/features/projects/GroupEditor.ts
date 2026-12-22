import { Schema } from "effect";
import { UiSchema, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { GroupColorPicker } from "#/ui/GroupColorPicker.ts";
import { DirectoryIcon, DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { GroupColor } from "@fleetfrog/protocol/domain/groupColor";

import { cancelButton } from "./cancelButton.ts";
import {
  action,
  Edit,
  EditorFeedback,
  EditorEvents,
  editorProps,
  Submission,
  input,
  primary,
} from "./directoryModel.ts";
import { IconPicker } from "./IconPicker.ts";

const Message = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  ChangedFeedback: { edit: EditorFeedback },
  Named: { name: Schema.String },
  Cancelled: {},
  Tinted: { color: Schema.NullOr(GroupColor) },
  ChangedConfirmation: { confirm: Schema.Boolean },
  SubmittedGroup: {},
  ConfirmedRemoval: {},
});

export const GroupEditor = Html.component({
  name: "GroupEditor",
  props: Schema.Struct({
    ...editorProps,
    original: Schema.NullOr(DirectoryGroup),
    confirm: Schema.Boolean,
  }),
  model: Schema.Struct({
    name: Schema.String,
    icon: DirectoryIcon,
    color: Schema.NullOr(GroupColor),
    confirm: Schema.Boolean,
  }),
  message: Message,
  events: EditorEvents,
  restore: false,
  children: ({ model, props }) => ({
    icons: Component.child(IconPicker, {
      props: { icon: model.icon, disabled: props.blocked, fallback: "folder" },
      onEmit: (event) => event,
    }),
  }),
}).make({
  init: ({ props: { original, confirm } }) => ({
    confirm,
    name: original?.name ?? "",
    color: original?.color ?? null,
    icon: original?.icon ?? null,
  }),
  update: {
    Named: ($, { name }) => $.evolve({ name }),
    ChangedIcon: ($, { icon }) =>
      $.evolve({ icon }).emit(EditorEvents.ChangedFeedback({ edit: Edit.Idle() })),
    ChangedFeedback: ($, { edit }) => $.emit(EditorEvents.ChangedFeedback({ edit })),
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    Tinted: ($, { color }) => $.evolve({ color }),
    ChangedConfirmation: ($, { confirm }) => $.evolve({ confirm }),
    SubmittedGroup: ($) => {
      const { original } = $.props;
      const { name, icon, color } = $.model;
      const group = { name: name.trim(), icon, color };

      return $.emit(
        EditorEvents.Submitted({
          submission: Submission.Directory({
            change: original
              ? { _tag: "EditGroup", ...group, id: original.id, revision: original.revision }
              : { _tag: "CreateGroup", ...group },
          }),
        }),
      );
    },
    ConfirmedRemoval: ($) => {
      const { snapshot, original } = $.props;

      return snapshot && original && $.model.confirm
        ? $.emit(
            EditorEvents.Submitted({
              submission: Submission.Directory({
                change: {
                  _tag: "DeleteGroup",
                  id: original.id,
                  revision: original.revision,
                  directoryRevision: snapshot.directory.revision,
                },
              }),
            }),
          )
        : $.model;
    },
  },
  view: (h, model) => {
    const { snapshot, blocked, original } = h.props;

    if (!snapshot) {
      return h.div();
    }

    if (model.confirm && original) {
      const count = snapshot.directory.appearances.filter(
        (item) => item.groupId === original.id,
      ).length;

      return h.div.class("space-y-4").children(
        h.p.children(`Delete “${original.name}”?`),
        h.p.children(
          count === 1
            ? "The project will move to Ungrouped."
            : count
              ? `All ${count} projects will move to Ungrouped.`
              : "This group is empty.",
        ),
        h.button
          .class(action)
          .disabled(blocked)
          .on("click", Message.ChangedConfirmation({ confirm: false }))
          .children("Cancel"),
        h.button
          .class("min-h-10 rounded-md bg-danger px-3 font-medium text-surface")
          .disabled(blocked)
          .on("click", Message.ConfirmedRemoval())
          .children("Delete group"),
      );
    }

    return h.form
      .class("grid min-w-0 gap-5")
      .on("submit", Message.SubmittedGroup())
      .children(
        h.label.class("font-medium").children(
          "Group name",
          h.input
            .class(input)
            .attrs({ required: "", maxlength: "60", pattern: ".*\\S.*", placeholder: "Work" })
            .disabled(blocked)
            .value(model.name)
            .on("input", ({ value }) => Message.Named({ name: value })),
        ),
        GroupColorPicker(h, {
          legend: "Background colour",
          value: model.color,
          disabled: blocked,
          onChoose: (color) => Message.Tinted({ color }),
        }),
        h.children.icons(),
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.button
            .class(primary)
            .attr("type", "submit")
            .disabled(blocked)
            .children(!original ? "Create group" : "Save changes"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
          original &&
            h.button
              .class("ml-auto min-h-10 px-2 font-medium text-danger")
              .attr("type", "button")
              .disabled(blocked)
              .on("click", Message.ChangedConfirmation({ confirm: true }))
              .children("Delete group"),
        ),
      );
  },
});
