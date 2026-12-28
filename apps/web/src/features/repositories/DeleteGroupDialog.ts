import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { plural } from "#/ui/plural.ts";
import { RepositoryGroup, RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

import { EditGrid, layoutFailure, Aliases } from "./gridLayout.ts";

const Props = Schema.Struct({
  group: RepositoryGroup,
  layout: RepositoryLayout,
  aliases: Schema.optionalKey(Aliases),
});

const Message = UiSchema.TaggedEnum({
  Closed: {},
  RequestedDelete: {},
  Deleted: {},
  Failed: { error: Schema.String },
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

export const DeleteGroupDialog = Html.component({
  name: "DeleteGroupDialog",
  props: Props,
  model: Schema.Struct({
    deleting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ deleting: false, error: null }),
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      RequestedDelete: ($) =>
        $.model.deleting
          ? $.model
          : $.evolve({ deleting: true, error: null }).run(
              EditGrid.make({
                edit: { _tag: "Delete", id: $.props.group.id },
                aliases: $.props.aliases ?? [],
              }).pipe(
                Command.match({
                  onFailure: (error) => Message.Failed({ error: layoutFailure(error) }),
                  onSuccess: () => Message.Deleted(),
                }),
              ),
            ),
      Deleted: ($) => $.emit(Events.Closed()),
      Failed: ($, { error }) => $.evolve({ deleting: false, error }),
    },
    view: (h, { deleting, error }) => {
      const { group, layout } = h.props;
      const destination = layout.groupByOwner ? "their owners' sections" : "Ungrouped";

      return Dialog(h, {
        key: "delete-group",
        open: true,
        title: `Delete the ${group.name} group?`,
        onClose: Message.Closed(),
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p(
              group.repositories.length === 0
                ? "The group is empty, so nothing else changes."
                : `Its ${plural(group.repositories.length, "repository", "repositories")} move to ${destination}. Nothing changes on your machines.`,
            ),
            h.p.attr("role", "status").class("text-danger").children(error),
            h.div.class("flex flex-wrap justify-end gap-3").children(
              Button(h, { onPress: Message.Closed() }).children("Cancel"),
              Button(h, {
                tone: "danger",
                disabled: deleting,
                onPress: Message.RequestedDelete(),
              }).children(deleting ? "Deleting…" : "Delete group"),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(EditGrid.layer));
