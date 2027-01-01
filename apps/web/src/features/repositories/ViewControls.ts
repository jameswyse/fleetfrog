import { Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { menuItemClass } from "#/ui/Menu.ts";
import { notice } from "#/ui/notice.ts";
import { Switch } from "#/ui/TextField.ts";
import { machineLabel, Repository, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { GridColumns, defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";
import {
  defaultRepositoryLayout,
  RepositoryGroup,
  RepositoryLayout,
  RepositorySort,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { GroupDraft, addGroup, pendingGroups } from "../groups/groupDraft.ts";
import { GroupMember } from "../groups/groupMembers.ts";
import { GroupPanel, groupName, groupRow, newGroup } from "../groups/GroupPanel.ts";
import { ColumnList } from "../overview/ColumnList.ts";
import { menuDivider, menuLegend, toggled } from "../overview/overviewMenus.ts";
import {
  appliedView,
  editView,
  ViewDialog,
  viewDraft,
  viewTrigger,
  viewButton,
  type ViewOptions,
} from "../overview/ViewDialog.ts";
import { Aliases, EditGrid, layoutFailure, type GridEdit } from "./gridLayout.ts";
import { renamedKeys } from "./renamedRepositories.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import {
  GroupOpening,
  applyGroups,
  repositoryGroups,
  repositoryMembers,
  startRepositoryGroups,
} from "./repositoryGroups.ts";
import { filledShelves } from "./shelf/shelves.ts";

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

export const RepositoryView = Schema.Struct({ sort: RepositorySort, ...GridColumns.fields });
type RepositoryView = typeof RepositoryView.Type;

export const GridView = Schema.Struct({
  ...RepositoryView.fields,
  groupByOwner: Schema.Boolean,
  sessions: Schema.Boolean,
});
type GridView = typeof GridView.Type;

const Props = Schema.Struct({
  machines: RepositoryFleet.fields.machines,
  columns: GridColumns,
  repositories: Schema.Array(Repository),
  layout: RepositoryLayout,
  archived: Schema.Int,
  trashed: Schema.Int,
  opening: Schema.optionalKey(GroupOpening),
  sessions: Schema.optionalKey(Schema.Boolean),
});

export const GridPreview = Schema.Struct({
  sort: RepositorySort,
  groupByOwner: Schema.Boolean,
  sessions: Schema.Boolean,
  columns: GridColumns,
  groups: Schema.optionalKey(Schema.Array(RepositoryGroup)),
});

export const GridViewEvents = {
  Previewed: { preview: Schema.NullOr(GridPreview) },
  Applied: { sessions: Schema.Boolean, columns: GridColumns },
};

const Events = UiSchema.TaggedEnum({ ...GridViewEvents, Closed: {} });

function gridView({ layout, sessions, columns }: typeof Props.Type): GridView {
  return {
    sort: layout.sort,
    groupByOwner: layout.groupByOwner,
    sessions: sessions ?? false,
    ...columns,
  };
}

function applied({ columnOrder, hiddenColumns, sessions }: GridView) {
  return Events.Applied({ columns: { columnOrder, hiddenColumns }, sessions });
}

const Tab = Schema.Literals(["display", "groups"]);
const focusName = HtmlCommand.focus(groupName, () => Component.noop);
const focusView = HtmlCommand.focus(viewTrigger, () => Component.noop);

const Message = UiSchema.TaggedEnum({
  Edited: { draft: viewDraft(GridView) },
  Applied: { view: GridView },
  Tab: { tab: Tab },
  ChangedGroups: { groups: GroupDraft },
  Add: {},
  Select: { id: Schema.String },
  Back: {},
  Saved: {},
  Failed: { error: Schema.String, nameError: Schema.Boolean },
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

function machineList<M>(
  h: Html.H<M>,
  machines: readonly Machine[],
  columns: GridColumns,
  onChange: (next: GridColumns) => M,
) {
  const arrange = (next: Partial<GridColumns>) => onChange({ ...columns, ...next });

  return [
    ColumnList(h, {
      title: "Machines",
      columns: machines.map((machine) => ({
        column: machine.id,
        label: machineLabel(machine),
        content: MachineLabel(h, { key: machine.id, machine }),
      })),
      order: columns.columnOrder,
      shows: (id) => !columns.hiddenColumns.includes(id),
      onToggle: (id, show) => arrange({ hiddenColumns: toggled(columns.hiddenColumns, id, !show) }),
      onOrder: (columnOrder) => arrange({ columnOrder }),
      onAll: (show) => arrange({ hiddenColumns: show ? [] : machines.map((m) => m.id) }),
      onReset: onChange(defaultGridColumns),
    }),
    h.p
      .class("mt-2 text-xs text-ink-muted")
      .children("Machine order and visibility apply to Repos and all projects."),
  ];
}

export function repositoryViewOptions<M>(
  h: Html.H<M>,
  options: ViewOptions<M, RepositoryView>,
  machines: readonly Machine[],
) {
  const current = options.draft?.view ?? options.view;

  const edit = (patch: Partial<RepositoryView>) =>
    options.onDraft(editView(options.draft, { ...current, ...patch }));

  const defaults = { sort: "attention", ...defaultGridColumns } as const;

  return ViewDialog(h, {
    ...options,
    display: [sortChoices(h, current.sort, (sort) => edit({ sort }))],
    columnPanel: machineList(h, machines, current, edit),
    ...(!Equal.equals(defaults, current) && { reset: edit(defaults) }),
  });
}

function groupChanges(draft: GroupDraft, next: GroupDraft["expected"]) {
  return Equal.equals(draft.expected, next)
    ? undefined
    : { expected: repositoryGroups(draft.expected), next: repositoryGroups(next) };
}

function groupOptions({ repositories, layout }: typeof Props.Type) {
  return { members: repositoryMembers(repositories, layout), aliases: renamedKeys(repositories) };
}

export const ViewControls = Html.component({
  name: "ViewControls",
  props: Props,
  model: Schema.Struct({
    draft: viewDraft(GridView),
    groups: Schema.NullOr(GroupDraft),
    options: Schema.NullOr(Schema.Struct({ members: Schema.Array(GroupMember), aliases: Aliases })),
    tab: Tab,
    busy: Schema.Boolean,
    nameError: Schema.Boolean,
    error: Schema.String,
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: ({ props }) => ({
      draft: null,
      options: props.opening ? groupOptions(props) : null,
      groups: props.opening ? startRepositoryGroups(props.layout, props.opening) : null,
      tab: props.opening ? "groups" : "display",
      busy: false,
      nameError: false,
      error: "",
    }),
    update: {
      Tab: ($, { tab }) => $.evolve({ tab }),
      ChangedGroups: ($, { groups }) => {
        const next = $.evolve({ groups, error: "" });

        return groups.selected === null && $.model.groups?.selected
          ? next.run(HtmlCommand.focus(newGroup, () => Component.noop))
          : next;
      },
      Add: ($) =>
        $.model.groups
          ? $.evolve({ groups: addGroup($.model.groups), error: "" }).run(focusName)
          : $.model,
      Select: ($, { id }) =>
        $.model.groups
          ? $.evolve({
              groups: { ...$.model.groups, selected: id, editing: true, search: "" },
              error: "",
            }).run(focusName)
          : $.model,
      Back: ($) => {
        const { groups } = $.model;

        return groups
          ? $.evolve({ groups: { ...groups, editing: false } }).run(
              HtmlCommand.focus(
                groups.selected ? groupRow.at(groups.selected) : newGroup,
                () => Component.noop,
              ),
            )
          : $.model;
      },
      Edited: ($, { draft }) => {
        if (!draft) {
          if ($.props.opening) {
            return $.emit(Events.Closed());
          }

          const closed = $.evolve({
            draft: null,
            groups: null,
            options: null,
            tab: "display",
            error: "",
          }).run(focusView);

          return $.model.draft?.preview ? closed.emit(Events.Previewed({ preview: null })) : closed;
        }

        const groups = $.model.groups ?? startRepositoryGroups($.props.layout);
        const options = $.model.options ?? groupOptions($.props);

        if (!draft.preview) {
          const next = $.evolve({ draft, groups, options });

          return $.model.draft?.preview ? next.emit(Events.Previewed({ preview: null })) : next;
        }

        const result = pendingGroups(groups);

        if (!result.next) {
          return $.evolve({
            tab: "groups",
            groups: { ...groups, selected: $.props.opening?.id ?? result.id, editing: true },
            error: result.error,
            nameError: true,
          }).run(focusName);
        }

        const changes = groupChanges(groups, result.next);
        const preview = changes && applyGroups($.props.layout, changes);

        if (preview && "reason" in preview) {
          return $.evolve({ error: layoutFailure(preview), nameError: false });
        }

        const { columnOrder, hiddenColumns, ...display } = draft.view;

        return $.evolve({ draft, groups, options }).emit(
          Events.Previewed({
            preview: {
              ...display,
              columns: { columnOrder, hiddenColumns },
              ...(preview && { groups: preview.groups }),
            },
          }),
        );
      },
      Applied: ($, { view }) => {
        const { layout } = $.props;
        const { groups, busy } = $.model;

        if (!groups || busy) {
          return $.model;
        }

        const result = pendingGroups(groups);

        if (!result.next) {
          return $.evolve({
            tab: "groups",
            groups: { ...groups, selected: $.props.opening?.id ?? result.id, editing: true },
            error: result.error,
            nameError: true,
          }).run(focusName);
        }

        const changes = groupChanges(groups, result.next);
        const sort = view.sort !== layout.sort;
        const owner = view.groupByOwner !== layout.groupByOwner;

        const edit = {
          _tag: "Display" as const,
          ...(sort && { sort: view.sort }),
          ...(owner && { groupByOwner: view.groupByOwner }),
        };

        if (changes) {
          return $.evolve({ busy: true, error: "" }).run(
            EditGrid.make({
              edit: { ...edit, groups: changes },
              aliases: $.model.options?.aliases ?? [],
            }).pipe(
              Command.match({
                onSuccess: () => Message.Saved(),
                onFailure: (error) =>
                  Message.Failed({
                    error: layoutFailure(error),
                    nameError:
                      $.props.opening !== undefined &&
                      error._tag === "WriteRejected" &&
                      error.reason === "DuplicateName",
                  }),
              }),
            ),
          );
        }

        if ($.props.opening) {
          return $.emit(Events.Closed());
        }

        const next = $.evolve({
          draft: null,
          groups: null,
          options: null,
          tab: "display",
          error: "",
        })
          .emit(applied(view))
          .run(focusView);

        return sort || owner
          ? next.send(ToastProvider, layoutChange.cleared).run(changeView(edit))
          : next;
      },
      Saved: ($) =>
        $.props.opening
          ? $.emit(Events.Closed())
          : $.evolve({
              draft: null,
              groups: null,
              options: null,
              tab: "display",
              busy: false,
              error: "",
            })
              .emit(applied(appliedView(gridView($.props), $.model.draft)))
              .run(focusView),
      Failed: ($, { error, nameError }) =>
        $.evolve({ error, nameError, busy: false, tab: "groups" }).run(focusName),
      FailedChangeViewLayout: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
    },
    view: (h, { draft, groups, options, tab, busy, error, nameError }) => {
      const { archived, trashed, machines, opening } = h.props;
      const shelves = filledShelves({ archived, trashed });
      const view = gridView(h.props);

      const trigger = viewButton(h, Message.Edited({ draft: editView(null, view) }));

      if (!groups || !options) {
        return trigger;
      }

      const panel = GroupPanel(h, {
        draft: groups,
        kind: "repository",
        members: options.members,
        busy,
        onChange: (next) => Message.ChangedGroups({ groups: next }),
        onAdd: Message.Add(),
        onSelect: (id) => Message.Select({ id }),
        onBack: Message.Back(),
        single: opening !== undefined,
        nameError: nameError && error ? error : undefined,
      });

      if (opening) {
        const cancel = Message.Edited({ draft: null });

        return Dialog(h, {
          key: "group",
          open: true,
          title: opening.name === null ? "New group" : "Edit " + opening.name,
          onClose: cancel,
          dismissible: !busy,
          content: [
            h.form
              .class("space-y-4 text-sm")
              .on("submit", Message.Applied({ view }))
              .children(
                panel,
                !nameError &&
                  error &&
                  h.p.attr("role", "alert").class("text-danger").children(error),
                h.div
                  .class("flex justify-end gap-3")
                  .children(
                    Button(h, { onPress: cancel, disabled: busy }).children("Cancel"),
                    Button(h, { tone: "primary", type: "submit", disabled: busy }).children(
                      opening.name === null ? "Create group" : "Save",
                    ),
                  ),
              ),
          ],
        });
      }

      const current = draft?.view ?? view;

      const edit = (patch: Partial<GridView>) =>
        Message.Edited({ draft: editView(draft, { ...current, ...patch }) });

      const defaults = {
        sort: defaultRepositoryLayout.sort,
        groupByOwner: defaultRepositoryLayout.groupByOwner,
        sessions: false,
        ...defaultGridColumns,
      } as const;

      return h.div.class("contents").children(
        trigger,
        ViewDialog(h, {
          view,
          draft,
          groups: {
            current: tab,
            busy,
            error: nameError ? "" : error,
            onChoose: (value) => Message.Tab({ tab: value }),
            content: [panel],
          },
          onDraft: (next) => Message.Edited({ draft: next }),
          onApply: (next) => Message.Applied({ view: next }),
          ...(!Equal.equals(defaults, current) && { reset: edit(defaults) }),
          columnPanel: machineList(h, machines, current, edit),
          display: [
            sortChoices(h, current.sort, (sort) => edit({ sort })),
            h.props.sessions !== undefined &&
              h.fieldset.class(menuDivider, "md:hidden").children(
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
            ),
            shelves.length > 0 &&
              h.div.class(menuDivider).children(
                shelves.map(({ name, href, icon, count }) =>
                  h.a
                    .key(name)
                    .attr("href", href)
                    .class(menuItemClass)
                    .children(
                      Icon(h, icon, "text-ink-muted"),
                      name,
                      h.span.class("ms-auto text-ink-muted tabular-nums").children(String(count)),
                    ),
                ),
              ),
          ],
        }),
      );
    },
  })
  .pipe(Component.provide(EditGrid.layer));
