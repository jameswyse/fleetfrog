import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowDownUp, ChevronDown, FolderPlus, Layers } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { Switch } from "#/ui/TextField.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import {
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { GridMode, EditGrid, layoutFailure, type GridEdit } from "./gridLayout.ts";
import { GroupDialog } from "./GroupDialog.ts";

const triggerClass =
  "inline-flex min-h-9 justify-center @max-[65rem]:px-2 items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised";

const sortWidth = "w-48 @max-[65rem]:w-42 @max-[52rem]:w-9";

const ownerId = "group-by-owner";
const groupsTrigger = Html.ref("Groups", "button");

const sorts = [
  { value: "name", label: "Name", description: "A to Z" },
  {
    value: "updated",
    label: "Recently updated",
    description: "Newest commit on any machine first",
  },
  {
    value: "attention",
    label: "Needs attention",
    description: "Problems, then changes, then out of sync",
  },
] as const satisfies ReadonlyArray<{
  readonly value: RepositorySort;
  readonly label: string;
  readonly description: string;
}>;

const Props = Schema.Struct({
  mode: Schema.optionalKey(GridMode),
  repositories: Schema.Array(Repository),
  layout: RepositoryLayout,
});

const Message = UiSchema.TaggedEnum({
  ChangedSortMenu: { open: Schema.Boolean },
  ChangedGroupsMenu: { open: Schema.Boolean },
  ChoseSort: { sort: RepositorySort },
  ToggledGroupByOwner: { groupByOwner: Schema.Boolean },
  OpenedNewGroup: { id: RepositoryGroupId },
  ClosedNewGroup: {},
  FailedChangeViewLayout: { error: Schema.String },
});

function changeView(edit: typeof GridEdit.Type) {
  return EditGrid.make({ edit }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: (error) => Message.FailedChangeViewLayout({ error: layoutFailure(error) }),
    }),
  );
}

export const ViewControls = Html.component({
  name: "ViewControls",
  props: Props,
  model: Schema.Struct({
    sortOpen: Schema.Boolean,
    groupsOpen: Schema.Boolean,
    groupId: Schema.NullOr(RepositoryGroupId),
    error: Schema.String,
  }),
  message: Message,
})
  .make({
    init: () => ({ sortOpen: false, groupsOpen: false, groupId: null, error: "" }),
    update: {
      ChangedSortMenu: ($, { open }) => $.evolve({ sortOpen: open }),
      ChangedGroupsMenu: ($, { open }) => $.evolve({ groupsOpen: open }),
      ChoseSort: ($, { sort }) =>
        $.evolve({ sortOpen: false, error: "" }).run(changeView({ _tag: "Sort", sort })),
      ToggledGroupByOwner: ($, { groupByOwner }) =>
        $.evolve({ error: "" }).run(changeView({ _tag: "GroupByOwner", groupByOwner })),
      OpenedNewGroup: ($, { id }) => $.evolve({ groupsOpen: false, groupId: id }),
      ClosedNewGroup: ($) =>
        $.evolve({ groupId: null }).run(HtmlCommand.focus(groupsTrigger, () => Component.noop)),
      FailedChangeViewLayout: ($, { error }) => $.evolve({ error }),
    },
    view: (h, { sortOpen, groupsOpen, groupId, error }) => {
      const { layout, repositories, mode } = h.props;
      const order = mode === "usage" ? "Highest cost first" : "Latest session first";
      const current = sorts.find(({ value }) => value === layout.sort) ?? sorts[0];

      const sortMenu = Menu(h, {
        key: "sort",
        label: `Sort: ${current.label}`,
        open: sortOpen,
        initialFocus: false,
        onOpenChange: (open) => Message.ChangedSortMenu({ open }),
        triggerClass: triggerClass + " " + sortWidth,
        trigger: [
          Icon(h, ArrowDownUp, "size-4 text-ink-muted"),
          h.span.class("truncate @max-[52rem]:sr-only").children(current.label),
          Icon(h, ChevronDown, "size-4 text-ink-muted @max-[65rem]:hidden"),
        ],
        content: !sortOpen
          ? []
          : [
              h.fieldset.children(
                h.legend
                  .class("px-3 pt-2 pb-1 text-xs font-medium text-ink-muted")
                  .children("Sort by"),
                sorts.map(({ value, label, description }) =>
                  h.label
                    .key(value)
                    .class(
                      "flex cursor-pointer items-start gap-2.5 rounded px-3 py-2 hover:bg-surface-raised has-focus-visible:outline-2 has-focus-visible:outline-accent",
                    )
                    .children(
                      h.input
                        .attrs({ type: "radio", name: "repository-sort", value })
                        .checked(layout.sort === value)
                        .on("change", Message.ChoseSort({ sort: value }))
                        .class("mt-0.5 size-4 shrink-0 accent-accent"),
                      h.span
                        .class("grid")
                        .children(
                          h.span.class("text-sm").children(label),
                          h.span.class("text-xs text-ink-muted").children(description),
                        ),
                    ),
                ),
              ),
            ],
      });

      const groupsMenu = Menu(h, {
        key: "groups",
        label: "Groups",
        open: groupsOpen,
        initialFocus: false,
        triggerRef: groupsTrigger,
        onOpenChange: (open) => Message.ChangedGroupsMenu({ open }),
        triggerClass,
        trigger: [
          Icon(h, Layers, "size-4 text-ink-muted"),
          h.span.class("@max-[65rem]:sr-only").children("Groups"),
          Icon(h, ChevronDown, "size-4 text-ink-muted @max-[65rem]:hidden"),
        ],
        content: !groupsOpen
          ? []
          : [
              MenuItem(h, FolderPlus, "New group…", () =>
                Message.OpenedNewGroup({
                  id: RepositoryGroupId.make(SecureRandom.uuidV4Unsafe()),
                }),
              ),
              h.div.class("my-1 border-t border-line"),
              h.div.class("flex items-start justify-between gap-3 px-3 py-2").children(
                h.label
                  .attr("for", ownerId)
                  .class("grid cursor-pointer")
                  .children(
                    h.span.class("text-sm").children("Group by owner"),
                    h.span
                      .attr("id", `${ownerId}-description`)
                      .class("text-xs text-ink-muted")
                      .children("A section for each user or organisation, after your own groups"),
                  ),
                Switch(h, {
                  id: ownerId,
                  checked: layout.groupByOwner,
                  label: "Group by owner",
                  descriptionId: `${ownerId}-description`,
                  onToggle: (groupByOwner) => Message.ToggledGroupByOwner({ groupByOwner }),
                }),
              ),
            ],
      });

      return h.div.class("contents").children(
        mode === "usage" || mode === "activity"
          ? h.span
              .class("flex h-9 items-center justify-center gap-2 text-sm font-medium " + sortWidth)
              .attr("title", order)
              .children(
                Icon(h, ArrowDownUp, "size-4 text-ink-muted"),
                h.span.class("@max-[52rem]:sr-only").children(order),
              )
          : sortMenu,
        groupsMenu,
        h.p.attr("role", "status").class("text-sm text-danger empty:hidden").children(error),
        groupId !== null &&
          GroupDialog(h, {
            key: groupId,
            props: {
              repositories,
              id: groupId,
              name: null,
              initialMembers: [],
            },
            onEmit: { Closed: () => Message.ClosedNewGroup() },
          }),
      );
    },
  })
  .pipe(Component.provide(EditGrid.layer));
