import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Trash2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { ChangeItem, ChangeOutcome, moveToTrash } from "./ChangeItem.ts";

const Message = UiSchema.TaggedEnum({
  Requested: { target: LibraryTarget },
  Finished: { outcome: ChangeOutcome },
});

const Events = UiSchema.TaggedEnum({ Deleted: { target: LibraryTarget } });

export const DeleteItem = Html.component({
  name: "DeleteItem",
  props: Schema.Struct({
    owner: Schema.String,
    item: LibraryTarget.fields.item,
    version: Schema.NullOr(Schema.Int),
  }),
  model: Schema.Struct({ problem: Schema.NullOr(Schema.String) }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ problem: null }),
    update: {
      Requested: ($, { target }) =>
        $.evolve({ problem: null }).run(
          Command.map(moveToTrash($.props.owner, target), (outcome) =>
            Message.Finished({ outcome }),
          ),
        ),
      Finished: ($, { outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: ({ target }) => $.emit(Events.Deleted({ target })),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { problem }) => {
      const { item, version } = h.props;
      const deleting = h.isRunning(ChangeItem);

      const choice = (name: string, target: LibraryTarget) =>
        Button(h, {
          tone: "quiet",
          disabled: deleting,
          focusableWhenDisabled: true,
          onPress: Message.Requested({ target }),
        }).children(Icon(h, Trash2), `Move ${name} to the trash`);

      return h.div.children(
        h.div
          .class("flex flex-wrap gap-1")
          .children(
            version !== null && choice(`version ${version}`, { item, version }),
            choice("item", { item, version: null }),
          ),
        h.p
          .attr("role", "alert")
          .class("px-3 text-[0.8125rem] text-danger empty:hidden")
          .children(problem),
      );
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
