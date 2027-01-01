import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { escapeRegion, pageEscape } from "#/ui/pageEscape.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { defaultProjectsView, ProjectsView } from "@fleetfrog/protocol/domain/preferences";

import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { ArrangeGroups } from "../groups/groupCommands.ts";
import { GroupDialog } from "../groups/groupDraft.ts";
import {
  afterDrag,
  DragEvent,
  draggedClass,
  draggedItem,
  followDrag,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { groupPreview, ProjectOptions } from "../groups/GroupOptions.ts";
import { ungrouped, type OverviewSection } from "../overview/overviewSections.ts";
import {
  OverviewSidebar,
  SidebarGroup,
  revealGroup,
  sidebarToggle,
} from "../overview/OverviewSidebar.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { FoldChange, FoldedGroups, ReadFolds, SaveFold } from "../overview/sidebarFolds.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { opensDialog, Snapshot } from "./directoryModel.ts";
import { groupedProjects, previewProjects } from "./projectGroupCommands.ts";
import { projectIdentity } from "./projectIdentity.ts";
import { groupOf, projectGroupMenu, projectMenu } from "./projectMenu.ts";
import {
  changeInDialog,
  ListedChange,
  ListEvents,
  moveProject,
  openedFromList,
  projectMove,
  wasRefused,
} from "./projectMoves.ts";
import { overviewColumns } from "./projectRow.ts";
import { describeProjects, projectSections, type OverviewProject } from "./projectsView.ts";

const Change = Schema.Struct({ ...ListedChange.fields, from: Schema.String });

export const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  Opened: openedFromList,
  ChangedMenu: { change: ContextMenuChange },
  Dragged: { event: DragEvent },
  Arranged: { groupId: Schema.String, target: Schema.String },
  FinishedArranging: { state: SaveState },
  Moved: projectMove,
  FinishedChange: {},
  ToggledList: {},
  ReadFolds: { groups: FoldedGroups },
  ToggledGroup: FoldChange,
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ChoseProject: {},
  OpenedProject: {},
  Previewed: { preview: groupPreview(ProjectsView) },
  ChangedView: { view: ProjectsView },
  SavedView: { state: SaveState },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
});
type Message = typeof Message.Type;

const EscapeList = pageEscape("ProjectSidebar/closeList", Message.ToggledList(), () => false);
const searchRef = Html.ref("Sidebar project search", "input");

const projectLinkRef = Html.ref("Sidebar project", "a");

function projectLink(
  h: Html.H<Message>,
  area: MenuArea<Message>,
  item: OverviewProject,
  {
    current,
    compact,
    blocked,
    dragged,
  }: { current: boolean; compact: boolean; blocked: boolean; dragged: boolean },
) {
  const { projectId } = item.project;

  return h.li.key(projectId).children(
    area(projectId).children(
      h.a
        .ref(projectLinkRef.at(projectId))
        .attrs({
          ...draggedItem(projectId),
          href: blocked ? undefined : AppRoute.Project.href({ params: { projectId } }),
          role: blocked ? "link" : undefined,
          "aria-disabled": blocked ? "true" : undefined,
          "aria-current": current ? "page" : undefined,
          "aria-label": item.name,
          "aria-describedby":
            item.repositoryNames.length > 0 ? "project-note-" + projectId : undefined,
          title: item.name,
          draggable: "false",
        })
        .on("click", Message.ChoseProject())
        .class(
          `group flex items-center aria-disabled:opacity-70 ${compact ? "min-h-9 max-md:min-h-11" : "min-h-13 py-1.5"} ` +
            sidebarList.row(current),
          dragged && draggedClass,
        )
        .children(projectIdentity(h, item, compact)),
    ),
  );
}

export const ProjectSidebar = Html.component({
  name: "ProjectSidebar",
  props: Schema.Struct({
    snapshot: Schema.NullOr(Snapshot),
    projectId: Schema.String,
    owner: Schema.String,
    overviewUrl: Schema.String,
    detailSearch: Schema.optionalKey(Schema.Boolean),
    blocked: Schema.Boolean,
  }),
  model: Schema.Struct({
    search: Schema.String,
    listed: Schema.Boolean,
    phone: Schema.Boolean,
    savedFolds: FoldedGroups,
    folded: Schema.Record(Schema.String, Schema.Boolean),
    menu: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
    changing: Schema.NullOr(Change),
    viewing: groupPreview(ProjectsView),
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  events: ListEvents,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: {
      ...repositoryQuery,
      args: ({ queries: { preferences }, model: { viewing, phone, listed } }) =>
        (!phone || listed) &&
        AsyncResult.isSuccess(preferences) &&
        (viewing?.view ?? preferences.value.projects).sort?.by === "activity"
          ? repositoryQuery.args()
          : undefined,
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner }, queries: { preferences }, model: { viewing, phone, listed } }) =>
        (!phone || listed) &&
        AsyncResult.isSuccess(preferences) &&
        (viewing?.view ?? preferences.value.projects).sort?.by === "cost"
          ? recentUsage(owner, "project")
          : undefined,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        search: "",
        listed: false,
        phone: false,
        folded: {},
        savedFolds: [],
        menu: null,
        drag: null,
        changing: null,
        dialog: null,
        viewing: null,
      }).run(
        Command.map(ReadFolds.make({ owner: $.props.owner, kind: "project" }), (groups) =>
          Message.ReadFolds({ groups }),
        ),
      ),
    onPropsChange: ({ projectId, snapshot, blocked }, previous) => {
      if (previous.blocked && !blocked) {
        return Message.FinishedChange();
      }

      return projectId === previous.projectId &&
        groupOf(snapshot, projectId) === groupOf(previous.snapshot, projectId)
        ? undefined
        : Message.OpenedProject();
    },
    update: {
      Opened: ($, event) => {
        const change = changeInDialog(event);

        return $.evolve({
          menu: null,
          changing: change && { ...change, from: $.props.projectId },
          ...(!opensDialog(event.page) && { listed: false }),
        }).emit(event);
      },
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog, menu: null }),
      Previewed: ($, { preview }) =>
        $.evolve({ viewing: preview }).emit(
          ListEvents.PreviewedGroups({ groups: preview?.groups ?? null }),
        ),
      ChangedView: ($, { view }) =>
        $.evolve({ viewing: null, dialog: null }).run(
          Command.map(saveView($.queries.preferences, "projects", view), (state) =>
            Message.SavedView({ state }),
          ),
        ),
      SavedView: ($, { state }) => $.send(ToastProvider, viewSaveNotice("projects", state)),
      ClosedDialog: ($) => $.evolve({ dialog: null, viewing: null }),
      Dragged: ($, { event }) => $.evolve({ drag: afterDrag(event) }),
      Arranged: ($, move) =>
        $.evolve({ drag: null }).run(
          ...arrangeGroups(
            $.props.snapshot?.directory.groups ?? [],
            move,
            Message.FinishedArranging,
          ),
        ),
      FinishedArranging: ($, { state }) => $.send(ToastProvider, orderNotice(state)),
      Moved: ($, { projectId, groupId }) => {
        const { snapshot, blocked } = $.props;

        if (!snapshot || blocked || groupOf(snapshot, projectId) === groupId) {
          return $.evolve({ drag: null });
        }

        return $.evolve({
          drag: null,
          changing: { projectId, from: $.props.projectId, groupId },
          folded: revealGroup(groupId),
        }).emit(moveProject(snapshot, projectId, groupId));
      },
      FinishedChange: ($) => {
        const { changing } = $.model;
        const { snapshot, projectId } = $.props;
        const finished = $.evolve({ changing: null });

        return changing?.from === projectId && !wasRefused(snapshot, changing)
          ? finished.run(
              HtmlCommand.focus(projectLinkRef.at(changing.projectId), ({ found }) =>
                found ? Component.noop : Message.RequestedSearch(),
              ),
            )
          : finished;
      },
      Resized: ($, { phone }) => $.evolve({ phone }),
      ToggledList: ($) =>
        $.model.listed
          ? $.evolve({ listed: false }).run(HtmlCommand.focus(sidebarToggle, () => Component.noop))
          : $.evolve({ listed: true }),
      ReadFolds: ($, { groups }) => $.evolve({ savedFolds: groups }),
      ToggledGroup: ($, { id, folded }) =>
        $.evolve({ folded: (groups) => ({ ...groups, [id]: folded }) }).run(
          SaveFold.make({ owner: $.props.owner, kind: "project", id, folded }).pipe(Command.asNoop),
        ),
      Searched: ($, { search }) => $.evolve({ search, listed: true }),
      RequestedSearch: ($) =>
        $.evolve({ listed: true })
          .run(HtmlCommand.focus(searchRef, () => Component.noop))
          .run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ search: "" }).run(HtmlCommand.focus(searchRef, () => Component.noop)),
      ChoseProject: ($) => $.evolve({ listed: false }),
      OpenedProject: ($) => {
        const { snapshot, projectId } = $.props;

        return $.evolve({ folded: revealGroup(groupOf(snapshot, projectId)) });
      },
    },
    subscriptions: ({ props }) => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
      !props.detailSearch &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { phone, savedFolds, search, listed, folded, menu, drag, dialog, viewing }) => {
      const { snapshot: source, projectId, overviewUrl, blocked } = h.props;
      const snapshot = source && previewProjects(source, viewing?.groups);
      const { preferences } = h.queries;

      if (snapshot === null) {
        return h.div();
      }

      const { groups } = snapshot.directory;

      const saved = AsyncResult.isSuccess(preferences)
        ? preferences.value.projects
        : defaultProjectsView;

      const view = viewing?.view ?? saved;

      const grouped = view.grouped && groups.length > 0;
      const searching = search.trim() !== "";

      const collapsed = phone && !listed;

      const listedSections = collapsed
        ? []
        : projectSections(
            snapshot,
            describeProjects(snapshot, currentFleet(h.queries.fleet), null),
            {
              selection: null,
              search,
              filters: [],
              view: { ...view, hideEmptyGroups: true },
              costs: recentCosts(h.queries.usage),
            },
          );

      const openedProject = snapshot.projects.find((item) => item.projectId === menu?.target);
      const openedGroup = groups.find(({ id }) => id === menu?.target);

      const menuSections = openedProject
        ? projectMenu(h, openedProject, {
            snapshot,
            onOpen: Message.Opened,
            onMove: (groupId) => Message.Moved({ projectId: openedProject.projectId, groupId }),
          })
        : openedGroup
          ? projectGroupMenu(h, openedGroup, {
              onOpen: Message.Opened,
              onEdit: Message.OpenedDialog({ dialog: { _tag: "Edit", group: openedGroup } }),
              onManage: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
            })
          : [];

      const list = (area: MenuArea<Message>) => {
        const rows = (items: ReadonlyArray<OverviewProject>) =>
          items.map((item) =>
            projectLink(h, area, item, {
              current: item.project.projectId === projectId,
              compact: view.compact,
              blocked,
              dragged: drag?.id === item.project.projectId,
            }),
          );

        const section = ({ group, items, onlyTakesDrops }: OverviewSection<OverviewProject>) => {
          const id = group?.id ?? ungrouped;

          const closed =
            folded[id] ??
            (savedFolds.includes(id) &&
              !items.some(({ project }) => project.projectId === projectId));

          return SidebarGroup(h, {
            kind: "project",
            group,
            count: onlyTakesDrops ? null : items.length,
            folded: closed,
            searching,
            drag,
            area,
            rows: rows(items),
            onToggle: Message.ToggledGroup({ id, folded: !closed }),
          });
        };

        return OverviewSidebar(h, {
          kind: "project",
          overviewUrl,
          current: projectId,
          loaded: true,
          listed,
          search,
          searchRef,
          shortcut: !h.props.detailSearch,
          onSearch: (text) => Message.Searched({ search: text }),
          onClearSearch: Message.ClearedSearch(),
          onToggleList: Message.ToggledList(),
          picker: phone,
          sections: collapsed
            ? []
            : grouped
              ? withDropTargets(listedSections, groups, drag).map(section)
              : listedSections.map(({ items }) =>
                  h.ul
                    .key("all")
                    .class(sidebarList.ungrouped + " " + sidebarList.rows)
                    .children(rows(items)),
                ),
        });
      };

      const root = phone && listed ? h.div.attr(escapeRegion, "").onMount(EscapeList({})) : h.div;

      return root.children(
        h.div
          .onMount(
            followDrag<Message>({
              disabled: blocked || !grouped || h.isRunning(ArrangeGroups),
              holdsPage: true,
              onDrag: (event) => Message.Dragged({ event }),
              onMove: (id, groupId) => Message.Moved({ projectId: id, groupId }),
              onArrange: (groupId, target) => Message.Arranged({ groupId, target }),
            }),
          )
          .children(
            ContextMenu(h, {
              key: "projects",
              label: "Actions for " + (openedGroup?.name ?? openedProject?.name ?? "project"),
              open: menu,
              sections: menuSections,
              disabled: blocked,
              onChange: (change) => Message.ChangedMenu({ change }),
              view: list,
            }),
          ),
        dialog !== null &&
          ProjectOptions(h, {
            key: "options",
            props: {
              dialog,
              view: saved,
              groups,
              revision: snapshot.directory.revision,
              members: groupedProjects(snapshot),
              columns: overviewColumns,
            },
            onEmit: {
              Closed: () => Message.ClosedDialog(),
              Previewed: Message.Previewed,
              Applied: Message.ChangedView,
            },
          }),
      );
    },
  })
  .pipe(Component.provide([ReadUsage.layer, SavePreference.layer]));
