import { Equal, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, FolderPlus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { menuItemClass } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { Switch } from "#/ui/TextField.ts";
import { machineLabel, Repository } from "@fleetfrog/protocol/domain/fleet";
import { GridColumns, defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import {
  defaultRepositoryLayout,
  RepositoryGroupId,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { ColumnList } from "../overview/ColumnList.ts";
import { menuDivider, menuLegend, toggled } from "../overview/overviewMenus.ts";
import {
  editView,
  ViewDialog,
  viewDraft,
  viewTrigger,
  type ViewOptions,
} from "../overview/ViewDialog.ts";
import { EditGrid, layoutFailure, type GridEdit } from "./gridLayout.ts";
import { GroupDialog } from "./GroupDialog.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";

const ownerId = "group-by-owner";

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

export const GridView = Schema.Struct({
  sort: RepositorySort,
  groupByOwner: Schema.Boolean,
  sessions: Schema.Boolean,
  columns: GridColumns,
});
type GridView = typeof GridView.Type;

const Props = Schema.Struct({
  machines: RepositoryFleet.fields.machines,
  columns: GridColumns,
  repositories: Schema.Array(Repository),
  layout: RepositoryLayout,
  archived: Schema.Int,
  sessions: Schema.optionalKey(Schema.Boolean),
});

export const GridViewEvents = {
  Previewed: { preview: Schema.NullOr(GridView) },
  Applied: { sessions: Schema.Boolean, columns: GridColumns },
};

const Events = UiSchema.TaggedEnum(GridViewEvents);

const Message = UiSchema.TaggedEnum({
  Edited: { draft: viewDraft(GridView) },
  Applied: { view: GridView },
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

function sortChoices<M>(h: Html.H<M>, sort: RepositorySort, onSort: (sort: RepositorySort) => M) {
  return h.fieldset.children(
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
            .class("grid min-w-0 wrap-anywhere")
            .children(
              h.span.class("text-sm").children(label),
              h.span.class("text-xs text-ink-muted").children(description),
            ),
        ),
    ),
  );
}

export function repositoryViewOptions<M>(h: Html.H<M>, options: ViewOptions<M, RepositorySort>) {
  const sort = options.draft?.view ?? options.view;
  const choose = (view: RepositorySort) => options.onDraft(editView(options.draft, view));

  return ViewDialog(h, {
    ...options,
    display: [sortChoices(h, sort, choose)],
    ...(sort !== "attention" && { reset: choose("attention") }),
  });
}

export const ViewControls = Html.component({
  name: "ViewControls",
  props: Props,
  model: Schema.Struct({
    draft: viewDraft(GridView),
    groupId: Schema.NullOr(RepositoryGroupId),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ draft: null, groupId: null }),
    update: {
      Edited: ($, { draft }) => {
        const next = $.evolve({ draft });

        return draft?.preview || $.model.draft?.preview
          ? next.emit(Events.Previewed({ preview: draft?.preview ? draft.view : null }))
          : next;
      },
      Applied: ($, { view }) => {
        const { layout } = $.props;

        const next = $.evolve({ draft: null }).emit(
          Events.Applied({ columns: view.columns, sessions: view.sessions }),
        );

        const sort = view.sort !== layout.sort;
        const group = view.groupByOwner !== layout.groupByOwner;

        return sort || group
          ? next.send(ToastProvider, layoutChange.cleared).run(
              changeView({
                _tag: "Display",
                ...(sort && { sort: view.sort }),
                ...(group && { groupByOwner: view.groupByOwner }),
              }),
            )
          : next;
      },
      OpenedNewGroup: ($, { id }) =>
        $.evolve({
          draft: Equal.equals($.model.draft?.view, $.model.draft?.initial) ? null : $.model.draft,
          groupId: id,
        }),
      ClosedNewGroup: ($) =>
        $.model.draft
          ? $.evolve({ groupId: null })
          : $.evolve({ groupId: null }).run(HtmlCommand.focus(viewTrigger, () => Component.noop)),
      FailedChangeViewLayout: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
    },
    view: (h, { draft, groupId }) => {
      const { layout, repositories, archived, machines, columns } = h.props;

      const view = {
        sort: layout.sort,
        groupByOwner: layout.groupByOwner,
        sessions: h.props.sessions ?? false,
        columns,
      };

      const current = draft?.view ?? view;

      const edit = (patch: Partial<GridView>) =>
        Message.Edited({ draft: editView(draft, { ...current, ...patch }) });

      const arrange = (next: Partial<GridColumns>) =>
        edit({ columns: { ...current.columns, ...next } });

      const defaults = {
        sort: defaultRepositoryLayout.sort,
        groupByOwner: defaultRepositoryLayout.groupByOwner,
        sessions: false,
        columns: defaultGridColumns,
      } as const;

      return h.div.class("contents").children(
        ViewDialog(h, {
          view,
          draft: groupId === null ? draft : null,
          onDraft: (next) => Message.Edited({ draft: next }),
          onApply: (next) => Message.Applied({ view: next }),
          ...(!Equal.equals(defaults, current) && { reset: edit(defaults) }),
          columnPanel: [
            ColumnList(h, {
              title: "Machines",
              columns: machines.map((machine) => ({
                column: machine.id,
                label: machineLabel(machine),
              })),
              order: current.columns.columnOrder,
              shows: (id) => !current.columns.hiddenColumns.includes(id),
              onToggle: (id, show) =>
                arrange({ hiddenColumns: toggled(current.columns.hiddenColumns, id, !show) }),
              onOrder: (columnOrder) => arrange({ columnOrder }),
              onAll: (show) => arrange({ hiddenColumns: show ? [] : machines.map((m) => m.id) }),
              onReset: edit({ columns: defaultGridColumns }),
            }),
          ],
          display: [
            sortChoices(h, current.sort, (sort) => edit({ sort })),
            h.props.sessions !== undefined &&
              h.fieldset.class(menuDivider).children(
                h.legend.class(menuLegend).children("Show in cells"),
                h.div.class("flex flex-wrap").children(
                  ["Git", "Sessions"].map((label) =>
                    h.label
                      .key(label)
                      .class(
                        "flex flex-1 cursor-pointer items-center gap-2 rounded px-3 py-2 text-sm hover:bg-surface-raised has-focus-visible:outline-2 has-focus-visible:outline-accent",
                      )
                      .children(
                        h.input
                          .attrs({ type: "radio", name: "repository-cells", value: label })
                          .checked(current.sessions === (label === "Sessions"))
                          .on("change", edit({ sessions: label === "Sessions" }))
                          .class("size-4 shrink-0 accent-accent"),
                        label,
                      ),
                  ),
                ),
              ),
            h.div.class(menuDivider).children(
              h.div
                .class(
                  "flex items-start justify-between gap-3 px-3 py-2 @max-[16rem]/view:flex-wrap @max-[16rem]/view:px-0",
                )
                .children(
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
                    checked: current.groupByOwner,
                    label: "Group by owner",
                    descriptionId: `${ownerId}-description`,
                    onToggle: (groupByOwner) => edit({ groupByOwner }),
                  }),
                ),
              MenuItem(h, FolderPlus, "New group…", () =>
                Message.OpenedNewGroup({
                  id: RepositoryGroupId.make(SecureRandom.uuidV4Unsafe()),
                }),
              ),
            ),
            archived > 0 &&
              h.div.class(menuDivider).children(
                h.a
                  .attr("href", AppRoute.Archive.href())
                  .class(menuItemClass)
                  .children(
                    Icon(h, Archive, "text-ink-muted"),
                    "Archived",
                    h.span.class("ms-auto text-ink-muted tabular-nums").children(String(archived)),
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
