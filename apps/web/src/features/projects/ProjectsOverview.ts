import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Plus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import {
  defaultProjectsView,
  ProjectsView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { GroupDialog, GroupDialogs, managingGroups } from "../groups/GroupDialogs.ts";
import {
  afterDrag,
  DragEvent,
  followDrag,
  holdsLiftedRow,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { memberWords } from "../groups/groupMembers.ts";
import { shownColumns } from "../overview/columnOrder.ts";
import { overviewFilterMenu, overviewViewMenu } from "../overview/overviewMenus.ts";
import { ChosenGroup, groupChoices, type OverviewSection } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { addButtonClass, manageGroupsRef, OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { editorProps, Page } from "./directoryModel.ts";
import { firstProject } from "./firstProject.ts";
import { groupedProjects } from "./projectGroupCommands.ts";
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
import { overviewColumns, projectRow } from "./projectRow.ts";
import { OverviewRoute } from "./projectSelection.ts";
import {
  countPassing,
  describeProjects,
  ProjectFilter,
  projectSections,
  type OverviewProject,
} from "./projectsView.ts";
import { describeLoadFailure } from "./recordFields.ts";
import { CountOpenProblems } from "./recordQueries.ts";
import { repositoriesWithoutProject } from "./repositoriesWithoutProject.ts";

const OpenMenu = Schema.Literals(["filter", "view"]);

const Message = UiSchema.TaggedEnum({
  ChoseGroup: { selection: Schema.NullOr(ChosenGroup) },
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { filters: Schema.Array(ProjectFilter) },
  ShowedAll: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChangedView: { view: ProjectsView },
  FinishedSave: { state: SaveState },
  Folded: { folded: Schema.Boolean },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
  ReturnedToToolbar: {},
  RequestedProject: { groupId: Schema.NullOr(Schema.String) },
  RequestedRepositories: {},
  Opened: openedFromList,
  ChangedActions: { change: ContextMenuChange },
  Dragged: { event: DragEvent },
  Arranged: { groupId: Schema.String, target: Schema.String },
  FinishedArranging: { state: SaveState },
  Moved: projectMove,
  FinishedChange: {},
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Project search", "input");
const projectLinkRef = Html.ref("Listed project", "a");

const filterLabels = {
  openProblems: "Open problems",
  uncommitted: "Uncommitted changes",
  toPush: "Commits to push",
  toPull: "Commits to pull",
  problems: "Repo problems",
} satisfies Record<ProjectFilter, string>;

function narrow(route: OverviewRoute, search: Router.SearchPatch<OverviewRoute>) {
  return Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);
}

function savedView(preferences: AsyncResult.AsyncResult<Preferences, unknown>) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.projects : defaultProjectsView;
}

export const ProjectsOverview = Html.component({
  name: "ProjectsOverview",
  props: Schema.Struct({
    ...editorProps,
    busy: Schema.Boolean,
    owner: Schema.String,
    route: OverviewRoute,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    dialog: Schema.NullOr(GroupDialog),
    actions: Schema.NullOr(OpenContextMenu),
    drag: Schema.NullOr(GroupDrag),
    changing: Schema.NullOr(ListedChange),
  }),
  message: Message,
  events: ListEvents,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: {
      ...repositoryQuery,
      args: ({ props: { shown, snapshot } }) =>
        shown && snapshot?.projects.length ? repositoryQuery.args() : undefined,
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, shown }, queries }) =>
        shown &&
        !AsyncResult.isInitial(queries.preferences) &&
        usesCosts(savedView(queries.preferences))
          ? recentUsage(owner, "project")
          : undefined,
    },
    openProblems: {
      query: CountOpenProblems,
      args: ({ props: { owner, shown } }) => (shown ? { owner } : undefined),
    },
  },
})
  .make({
    init: () => ({
      menu: null,
      folded: false,
      dialog: null,
      actions: null,
      drag: null,
      changing: null,
    }),
    onPropsChange: ({ busy }, previous) =>
      previous.busy && !busy ? Message.FinishedChange() : undefined,
    update: {
      ChoseGroup: ($, { selection }) =>
        $.run(narrow($.props.route, { group: selection ?? undefined })),
      Searched: ($, { search }) => $.run(narrow($.props.route, { q: search || undefined })),
      RequestedSearch: ($) =>
        $.run(HtmlCommand.focus(searchRef, () => Component.noop)).run(
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      ClearedSearch: ($) =>
        $.run(
          narrow($.props.route, { q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Filtered: ($, { filters }) =>
        $.run(narrow($.props.route, { filters: filters.length > 0 ? filters : undefined })),
      ShowedAll: ($) =>
        $.run(
          narrow($.props.route, { group: undefined, q: undefined, filters: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      ToggledMenu: ($, { menu, open }) =>
        $.evolve({ menu: (current) => (open ? menu : current === menu ? null : current) }),
      ChangedView: ($, { view }) => {
        const { grouped } = savedView($.queries.preferences);

        return $.run(
          Command.map(SavePreference.make({ patch: { projects: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
          ...(grouped && !view.grouped ? [narrow($.props.route, { group: undefined })] : []),
        );
      },
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("projects", state)),
      Folded: ($, { folded }) => $.evolve({ folded }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      ReturnedToToolbar: ($) =>
        $.evolve({ dialog: null }).run(HtmlCommand.focus(manageGroupsRef, () => Component.noop)),
      RequestedProject: ($, { groupId }) =>
        $.emit(ListEvents.Opened({ page: Page.Create({ groupId }) })),
      RequestedRepositories: ($) =>
        $.emit(ListEvents.Opened({ page: Page.CreateSeveral({ groupId: null }) })),
      Opened: ($, event) =>
        $.evolve({ actions: null, changing: changeInDialog(event) }).emit(event),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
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
        const { snapshot, busy } = $.props;
        const next = $.evolve({ drag: null });

        return !snapshot || busy || groupOf(snapshot, projectId) === groupId
          ? next
          : next
              .evolve({ changing: { projectId, groupId } })
              .emit(moveProject(snapshot, projectId, groupId));
      },
      FinishedChange: ($) => {
        const { changing } = $.model;
        const { snapshot, shown } = $.props;
        const finished = $.evolve({ changing: null });

        return shown && changing !== null && !wasRefused(snapshot, changing)
          ? finished.run(
              HtmlCommand.focus(projectLinkRef.at(changing.projectId), ({ found }) =>
                found ? Component.noop : Message.RequestedSearch(),
              ),
            )
          : finished;
      },
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { menu, folded, dialog, actions, drag }) => {
      const { route, snapshot, blocked, busy } = h.props;

      if (snapshot === null) {
        return h.div();
      }

      const { groups } = snapshot.directory;

      const manageGroups = Message.OpenedDialog({
        dialog: managingGroups({ hasGroups: groups.length > 0 }),
      });

      const dialogs = GroupDialogs(h, {
        dialog,
        kind: "project",
        groups,
        members: groupedProjects(snapshot),
        finished: Message.ReturnedToToolbar(),
        closedEditor: Message.ClosedDialog(),
      });

      if (snapshot.projects.length === 0) {
        return h.div
          .class(
            "flex flex-1 flex-col items-center justify-center gap-3 px-4 py-16 text-sm",
            clearsAppHeader,
          )
          .children(
            firstProject(h, {
              blocked,
              onCreate: Message.RequestedProject({ groupId: null }),
              onChooseRepositories:
                repositoriesWithoutProject(snapshot).length > 0
                  ? Message.RequestedRepositories()
                  : null,
            }),
            groups.length > 0 &&
              Button(h, { tone: "quiet", onPress: manageGroups })
                .ref(manageGroupsRef)
                .children("Manage groups"),
            dialogs,
          );
      }

      const view = savedView(h.queries.preferences);
      const fleet = currentFleet(h.queries.fleet);
      const projects = describeProjects(snapshot, fleet, loadedValue(h.queries.openProblems));
      const several = projects.length > 1;
      const search = (several && route.search.q) || "";
      const filters = (several && route.search.filters) || [];
      const costs = recentCosts(h.queries.usage);

      const choices = groupChoices(groups, projects, {
        hideEmptyGroups: view.hideEmptyGroups,
        others: "Other projects",
      });

      const chosenGroup = choices.find(
        ({ selection }) => selection !== null && selection === route.search.group,
      );

      const selection = chosenGroup?.selection ?? null;
      const groupId = groups.find(({ id }) => id === selection)?.id ?? null;

      const sections = projectSections(snapshot, projects, {
        selection,
        search,
        filters,
        view,
        costs,
      });

      const count = countPassing(snapshot, projects, { selection, search });
      const found = sections.reduce((sum, { items }) => sum + items.length, 0);
      const counted = filters.every((filter) => count(filter) !== null);

      const uncountedProblems =
        filters.includes("openProblems") && loadedValue(h.queries.openProblems) === null
          ? describeLoadFailure(failureOf(h.queries.openProblems), "open problems")
          : null;

      const narrowed = search.trim() !== "" || filters.length > 0;
      const allColumns = view.hiddenColumns.length === 0;
      const columns = shownColumns(overviewColumns, view);
      const grouped = view.grouped && groups.length > 0;
      const openedProject = snapshot.projects.find((item) => item.projectId === actions?.target);
      const openedGroup = groups.find(({ id }) => id === actions?.target);

      const menuSections = openedProject
        ? projectMenu(h, openedProject, {
            snapshot,
            onOpen: Message.Opened,
            onMove: (to) => Message.Moved({ projectId: openedProject.projectId, groupId: to }),
          })
        : openedGroup
          ? projectGroupMenu(h, openedGroup, {
              onOpen: Message.Opened,
              onEdit: Message.OpenedDialog({ dialog: { _tag: "Edit", group: openedGroup } }),
              onManage: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
            })
          : [];

      const sectionTitle = ({ group }: OverviewSection<OverviewProject>) =>
        group?.name ??
        (grouped && choices.length > 0
          ? memberWords.project.others
          : (chosenGroup?.label ?? "Projects"));

      const changeView = (next: ProjectsView) => Message.ChangedView({ view: next });

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      return h.div
        .class(
          "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
          clearsAppHeader,
          holdsLiftedRow(drag),
        )
        .children(
          OverviewToolbar(h, {
            groups: {
              choices,
              saved: groups.length > 0,
              shown: view.grouped,
              selection,
              folded,
              onFold: (value) => Message.Folded({ folded: value }),
              onChoose: (chosen) => Message.ChoseGroup({ selection: chosen }),
              onManage: manageGroups,
            },
            find: several
              ? {
                  inputRef: searchRef,
                  label: "Search projects",
                  value: search,
                  onSearch: (text) => Message.Searched({ search: text }),
                  onClear: Message.ClearedSearch(),
                  filterMenu: overviewFilterMenu(h, {
                    legend: "Show projects with",
                    filters: ProjectFilter.literals.map((value) => ({
                      value,
                      label: filterLabels[value],
                      count: count(value),
                    })),
                    active: filters,
                    open: menu === "filter",
                    onOpenChange: toggleMenu("filter"),
                    onChange: (next) => Message.Filtered({ filters: next }),
                  }),
                }
              : null,
            viewMenu: overviewViewMenu(h, {
              view,
              hasGroups: groups.length > 0,
              defaultView: defaultProjectsView,
              columns: overviewColumns,
              open: menu === "view",
              onOpenChange: toggleMenu("view"),
              onChange: changeView,
            }),
            add: h.button
              .attr("type", "button")
              .disabled(blocked)
              .class(addButtonClass)
              .on("click", Message.RequestedProject({ groupId }))
              .children(Icon(h, Plus), h.span.class("max-md:sr-only").children("Create project")),
          }),
          h.p
            .attr("role", "status")
            .class("sr-only")
            .children(counted && narrowed && `${plural(found, "project")} found`),
          uncountedProblems !== null &&
            h.p.attr("role", "status").class("text-sm text-ink-muted").children(uncountedProblems),
          h.div
            .class("@container", allColumns && "md:pe-32")
            .onMount(
              followDrag<Message>({
                disabled: busy || !grouped,
                holdsPage: false,
                onDrag: (event) => Message.Dragged({ event }),
                onMove: (projectId, to) => Message.Moved({ projectId, groupId: to }),
                onArrange: (from, target) => Message.Arranged({ groupId: from, target }),
              }),
            )
            .children(
              ContextMenu(h, {
                key: "project-actions",
                label: "Actions for " + (openedGroup?.name ?? openedProject?.name ?? "project"),
                open: actions,
                sections: menuSections,
                disabled: busy,
                onChange: (change) => Message.ChangedActions({ change }),
                view: (area) =>
                  h.div.class("space-y-5", allColumns && "md:-me-32").children(
                    (grouped ? withDropTargets(sections, groups, drag) : sections).map((section) =>
                      OverviewTable(h, {
                        kind: "project",
                        section,
                        title: sectionTitle(section),
                        columns,
                        sort: view.sort,
                        defaultSort: defaultProjectsView.sort,
                        menu: { area, drag },
                        row: (item) =>
                          projectRow(h, item, {
                            view,
                            costs,
                            menu: { area, drag, link: projectLinkRef },
                          }),
                        onSort: (sort) => changeView({ ...view, sort }),
                        onChooseMembers: (group) =>
                          Message.OpenedDialog({ dialog: { _tag: "Edit", group } }),
                      }),
                    ),
                    counted &&
                      sections.length === 0 &&
                      h.div
                        .class(
                          "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-sm text-ink-muted",
                        )
                        .children(
                          "No projects match.",
                          Button(h, { onPress: Message.ShowedAll() }).children("Show all projects"),
                        ),
                  ),
              }),
            ),
          dialogs,
        );
    },
  })
  .pipe(Component.provide([SavePreference.layer, ReadUsage.layer, CountOpenProblems.layer]));
