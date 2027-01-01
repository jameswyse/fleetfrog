import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { FolderSync, Plus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import {
  defaultProjectsView,
  ProjectsView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { arrangeGroups, orderNotice } from "../groups/arrangeGroups.ts";
import { ArrangeGroups } from "../groups/groupCommands.ts";
import { GroupDialog } from "../groups/groupDraft.ts";
import {
  afterDrag,
  DragEvent,
  followDrag,
  holdsLiftedRow,
  GroupDrag,
  withDropTargets,
} from "../groups/groupDrag.ts";
import { memberWords } from "../groups/groupMembers.ts";
import { groupPreview, ProjectOptions } from "../groups/GroupOptions.ts";
import { shownColumns } from "../overview/columnOrder.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { RowHeightButtons } from "../overview/LayoutButtons.ts";
import { addButtonClass } from "../overview/overviewMenus.ts";
import { searchButton, toolbarSearch } from "../overview/overviewSearch.ts";
import { groupChoices, type OverviewSection } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { viewButton, viewButtonClass, viewTrigger } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { syncToT3Code } from "../t3Projects/t3ProjectCopy.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { editorProps, Page } from "./directoryModel.ts";
import { firstProject } from "./firstProject.ts";
import { describeLoadFailure } from "./problemFields.ts";
import { CountOpenProblems } from "./problemQueries.ts";
import { ProblemsOverview } from "./ProblemsOverview.ts";
import { noFilters, projectFilters, ProjectsPatch } from "./projectFilters.ts";
import { groupedProjects, previewProjects } from "./projectGroupCommands.ts";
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
  projectSections,
  type OverviewProject,
} from "./projectsView.ts";
import { repositoriesWithoutProject } from "./repositoriesWithoutProject.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  SearchFocused: { focused: Schema.Boolean },
  ClosedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: ProjectsPatch, focusView: Schema.Boolean },
  ShowedAll: {},
  Previewed: { preview: groupPreview(ProjectsView) },
  Resized: PhoneView.fields,
  ChangedView: { view: ProjectsView, details: Schema.optionalKey(Schema.Boolean) },
  FinishedSave: { state: SaveState },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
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
    admin: Schema.Boolean,
    route: OverviewRoute,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    searchFocused: Schema.Boolean,
    ...PhoneView.fields,
    viewing: groupPreview(ProjectsView),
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
      args: ({ props: { shown, snapshot, route } }) =>
        shown && !route.search.tab && snapshot?.projects.length
          ? repositoryQuery.args()
          : undefined,
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, shown, route }, queries, model }) => {
        if (!shown || route.search.tab || AsyncResult.isInitial(queries.preferences)) {
          return undefined;
        }

        const view = model.viewing?.view ?? savedView(queries.preferences);
        const simple = model.phone && !(model.viewing?.details ?? model.details);
        const needsCost = simple ? view.sort?.by === "cost" : usesCosts(view);

        return needsCost ? recentUsage(owner, "project") : undefined;
      },
    },
    openProblems: {
      query: CountOpenProblems,
      args: ({ props: { owner, shown } }) => (shown ? { owner } : undefined),
    },
  },
})
  .make({
    init: () => ({
      searchFocused: false,
      phone: false,
      details: false,
      viewing: null,
      dialog: null,
      actions: null,
      drag: null,
      changing: null,
    }),
    onPropsChange: ({ busy }, previous) =>
      previous.busy && !busy ? Message.FinishedChange() : undefined,
    update: {
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      Searched: ($, { search }) => $.run(narrow($.props.route, { q: search || undefined })),
      SearchFocused: ($, { focused }) => $.evolve({ searchFocused: focused }),
      ClosedSearch: ($) =>
        $.evolve({ searchFocused: false }).run(
          HtmlCommand.focus(searchButton, () => Component.noop),
        ),
      RequestedSearch: ($) =>
        $.evolve({ searchFocused: true })
          .run(HtmlCommand.focus(searchRef, () => Component.noop))
          .run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ searchFocused: true }).run(
          narrow($.props.route, { q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Filtered: ($, { patch, focusView }) =>
        $.run(
          narrow($.props.route, patch),
          ...(focusView ? [HtmlCommand.focus(viewTrigger, () => Component.noop)] : []),
        ),
      ShowedAll: ($) =>
        $.evolve({ searchFocused: true }).run(
          narrow($.props.route, { ...noFilters, q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      Previewed: ($, { preview }) => $.evolve({ viewing: preview }),
      ChangedView: ($, { view, details = $.model.details }) => {
        const saved = savedView($.queries.preferences);

        const next = $.evolve({ viewing: null, dialog: null, details }).run(
          ...rememberDetails("projects", { current: $.model.details, details }),
        );

        return Equal.equals(view, saved)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "projects", view), (state) =>
                Message.FinishedSave({ state }),
              ),
              ...(saved.grouped && !view.grouped
                ? [narrow($.props.route, { group: undefined })]
                : []),
            );
      },
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("projects", state)),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null, viewing: null }),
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
      watchPhoneView("projects", Message.Resized),
      props.shown &&
        !props.route.search.tab &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { searchFocused, phone, details, viewing, dialog, actions, drag }) => {
      const { route, snapshot: source, blocked, busy } = h.props;
      const snapshot = source && previewProjects(source, viewing?.groups);

      if (snapshot === null) {
        return h.div();
      }

      const showingProblems = route.search.tab === "problems";
      const totals = loadedValue(h.queries.openProblems);

      const tabs = h.div.class("pb-px").children(
        PageTabs(h, {
          label: "Project views",
          tabs: [
            { label: "Overview", href: AppRoute.Projects.href(), current: !showingProblems },
            {
              label: "Problems",
              href: AppRoute.Projects.href({ search: { tab: "problems" } }),
              current: showingProblems,
              total: totals?.reduce((sum, row) => sum + row.problems, 0) ?? null,
            },
          ],
        }),
      );

      const layout = "mx-auto w-full max-w-repositories flex-1 space-y-3 px-4 pt-1 pb-16 sm:px-8";

      if (showingProblems) {
        return h.div
          .class(layout, clearsAppHeader)
          .children(
            tabs,
            ProblemsOverview(h, { props: { owner: h.props.owner, route, snapshot } }),
          );
      }

      const { groups } = snapshot.directory;

      const saved = savedView(h.queries.preferences);

      const dialogs =
        dialog !== null &&
        ProjectOptions(h, {
          key: "options",
          props: {
            dialog,
            view: saved,
            ...(phone && { phoneDetails: details }),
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
              Button(h, {
                className: "max-md:min-h-11",
                tone: "quiet",
                onPress: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
              }).children("Manage groups"),
            dialogs,
          );
      }

      const view = viewing?.view ?? saved;
      const simple = phone && !(viewing?.details ?? details);
      const fleet = currentFleet(h.queries.fleet);
      const projects = describeProjects(snapshot, fleet, loadedValue(h.queries.openProblems));
      const several = projects.length > 1;
      const search = route.search.q ?? "";
      const filters = (several && route.search.filters) || [];
      const costs = recentCosts(h.queries.usage);

      const choices = groupChoices(groups, projects, {
        hideEmptyGroups: view.hideEmptyGroups,
        others: "Other projects",
      });

      const chosenGroup =
        saved.grouped && !view.grouped
          ? undefined
          : choices.find(({ selection }) => selection !== null && selection === route.search.group);

      const selection = chosenGroup?.selection ?? null;

      const changeFilters = (patch: ProjectsPatch) =>
        Message.Filtered({
          patch,
          focusView: !several && !view.grouped && patch.group === undefined,
        });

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
        (simple || filters.includes("openProblems")) && loadedValue(h.queries.openProblems) === null
          ? describeLoadFailure(failureOf(h.queries.openProblems), "open problems")
          : null;

      const allColumns = view.hiddenColumns.length === 0;
      const columns = simple ? [] : shownColumns(overviewColumns, view);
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

      return h.div.class(layout, clearsAppHeader, holdsLiftedRow(drag)).children(
        tabs,
        FilterBar(h, {
          toolbar: true,
          key: "filters",
          shown: h.props.shown,
          status: {
            text: counted ? plural(found, "project") : null,
            separateCount: found !== (chosenGroup?.count ?? projects.length),
            hint: null,
            note: null,
            searching: false,
          },
          temporaryShortcuts: !view.grouped,
          filters: projectFilters({
            several,
            groups: view.grouped || selection !== null ? choices : [],
            selection,
            active: filters,
            count,
            onChange: changeFilters,
          }),
          onClear: changeFilters(noFilters),
          search: toolbarSearch(h, {
            focused: searchFocused,
            onFocus: Message.SearchFocused({ focused: true }),
            onBlur: Message.SearchFocused({ focused: false }),
            onOpen: Message.RequestedSearch(),
            onClose: Message.ClosedSearch(),
            inputRef: searchRef,
            label: "Search projects",
            value: search,
            onSearch: (text) => Message.Searched({ search: text }),
            onClear: Message.ClearedSearch(),
          }),
          actions: [
            RowHeightButtons(h, view, changeView),
            viewButton(h, Message.OpenedDialog({ dialog: { _tag: "Display" } })),
            h.props.admin &&
              fleet?.machines.some(
                ({ t3CodeVersion, allowsT3Projects }) => t3CodeVersion !== null || allowsT3Projects,
              ) &&
              h.a
                .key("sync-to-t3-code")
                .attrs({
                  href: AppRoute.SyncToT3Code.href(),
                  title: syncToT3Code,
                  "aria-label": syncToT3Code,
                })
                .class(viewButtonClass)
                .children(Icon(h, FolderSync)),
            h.button
              .key("create")
              .attr("type", "button")
              .disabled(blocked)
              .class(addButtonClass)
              .on("click", Message.RequestedProject({ groupId }))
              .children(Icon(h, Plus), h.span.class("max-md:sr-only").children("Create project")),
          ],
        }),
        uncountedProblems !== null &&
          h.p.attr("role", "status").class("text-sm text-ink-muted").children(uncountedProblems),
        h.div
          .class("@container", allColumns && "md:pe-32")
          .onMount(
            followDrag<Message>({
              disabled: busy || !grouped || h.isRunning(ArrangeGroups),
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
                h.div
                  .style({ "--overview-columns": "minmax(12rem,1.7fr)" })
                  .class("isolate space-y-5", allColumns && "md:-me-32")
                  .children(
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
                            simple,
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
                          Button(h, {
                            className: "max-md:min-h-11",
                            onPress: Message.ShowedAll(),
                          }).children("Show all projects"),
                        ),
                  ),
            }),
          ),
        dialogs,
      );
    },
  })
  .pipe(Component.provide([SavePreference.layer, ReadUsage.layer, CountOpenProblems.layer]));
