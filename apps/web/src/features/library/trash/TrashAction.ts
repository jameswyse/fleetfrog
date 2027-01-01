import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";

import { ChangeItem, ChangeOutcome } from "./ChangeItem.ts";
import { RestoreItem } from "./RestoreItem.ts";
import { targetName, targetOf, TrashedEntry } from "./trashedEntry.ts";

const Message = UiSchema.TaggedEnum({
  Vanished: {},
  Cancelled: {},
  Confirmed: {},
  Erased: { outcome: ChangeOutcome },
  Restored: {},
  RestoreFailed: { problem: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Cancelled: {}, Removed: {} });

const feedback = notice("library-trash");

export const TrashAction = Html.component({
  name: "LibraryTrashAction",
  props: Schema.Struct({
    owner: Schema.String,
    action: Schema.Literals(["Restore", "Erase"]),
    entry: TrashedEntry,
    gone: Schema.Boolean,
  }),
  model: Schema.Struct({ erasing: Schema.Boolean }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ erasing: false }),
    onPropsChange: ({ action, gone }, previous) =>
      action === "Erase" && gone && !previous.gone ? Message.Vanished() : undefined,
    update: {
      Vanished: ($) => ($.model.erasing ? $ : $.emit(Events.Removed())),
      Cancelled: ($) => $.emit(Events.Cancelled()),
      Confirmed: ($) =>
        $.evolve({ erasing: true })
          .send(ToastProvider, feedback.cleared)
          .run(
            Command.map(
              ChangeItem.make({
                owner: $.props.owner,
                change: "EraseFromLibrary",
                target: targetOf($.props.entry),
              }),
              (outcome) => Message.Erased({ outcome }),
            ),
          ),
      Erased: ($, { outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: () =>
            $.send(
              ToastProvider,
              feedback.confirmed(`Permanently deleted ${targetName($.props.entry)}`),
            ).emit(Events.Removed()),
          Refused: ({ message }) =>
            $.send(ToastProvider, feedback.failed(message)).emit(Events.Cancelled()),
        }),
      Restored: ($) =>
        $.send(ToastProvider, feedback.confirmed("Restored " + targetName($.props.entry))).emit(
          Events.Removed(),
        ),
      RestoreFailed: ($, { problem }) =>
        $.send(ToastProvider, feedback.failed(problem)).emit(Events.Cancelled()),
    },
    view: (h, { erasing }) => {
      const { owner, action, entry } = h.props;
      const name = targetName(entry);
      const archived = entry.folder?.archived ?? 0;

      if (action === "Restore") {
        return RestoreItem(h, {
          key: "restore",
          props: { owner, target: targetOf(entry), name },
          onEmit: {
            Restored: () => Message.Restored(),
            Cancelled: () => Message.Cancelled(),
            Failed: ({ problem }) => Message.RestoreFailed({ problem }),
          },
        });
      }

      return Dialog(h, {
        key: "erase",
        title: `Permanently delete ${name}?`,
        describedBy: "library-erase-warning",
        open: true,
        onClose: Message.Cancelled(),
        dismissible: !erasing,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p
              .attr("id", "library-erase-warning")
              .children(
                entry.usedByOtherVersions &&
                  (entry.folder
                    ? "This also removes files from earlier versions of websites or folders. "
                    : "This also removes the file from earlier versions of websites or folders. "),
                archived > 0 &&
                  `${plural(archived, "archived item")} in this folder will stay in the Archive. `,
                "You can't undo this.",
              ),
            h.div.class("flex flex-wrap justify-end gap-2").children(
              Button(h, {
                tone: "quiet",
                disabled: erasing,
                focusableWhenDisabled: true,
                onPress: Message.Cancelled(),
              }).children("Cancel"),
              Button(h, {
                tone: "danger",
                disabled: erasing,
                focusableWhenDisabled: true,
                onPress: Message.Confirmed(),
              }).children("Delete permanently"),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
