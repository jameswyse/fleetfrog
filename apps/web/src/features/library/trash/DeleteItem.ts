import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Trash2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { ChangeItem, ChangeOutcome } from "./ChangeItem.ts";
import { ConfirmTrash, Deletion, moveToTrash } from "./ConfirmTrash.ts";

const Message = UiSchema.TaggedEnum({
  Requested: { deletion: Deletion },
  Cancelled: {},
  Finished: { outcome: ChangeOutcome },
});

const Events = UiSchema.TaggedEnum({ Deleted: { target: LibraryTarget } });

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
          : $.evolve({ problem: null }).run(
              Command.map(moveToTrash($.props.owner, deletion.target), (outcome) =>
                Message.Finished({ outcome }),
              ),
            ),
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
          ConfirmTrash(h, {
            key: "confirm",
            props: { owner: h.props.owner, deletion: confirming },
            onEmit: {
              Cancelled: () => Message.Cancelled(),
              Finished: ({ outcome }) => Message.Finished({ outcome }),
            },
          }),
      );
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
