import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Archive, Ellipsis, Trash2 } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { ArchiveItemDialog } from "./archive/ArchiveItemDialog.ts";
import { ChangeItem, ChangeOutcome, moveToTrash } from "./trash/ChangeItem.ts";

const Message = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  OpenedArchive: {},
  ClosedArchive: {},
  Unavailable: {},
  Archived: {},
  Trashed: { target: LibraryTarget },
  Finished: { outcome: ChangeOutcome },
});

const Events = UiSchema.TaggedEnum({ Archived: {}, Deleted: { target: LibraryTarget } });

const trigger = Html.ref("Library item actions", "button");

const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);

export const ItemMenu = Html.component({
  name: "ItemMenu",
  props: Schema.Struct({
    owner: Schema.String,
    item: LibraryTarget.fields.item,
    version: Schema.NullOr(Schema.Int),
    archivable: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    archiving: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ open: false, archiving: false, problem: null }),
    onPropsChange: (props, previous) =>
      previous.archivable && !props.archivable ? Message.Unavailable() : undefined,
    update: {
      Toggled: ($, { open }) => $.evolve({ open }),
      OpenedArchive: ($) => $.evolve({ open: false, archiving: true, problem: null }),
      ClosedArchive: ($) => $.evolve({ archiving: false }).run(focusTrigger),
      Unavailable: ($) => $.evolve({ archiving: false }),
      Archived: ($) => $.evolve({ archiving: false }).emit(Events.Archived()),
      Trashed: ($, { target }) =>
        $.evolve({ problem: null }).run(
          Command.map(moveToTrash($.props.owner, target), (outcome) =>
            Message.Finished({ outcome }),
          ),
        ),
      Finished: ($, { outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: ({ target }) => $.evolve({ open: false }).emit(Events.Deleted({ target })),
          Refused: ({ message }) =>
            $.model.open
              ? $.evolve({ open: false, problem: message }).run(focusTrigger)
              : $.evolve({ problem: message }),
        }),
    },
    view: (h, { open, archiving, problem }) => {
      const { owner, item, version, archivable } = h.props;
      const deleting = h.isRunning(ChangeItem);

      const trash = (name: string, target: LibraryTarget) =>
        MenuItem(h, Trash2, `Move ${name} to the trash`, Message.Trashed({ target }), {
          busy: deleting,
        });

      return h.div.class("contents").children(
        Menu(h, {
          key: "menu",
          label: "More actions",
          open,
          triggerRef: trigger,
          onOpenChange: (next) => Message.Toggled({ open: next }),
          triggerClass:
            "grid size-9 shrink-0 place-items-center rounded-md border border-line bg-surface text-ink hover:bg-surface-raised",
          trigger: [Icon(h, Ellipsis)],
          content: !open
            ? []
            : [
                archivable &&
                  MenuItem(h, Archive, "Archive item", Message.OpenedArchive(), {
                    busy: deleting,
                  }),
                archivable && h.div.key("divider").class("my-1 border-t border-line"),
                version !== null && trash(`version ${version}`, { item, version }),
                trash("item", { item, version: null }),
              ],
        }),
        h.p
          .attr("role", "alert")
          .class("w-full text-[0.8125rem] text-danger empty:hidden")
          .children(problem),
        archiving &&
          ArchiveItemDialog(h, {
            key: "archive",
            props: { owner, item },
            onEmit: {
              Closed: () => Message.ClosedArchive(),
              Archived: () => Message.Archived(),
            },
          }),
      );
    },
  })
  .pipe(Component.provide(ChangeItem.layer));
