import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Trash2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { ChangeItem, ChangeOutcome } from "./ChangeItem.ts";

const Deletion = Schema.Struct({
  target: LibraryTarget,
  name: Schema.String,
  results: Schema.Array(Schema.String),
});
type Deletion = typeof Deletion.Type;

const Message = UiSchema.TaggedEnum({
  Requested: { deletion: Deletion },
  Confirmed: { target: LibraryTarget },
  Cancelled: {},
  Finished: { outcome: ChangeOutcome },
});

const Events = UiSchema.TaggedEnum({ Deleted: { target: LibraryTarget } });

function deleteTarget(owner: string, target: LibraryTarget) {
  return Command.map(ChangeItem.make({ owner, change: "TrashFromLibrary", target }), (outcome) =>
    Message.Finished({ outcome }),
  );
}

export const DeleteItem = Html.component({
  name: "DeleteItem",
  props: Schema.Struct({
    owner: Schema.String,
    item: LibraryTarget.fields.item,
    version: Schema.NullOr(Schema.Int),
    versionResults: Schema.Array(Schema.String),
    itemResults: Schema.Array(Schema.String),
  }),
  model: Schema.Struct({
    confirming: Schema.NullOr(Deletion),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ confirming: null, problem: null }),
    update: {
      Requested: ($, { deletion }) =>
        deletion.results.length > 0
          ? $.evolve({ confirming: deletion, problem: null })
          : $.evolve({ problem: null }).run(deleteTarget($.props.owner, deletion.target)),
      Confirmed: ($, { target }) => $.run(deleteTarget($.props.owner, target)),
      Cancelled: ($) => $.evolve({ confirming: null }),
      Finished: ($, { outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: ({ target }) => $.evolve({ confirming: null }).emit(Events.Deleted({ target })),
          Refused: ({ message }) => $.evolve({ confirming: null, problem: message }),
        }),
    },
    view: (h, { confirming, problem }) => {
      const { item, version, versionResults, itemResults } = h.props;
      const deleting = h.isRunning(ChangeItem);

      const choice = (deletion: Deletion) =>
        Button(h, {
          tone: "quiet",
          disabled: deleting,
          focusableWhenDisabled: true,
          onPress: Message.Requested({ deletion }),
        }).children(Icon(h, Trash2), `Move ${deletion.name} to the trash`);

      return h.div.children(
        h.div.class("flex flex-wrap gap-1").children(
          version !== null &&
            choice({
              target: { item, version },
              name: `version ${version}`,
              results: versionResults,
            }),
          choice({ target: { item, version: null }, name: "item", results: itemResults }),
        ),
        h.p
          .attr("role", "alert")
          .class("px-3 text-[0.8125rem] text-danger empty:hidden")
          .children(problem),
        confirming !== null &&
          Dialog(h, {
            key: "confirm",
            title: `Move ${confirming.name} to the trash?`,
            open: true,
            onClose: Message.Cancelled(),
            content: [
              h.div.class("space-y-4 text-sm").children(
                h.p.children(
                  confirming.results.length === 1
                    ? "A result points to it:"
                    : `${confirming.results.length.toLocaleString()} results point to it:`,
                ),
                h.ul
                  .class("list-disc space-y-1 ps-5 wrap-anywhere")
                  .children(
                    confirming.results.map((title, index) =>
                      h.li.key(String(index)).attr("dir", "auto").children(title),
                    ),
                  ),
                h.p.children(
                  "Restore it from Trash within 30 days. After that, the linked files are permanently deleted.",
                ),
                h.div.class("flex flex-wrap justify-end gap-2").children(
                  Button(h, { tone: "quiet", onPress: Message.Cancelled() }).children("Cancel"),
                  Button(h, {
                    tone: "danger",
                    disabled: deleting,
                    focusableWhenDisabled: true,
                    onPress: Message.Confirmed({ target: confirming.target }),
                  }).children(`Move ${confirming.name} to the trash`),
                ),
              ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
