import { Schema } from "effect";
import { UiSchema, Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { collapseIconPicker, LazyIconPicker, openingIconPicker } from "#/ui/LazyIconPicker.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { Select } from "#/ui/Select.ts";
import { DirectoryIcon } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { cancelButton } from "./cancelButton.ts";
import { icon as glyph } from "./directoryIcons.ts";
import {
  Edit,
  EditorFeedback,
  EditorEvents,
  editorProps,
  Submission,
  input,
  primary,
  type Snapshot,
  action,
  Page,
  Details,
} from "./directoryModel.ts";
import { repositoriesWithoutProject } from "./repositoriesWithoutProject.ts";

const Message = UiSchema.TaggedEnum({
  ChangedIcon: { icon: DirectoryIcon },
  ChangedFeedback: { edit: EditorFeedback },
  Named: { name: Schema.String },
  Cancelled: {},
  ToggledIcons: {},
  FailedAppearanceSave: {},
  ChoseGroup: { id: Schema.NullOr(Schema.String) },
  SubmittedDetails: {},
  RequestedDelete: {},
  RequestedRepositories: {},
});
type Message = typeof Message.Type;
const Model = Schema.Struct({ ...Details.fields, picking: Schema.Boolean });
type Model = typeof Model.Type;

function groupPicker(h: Html.H<Message>, model: Model, snapshot: Snapshot, blocked: boolean) {
  return h.label.class("font-medium").children(
    "Group",
    Select(h, {
      className: "mt-1 max-md:[&_select]:min-h-11",
      element: h.select
        .disabled(blocked)
        .value(model.groupId ?? "")
        .on("change", ({ value }) => Message.ChoseGroup({ id: value || null })),
      children: [
        h.option.attr("value", "").children("No group"),
        ...snapshot.directory.groups.map((group) =>
          h.option.attr("value", group.id).children(group.name),
        ),
      ],
    }),
  );
}

export const ProjectEditor = Html.component({
  name: "ProjectEditor",
  props: Schema.Struct({
    ...editorProps,
    appearanceFailed: Schema.Boolean,
    page: Schema.Union([Page.cases.Details, Page.cases.Create]),
  }),
  model: Model,
  message: Message,
  events: UiSchema.TaggedEnum({
    RequestedDelete: {},
    RequestedRepositories: { groupId: Details.fields.groupId },
    Cancelled: {},
    Submitted: { submission: Submission },
    ChangedFeedback: { edit: EditorFeedback },
  }),
  children: ({ model, props }) => ({
    icons: Component.child(LazyIconPicker, {
      props: { icon: model.icon, disabled: props.blocked, fallback: "project" },
      onEmit: {
        ChangedIcon: ({ icon }): Message => Message.ChangedIcon({ icon }),
        StartedReading: (): Message => Message.ChangedFeedback({ edit: Edit.Uploading() }),
        RefusedImage: ({ message }): Message =>
          Message.ChangedFeedback({ edit: Edit.Problem({ text: message }) }),
      },
    }),
  }),
}).make({
  init: ({ props: { page } }) => ({
    picking: false,
    ...(page._tag === "Details"
      ? {
          name: page.originalName,
          icon: page.originalAppearance?.icon ?? null,
          groupId: page.originalAppearance?.groupId ?? null,
        }
      : { name: "", icon: null, groupId: page.groupId }),
  }),
  onPropsChange: (props, prev) =>
    !prev.appearanceFailed && props.appearanceFailed ? Message.FailedAppearanceSave() : undefined,
  update: {
    FailedAppearanceSave: ($) => $.evolve({ picking: false }),
    Named: ($, { name }) => $.evolve({ name }),
    ChangedIcon: ($, { icon }) =>
      $.evolve({ icon }).emit(EditorEvents.ChangedFeedback({ edit: Edit.Idle() })),
    ChangedFeedback: ($, { edit }) => $.emit(EditorEvents.ChangedFeedback({ edit })),
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    ToggledIcons: ($) => $.evolve({ picking: !$.model.picking }),
    ChoseGroup: ($, { id }) => $.evolve({ groupId: id }),
    RequestedDelete: ($) => $.emit({ _tag: "RequestedDelete" }),
    RequestedRepositories: ($) =>
      $.emit({ _tag: "RequestedRepositories", groupId: $.model.groupId }),
    SubmittedDetails: ($) =>
      $.emit(
        EditorEvents.Submitted({
          submission: Submission.Details({
            name: $.model.name.trim(),
            icon: $.model.icon,
            groupId: $.model.groupId,
          }),
        }),
      ),
  },
  view: (h, model) => {
    const { snapshot, blocked, page } = h.props;

    if (!snapshot) {
      return h.div();
    }

    const creating = page._tag === "Create" && !page.created;

    return h.form
      .class("grid gap-4 text-left max-xs:grid-cols-1")
      .on("submit", Message.SubmittedDetails())
      .children(
        creating &&
          repositoriesWithoutProject(snapshot).length > 0 &&
          h.button
            .attr("type", "button")
            .disabled(blocked)
            .class(action + " -mx-2.5 justify-self-start")
            .on("click", Message.RequestedRepositories())
            .children(glyph(h, "branch"), "Create from repositories instead"),
        h.label.class("font-medium").children(
          "Project name",
          h.input
            .class(input)
            .attrs({
              name: "name",
              autofocus: page._tag === "Create" ? "" : undefined,
              required: "",
              maxlength: "100",
              pattern: ".*\\S.*",
              title: "Include at least one character that isn't a space.",
            })
            .value(model.name)
            .disabled(blocked)
            .on("input", ({ value }) => Message.Named({ name: value })),
        ),
        groupPicker(h, model, snapshot, blocked),
        h.div
          .class("rounded-xl border border-line bg-canvas/40")
          .onMount(collapseIconPicker())
          .children(
            h.button
              .attr("type", "button")
              .disabled(blocked)
              .attr("aria-expanded", model.picking ? "true" : "false")
              .class(
                "flex min-h-14 w-full items-center gap-3 px-3 text-left font-medium max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-2",
              )
              .on("click", Message.ToggledIcons())
              .children(
                h.span
                  .attr(
                    "data-color",
                    snapshot.directory.groups.find((g) => g.id === model.groupId)?.color ?? "none",
                  )
                  .class("group-mark grid size-9 place-items-center rounded-lg bg-fill")
                  .children(
                    PickedIcon(h, {
                      key: "icon",
                      icon: model.icon,
                      fallback: "project",
                      className: "size-5",
                    }),
                  ),
                "Project icon",
                h.span
                  .class("ml-auto text-accent-text")
                  .children(model.picking ? "Done" : "Choose icon"),
                glyph(h, model.picking ? "up" : "down"),
              ),
            model.picking &&
              h.div
                .class("border-t border-line p-3")
                .children(h.children.icons({ fallback: (result) => openingIconPicker(h, result) })),
          ),
        h.div.class("flex flex-wrap items-center justify-end gap-2 pt-1").children(
          page._tag === "Details" &&
            h.button
              .attr("type", "button")
              .class("mr-auto min-h-9 max-md:min-h-11 text-danger")
              .disabled(blocked)
              .on("click", Message.RequestedDelete())
              .children("Delete project"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
          h.button
            .class(primary)
            .attr("type", "submit")
            .disabled(blocked)
            .children(
              blocked
                ? creating
                  ? "Creating…"
                  : "Saving…"
                : creating
                  ? "Create project"
                  : "Save changes",
            ),
        ),
      );
  },
});
