import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";

import { EditEntry } from "./EditEntry.ts";
import { Change, Organize, Outcome } from "./organize.ts";
import { RestoreLocation } from "./RestoreLocation.ts";
import { OpenEntry } from "./treeQueries.ts";

import type { LibraryOpened } from "@fleetfrog/protocol/library/libraryEntries";

const Operation = Schema.Literals(["Move", "Restore", "Unarchive"]);

const operationFor = (opened: LibraryOpened) =>
  opened.trashedAt ? "Restore" : opened.entry.archived ? "Unarchive" : "Move";

const Message = UiSchema.TaggedEnum({
  Retry: {},
  Undo: {},
  Finished: { result: Outcome },
  Picked: { id: Schema.String },
  Cancelled: {},
  Unavailable: {},
  Opened: { id: Schema.String, operation: Operation },
  Saved: {},
  Dismissed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const checkUndo = (
  { owner, undo }: { owner: string; undo: string },
  submitted: string | null = null,
) =>
  Command.map(
    Organize.make({
      owner,
      action: Change.Undo({ undo }),
      previewOnly: true,
      ...(submitted !== null && { change: submitted }),
    }),
    (result) => Message.Finished({ result }),
  );

export const UndoMove = Html.component({
  name: "UndoLibraryMove",
  props: Schema.Struct({
    owner: Schema.String,
    undo: Schema.String,
    combined: Schema.Boolean,
    projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    inline: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    result: Schema.NullOr(Outcome),
    submitted: Schema.NullOr(Schema.String),
    selected: Schema.NullOr(Schema.String),
    operation: Schema.NullOr(Operation),
    unavailable: Schema.Boolean,
    moved: Schema.Array(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    entry: {
      query: OpenEntry,
      dropPrevious: true,
      onChange: (result) => {
        const opened = loadedValue(result);

        if (!opened) {
          return AsyncResult.isFailure(result) ? Message.Unavailable() : undefined;
        }

        return Message.Opened({
          id: opened.entry.id,
          operation: operationFor(opened),
        });
      },
      args: ({ props, model }) =>
        model.selected ? { owner: props.owner, id: model.selected } : undefined,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        result: null,
        submitted: null,
        selected: null,
        operation: null,
        unavailable: false,
        moved: [],
      }).run(checkUndo($.props)),
    update: {
      Retry: ($) => $.run(checkUndo($.props, $.model.submitted)),
      Undo: ($) => {
        const submitted = $.model.submitted ?? SecureRandom.uuidV4Unsafe();

        return $.evolve({ submitted }).run(
          Command.map(
            Organize.make({
              owner: $.props.owner,
              action: Change.Undo({ undo: $.props.undo }),
              change: submitted,
              accepted: $.model.result?._tag === "Confirm" ? $.model.result.readers : [],
            }),
            (result) => Message.Finished({ result }),
          ),
        );
      },
      Finished: ($, { result }) =>
        result._tag === "Changed" ? $.emit(Events.Closed()) : $.evolve({ result }),
      Picked: ($, { id }) => $.evolve({ selected: id, operation: null, unavailable: false }),
      Opened: ($, { id, operation }) =>
        $.model.selected === id && !$.model.operation ? $.evolve({ operation }) : $.model,
      Unavailable: ($) => $.evolve({ selected: null, unavailable: true }),
      Cancelled: ($) => $.evolve({ selected: null }),
      Saved: ($) => {
        const { selected, result, moved } = $.model;

        return selected &&
          result?._tag === "Failed" &&
          result.back &&
          result.back.entries.some((e) => e.id !== selected && !moved.includes(e.id))
          ? $.evolve({ selected: null, moved: [...moved, selected] })
          : $.emit(Events.Closed());
      },
      Dismissed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { result, selected, moved, unavailable, operation: started }) => {
      const { owner, projects, inline } = h.props;
      const busy = h.isRunning(Organize);
      const back = result?._tag === "Failed" ? result.back : null;
      const remaining = back?.entries.filter((e) => !moved.includes(e.id)) ?? [];
      const target = remaining.find((e) => e.id === selected);
      const opened = loadedValue(h.queries.entry);
      const entry = opened?.entry;
      const operation = started ?? (opened && operationFor(opened));
      const sharing = result?._tag === "Confirm" && result.readers.length > 0;

      const undoLabel = h.props.combined
        ? "Undo changes"
        : inline && !sharing
          ? "Undo move"
          : "Undo";

      const multiple = back && back.entries.length > 1;

      return h.div
        .class(
          "flex min-w-0 flex-wrap items-center gap-2 text-sm",
          !inline && "sticky top-16 z-10 rounded-md bg-surface px-4 py-2 shadow-sm",
        )
        .children(
          h.span
            .attr("role", "status")
            .class("min-w-0 wrap-anywhere")
            .children(
              result?._tag === "Failed" ? result.problem : sharing ? result.message : "Moved",
            ),
          result?._tag === "Failed" &&
            result.retryable &&
            Button(h, { onPress: Message.Retry(), disabled: busy }).children("Try again"),
          result?._tag === "Confirm" &&
            Button(h, { onPress: Message.Undo(), disabled: busy }).children(
              sharing ? undoLabel + " and share" : undoLabel,
            ),
          multiple &&
            h.ul.class("max-h-[35dvh] w-full space-y-1 overflow-y-auto md:order-2").children(
              remaining.map(({ id, name, to }) =>
                h.li
                  .key(id)
                  .class("flex items-center gap-3")
                  .children(
                    h.div
                      .class("min-w-0 flex-1 wrap-anywhere")
                      .children(
                        h.p.class("font-medium").children(name),
                        h.p.class("text-ink-muted").children(to.path.join(" / ")),
                      ),
                    Button(h, { onPress: Message.Picked({ id }) })
                      .attr("aria-label", "Move back " + name + " to " + to.path.join(" / "))
                      .children("Move back"),
                  ),
              ),
            ),
          back &&
            !multiple &&
            Button(h, { onPress: Message.Picked({ id: back.entries[0].id }) }).children(
              "Move back",
            ),
          Button(h, {
            tone: "quiet",
            className: multiple ? "-ms-3 md:ms-auto md:order-1" : "",
            onPress: Message.Dismissed(),
            disabled: busy,
          }).children("Dismiss"),
          unavailable &&
            h.p
              .attr("role", "alert")
              .class("text-danger")
              .children("Couldn't open this item. Check the Library and try again."),
          target &&
            entry &&
            entry.id === target.id &&
            operation &&
            (operation !== "Move"
              ? RestoreLocation(h, {
                  key: target.id,
                  props: {
                    owner,
                    target: { id: entry.id, _tag: operation },
                    previous: { folder: target.to.folder, name: entry.name },
                  },
                  onEmit: { Closed: () => Message.Cancelled(), Restored: () => Message.Saved() },
                })
              : EditEntry(h, {
                  key: target.id,
                  props: {
                    owner,
                    projects,
                    entry,
                    place: entry.parent ? { folder: entry.parent } : null,
                    initialFolder: target.to.folder,
                  },
                  onEmit: {
                    Closed: () =>
                      !h.patched.entry && entry.parent === target.to.folder
                        ? Message.Saved()
                        : Message.Cancelled(),
                    Saved: ({ undo }) => (undo ? Message.Saved() : Message.Cancelled()),
                  },
                })),
        );
    },
  })
  .pipe(Component.provide([Organize.layer, OpenEntry.layer]));
