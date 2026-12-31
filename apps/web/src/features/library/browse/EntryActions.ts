import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Pin, PinOff, PenLine } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";

import { EditEntry } from "./EditEntry.ts";
import { Entry } from "./entry.ts";
import { Change, Organize, Outcome, Confirmation } from "./organize.ts";

const Message = UiSchema.TaggedEnum({
  Edit: {},
  Closed: {},
  Saved: { undo: Schema.NullOr(Schema.String) },
  Pin: {},
  Undo: {},
  Finished: { result: Outcome },
});

export const EntryActions = Html.component({
  name: "EntryActions",
  props: Schema.Struct({
    owner: Schema.String,
    entry: Entry,
    projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
  model: Schema.Struct({
    confirmation: Schema.NullOr(Confirmation),
    editing: Schema.Boolean,
    undo: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ confirmation: null, editing: false, undo: null, problem: null }),
    update: {
      Edit: ($) => $.evolve({ editing: true, problem: null }),
      Closed: ($) => $.evolve({ editing: false }),
      Saved: ($, { undo }) => $.evolve({ editing: false, undo }),
      Pin: ($) =>
        $.run(
          Command.map(
            Organize.make({
              owner: $.props.owner,
              action: Change.Apply({
                steps: [{ _tag: "Pin", id: $.props.entry.id, pinned: !$.props.entry.pinned }],
              }),
            }),
            (result) => Message.Finished({ result }),
          ),
        ),
      Undo: ($) =>
        $.model.confirmation
          ? $.run(
              Command.map(
                Organize.make({
                  owner: $.props.owner,
                  action: $.model.confirmation.action,
                  accepted: $.model.confirmation.readers,
                }),
                (result) => Message.Finished({ result }),
              ),
            )
          : $.model.undo
            ? $.evolve({ undo: null }).run(
                Command.map(
                  Organize.make({
                    owner: $.props.owner,
                    action: Change.Undo({ undo: $.model.undo }),
                  }),
                  (result) => Message.Finished({ result }),
                ),
              )
            : $.model,
      Finished: ($, { result }) =>
        $.evolve({
          confirmation: result._tag === "Confirm" ? result : null,
          problem: result._tag === "Failed" ? result.problem : null,
        }),
    },
    view: (h, { editing, undo, problem, confirmation }) => {
      const { entry } = h.props;

      return h.div.class("flex flex-wrap items-center gap-1").children(
        Button(h, { tone: "quiet", onPress: Message.Edit() })
          .attr("aria-label", entry.folder ? "Edit folder" : "Edit file details")
          .children(Icon(h, PenLine), "Edit"),
        Button(h, {
          tone: "quiet",
          disabled: h.isRunning(Organize),
          onPress: Message.Pin(),
        }).children(Icon(h, entry.pinned ? PinOff : Pin), entry.pinned ? "Unpin" : "Pin"),
        confirmation && h.span.attr("role", "status").children(confirmation.message),
        confirmation && Button(h, { onPress: Message.Undo() }).children("Move and share"),
        undo && Button(h, { onPress: Message.Undo() }).children("Undo move"),
        problem && h.p.attr("role", "alert").class("text-danger").children(problem),
        editing &&
          EditEntry(h, {
            key: "edit",
            props: { ...h.props, place: entry.parent ? { folder: entry.parent } : null },
            onEmit: (e) => e,
          }),
      );
    },
  })
  .pipe(Component.provide(Organize.layer));
