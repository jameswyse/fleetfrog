import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Pin, PinOff, PenLine } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";

import { EditEntry, UndoEdit } from "./EditEntry.ts";
import { Entry } from "./entry.ts";
import { Change, Organize, Outcome } from "./organize.ts";
import { UndoMove } from "./UndoMove.ts";

const Message = UiSchema.TaggedEnum({
  Edit: {},
  Closed: {},
  Saved: { undo: Schema.NullOr(UndoEdit) },
  Pin: {},
  ClosedUndo: {},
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
    editing: Schema.Boolean,
    undo: Schema.NullOr(UndoEdit),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ editing: false, undo: null, problem: null }),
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
      ClosedUndo: ($) => $.evolve({ undo: null }),
      Finished: ($, { result }) =>
        $.evolve({
          problem: result._tag === "Failed" ? result.problem : null,
        }),
    },
    view: (h, { editing, undo, problem }) => {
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
        undo &&
          UndoMove(h, {
            key: undo.change,
            props: {
              owner: h.props.owner,
              undo: undo.change,
              combined: undo.combined,
              projects: h.props.projects,
              inline: true,
            },
            onEmit: () => Message.ClosedUndo(),
          }),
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
