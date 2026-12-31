import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { Change, Confirmation, Organize, Outcome, RestoreTarget } from "../browse/organize.ts";
import { RestoreLocation } from "../browse/RestoreLocation.ts";

const Message = UiSchema.TaggedEnum({
  Finished: { outcome: Outcome },
  Accepted: {},
  Cancelled: {},
  Restored: {},
});

const Events = UiSchema.TaggedEnum({
  Failed: { problem: Schema.String },
  Cancelled: {},
  Restored: {},
});

const restore = (
  owner: string,
  { item, version }: LibraryTarget,
  accepted: readonly string[] = [],
) =>
  Command.map(
    Organize.make({
      owner,
      action: Change.Apply({
        steps: [{ _tag: "Restore", id: item, ...(version !== null && { version }) }],
      }),
      accepted,
    }),
    (outcome) => Message.Finished({ outcome }),
  );

export const RestoreItem = Html.component({
  name: "RestoreLibraryItem",
  props: Schema.Struct({ owner: Schema.String, target: LibraryTarget, name: Schema.String }),
  model: Schema.Struct({
    confirmation: Schema.NullOr(Confirmation),
    elsewhere: Schema.NullOr(RestoreTarget),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: ($) =>
      $.set({ confirmation: null, elsewhere: null }).run(restore($.props.owner, $.props.target)),
    update: {
      Finished: ($, { outcome }) =>
        Outcome.match(outcome, {
          Changed: () => $.emit(Events.Restored()),
          Confirm: (confirmation) => $.evolve({ confirmation }),
          Failed: ({ problem, restore: elsewhere }) =>
            elsewhere && $.props.target.version === null
              ? $.evolve({ elsewhere, confirmation: null })
              : $.emit(Events.Failed({ problem })),
        }),
      Accepted: ($) => $.run(restore($.props.owner, $.props.target, $.model.confirmation?.readers)),
      Cancelled: ($) => $.emit(Events.Cancelled()),
      Restored: ($) => $.emit(Events.Restored()),
    },
    view: (h, { confirmation, elsewhere }) => {
      const busy = h.isRunning(Organize);

      if (elsewhere) {
        return RestoreLocation(h, {
          key: "location",
          props: { owner: h.props.owner, target: elsewhere },
          onEmit: { Closed: () => Message.Cancelled(), Restored: () => Message.Restored() },
        });
      }

      return h.div.class("contents").children(
        confirmation &&
          Dialog(h, {
            key: "share",
            title: "Restore " + h.props.name + "?",
            describedBy: "restore-readers",
            open: true,
            dismissible: !busy,
            onClose: Message.Cancelled(),
            content: [
              h.p
                .attr("id", "restore-readers")
                .attr("role", "status")
                .class("text-sm wrap-anywhere")
                .children(confirmation.message),
              h.div.class("mt-4 flex justify-end gap-2").children(
                Button(h, {
                  tone: "quiet",
                  disabled: busy,
                  onPress: Message.Cancelled(),
                }).children("Cancel"),
                Button(h, {
                  tone: "primary",
                  disabled: busy,
                  focusableWhenDisabled: true,
                  onPress: Message.Accepted(),
                }).children("Restore and share"),
              ),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide(Organize.layer));
