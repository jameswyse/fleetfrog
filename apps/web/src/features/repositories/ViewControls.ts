import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, FolderPlus, Settings2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { Switch } from "#/ui/TextField.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import {
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { menuDivider, menuLegend, toolClass } from "../overview/overviewMenus.ts";
import { EditGrid, layoutFailure, type GridEdit } from "./gridLayout.ts";
import { GroupDialog } from "./GroupDialog.ts";

const ownerId = "group-by-owner";
const trigger = Html.ref("Repository view options", "button");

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
  repositories: Schema.Array(Repository),
  layout: RepositoryLayout,
  archived: Schema.Int,
  sessions: Schema.optionalKey(Schema.Boolean),
});

const Events = UiSchema.TaggedEnum({ ToggledSessions: {} });

const Message = UiSchema.TaggedEnum({
  ToggledSessions: {},
  ChangedMenu: { open: Schema.Boolean },
  ChoseSort: { sort: RepositorySort },
  ToggledGroupByOwner: { groupByOwner: Schema.Boolean },
  OpenedNewGroup: { id: RepositoryGroupId },
  ClosedNewGroup: {},
  FailedChangeViewLayout: { error: Schema.String },
});

const layoutChange = notice("repository-layout");

function changeView(edit: typeof GridEdit.Type) {
  return EditGrid.make({ edit }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: (error) => Message.FailedChangeViewLayout({ error: layoutFailure(error) }),
    }),
  );
}

export function repositoryViewMenu<M>(
  h: Html.H<M>,
  options: {
    readonly open: boolean;
    readonly sort: RepositorySort;
    readonly onOpenChange: (open: boolean) => M;
    readonly onSort: (sort: RepositorySort) => M;
    readonly extra?: View.Children<M, never>;
  },
) {
  const { open, sort, onOpenChange, onSort, extra } = options;

  return Menu(h, {
    key: "view",
    label: "View options",
    open,
    initialFocus: false,
    triggerRef: trigger,
    onOpenChange,
    triggerClass: toolClass(false),
    trigger: [Icon(h, Settings2), h.span.class("max-md:hidden").children("View")],
    content: !open
      ? []
      : [
          h.fieldset.children(
            h.legend.class(menuLegend).children("Sort by"),
            sorts.map(({ value, label, description }) =>
              h.label
                .key(value)
                .class(
                  "flex cursor-pointer items-start gap-2.5 rounded px-3 py-2 hover:bg-surface-raised has-focus-visible:outline-2 has-focus-visible:outline-accent",
                )
                .children(
                  h.input
                    .attrs({ type: "radio", name: "repository-sort", value })
                    .checked(sort === value)
                    .on("change", onSort(value))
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
          ...(extra ?? []),
        ],
  });
}

export const ViewControls = Html.component({
  name: "ViewControls",
  props: Props,
  model: Schema.Struct({
    open: Schema.Boolean,
    groupId: Schema.NullOr(RepositoryGroupId),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ open: false, groupId: null }),
    update: {
      ToggledSessions: ($) => $.evolve({ open: false }).emit(Events.ToggledSessions()),
      ChangedMenu: ($, { open }) => $.evolve({ open }),
      ChoseSort: ($, { sort }) =>
        $.evolve({ open: false })
          .send(ToastProvider, layoutChange.cleared)
          .run(changeView({ _tag: "Sort", sort })),
      ToggledGroupByOwner: ($, { groupByOwner }) =>
        $.send(ToastProvider, layoutChange.cleared).run(
          changeView({ _tag: "GroupByOwner", groupByOwner }),
        ),
      OpenedNewGroup: ($, { id }) => $.evolve({ open: false, groupId: id }),
      ClosedNewGroup: ($) =>
        $.evolve({ groupId: null }).run(HtmlCommand.focus(trigger, () => Component.noop)),
      FailedChangeViewLayout: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
    },
    view: (h, { open, groupId }) => {
      const { layout, repositories, archived } = h.props;

      return h.div.class("contents").children(
        repositoryViewMenu(h, {
          open,
          sort: layout.sort,
          onOpenChange: (next) => Message.ChangedMenu({ open: next }),
          onSort: (sort) => Message.ChoseSort({ sort }),
          extra: !open
            ? []
            : [
                h.props.sessions !== undefined &&
                  h.fieldset.class(menuDivider).children(
                    h.legend.class(menuLegend).children("Show in cells"),
                    h.div.class("flex").children(
                      ["Git", "Sessions"].map((label) =>
                        h.label
                          .key(label)
                          .class(
                            "flex flex-1 cursor-pointer items-center gap-2 rounded px-3 py-2 text-sm hover:bg-surface-raised has-focus-visible:outline-2 has-focus-visible:outline-accent",
                          )
                          .children(
                            h.input
                              .attrs({ type: "radio", name: "repository-cells", value: label })
                              .checked(h.props.sessions === (label === "Sessions"))
                              .on("change", Message.ToggledSessions())
                              .class("size-4 shrink-0 accent-accent"),
                            label,
                          ),
                      ),
                    ),
                  ),
                h.div.class(menuDivider).children(
                  h.div.class("flex items-start justify-between gap-3 px-3 py-2").children(
                    h.label
                      .attr("for", ownerId)
                      .class("grid cursor-pointer")
                      .children(
                        h.span.class("text-sm").children("Group by owner"),
                        h.span
                          .attr("id", `${ownerId}-description`)
                          .class("text-xs text-ink-muted")
                          .children(
                            "A section for each user or organisation, after your own groups",
                          ),
                      ),
                    Switch(h, {
                      id: ownerId,
                      checked: layout.groupByOwner,
                      label: "Group by owner",
                      descriptionId: `${ownerId}-description`,
                      onToggle: (groupByOwner) => Message.ToggledGroupByOwner({ groupByOwner }),
                    }),
                  ),
                  MenuItem(h, FolderPlus, "New group…", () =>
                    Message.OpenedNewGroup({
                      id: RepositoryGroupId.make(SecureRandom.uuidV4Unsafe()),
                    }),
                  ),
                ),
                archived > 0 &&
                  h.div.class(menuDivider + " @min-[44rem]:hidden").children(
                    h.a
                      .attr("href", AppRoute.Archive.href())
                      .class(menuItemClass)
                      .children(
                        Icon(h, Archive, "text-ink-muted"),
                        "Archived",
                        h.span
                          .class("ms-auto text-ink-muted tabular-nums")
                          .children(String(archived)),
                      ),
                  ),
              ],
        }),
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
