import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { ChangeItem, ChangeOutcome } from "./ChangeItem.ts";

export const Deletion = Schema.Struct({
  target: LibraryTarget,
  name: Schema.String,
  results: Schema.Array(Schema.String),
});
export type Deletion = typeof Deletion.Type;

export const moveToTrash = (owner: string, target: LibraryTarget) =>
  ChangeItem.make({ owner, change: "TrashFromLibrary", target });

const Message = UiSchema.TaggedEnum({
  Confirmed: {},
  Cancelled: {},
  Finished: { outcome: ChangeOutcome },
});

const Events = UiSchema.TaggedEnum({ Cancelled: {}, Finished: { outcome: ChangeOutcome } });

export const ConfirmTrash = Html.component({
  name: "ConfirmTrash",
  props: Schema.Struct({
    owner: Schema.String,
    deletion: Deletion,
    subject: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
})
  .make({
    init: () => null,
    update: {
      Confirmed: ($) =>
        $.run(
          Command.map(moveToTrash($.props.owner, $.props.deletion.target), (outcome) =>
            Message.Finished({ outcome }),
          ),
        ),
      Cancelled: ($) => $.emit(Events.Cancelled()),
      Finished: ($, { outcome }) => $.emit(Events.Finished({ outcome })),
    },
    view: (h) => {
      const { name, results } = h.props.deletion;
      const moving = h.isRunning(ChangeItem);

      return Dialog(h, {
        key: "confirm",
        title: `Move ${name} to the trash?`,
        subject: h.props.subject,
        open: true,
        dismissible: !moving,
        onClose: Message.Cancelled(),
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p.children(
              results.length === 1
                ? "A result points to it:"
                : `${results.length.toLocaleString()} results point to it:`,
            ),
            h.ul
              .class("list-disc space-y-1 ps-5 wrap-anywhere")
              .children(
                results.map((title, index) =>
                  h.li.key(String(index)).attr("dir", "auto").children(title),
                ),
              ),
            h.p.children(
              "Restore it from Trash within 30 days. After that, the linked files are permanently deleted.",
            ),
            h.div.class("flex flex-wrap justify-end gap-2").children(
              Button(h, { tone: "quiet", disabled: moving, onPress: Message.Cancelled() }).children(
                "Cancel",
              ),
              Button(h, {
                tone: "danger",
                disabled: moving,
                focusableWhenDisabled: true,
                onPress: Message.Confirmed(),
              }).children(`Move ${name} to the trash`),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
