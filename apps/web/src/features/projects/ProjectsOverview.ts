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
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import {
  defaultProjectsView,
  ProjectsView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { GroupDialog, GroupDialogs, managingGroups } from "../groups/GroupDialogs.ts";
import { manageGroupsButton, manageGroupsRef } from "../groups/manageGroupsButton.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { overviewViewMenu } from "../overview/overviewMenus.ts";
import { overviewSearch } from "../overview/overviewSearch.ts";
import { groupChoices } from "../overview/overviewSections.ts";
import { OverviewTable } from "../overview/OverviewTable.ts";
import { addButtonClass } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage, usesCosts } from "../usage/recentCosts.ts";
import { editorProps, Page } from "./directoryModel.ts";
import { firstProject } from "./firstProject.ts";
import { noFilters, projectFilters, ProjectsPatch } from "./projectFilters.ts";
import { groupedProjects } from "./projectGroupCommands.ts";
import { overviewColumns, projectRow } from "./projectRow.ts";
import { OverviewRoute } from "./projectSelection.ts";
import { countPassing, describeProjects, projectSections } from "./projectsView.ts";
import { describeLoadFailure } from "./recordFields.ts";
import { CountOpenProblems } from "./recordQueries.ts";
import { repositoriesWithoutProject } from "./repositoriesWithoutProject.ts";

const Events = UiSchema.TaggedEnum({ Opened: { page: Page } });

const Message = UiSchema.TaggedEnum({
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: ProjectsPatch },
  ShowedAll: {},
  ToggledView: { open: Schema.Boolean },
  ChangedView: { view: ProjectsView },
  FinishedSave: { state: SaveState },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
  ReturnedToToolbar: {},
  RequestedProject: { groupId: Schema.NullOr(Schema.String) },
  RequestedRepositories: {},
});

const searchRef = Html.ref("Project search", "input");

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
    owner: Schema.String,
    route: OverviewRoute,
    shown: Schema.Boolean,
  }),
  model: Schema.Struct({
    viewing: Schema.Boolean,
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  events: Events,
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
    init: () => ({ viewing: false, dialog: null }),
    update: {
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
      Filtered: ($, { patch }) => $.run(narrow($.props.route, patch)),
      ShowedAll: ($) =>
        $.run(
          narrow($.props.route, { ...noFilters, q: undefined }),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      ToggledView: ($, { open }) => $.evolve({ viewing: open }),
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
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      ReturnedToToolbar: ($) =>
        $.evolve({ dialog: null }).run(HtmlCommand.focus(manageGroupsRef, () => Component.noop)),
      RequestedProject: ($, { groupId }) =>
        $.emit(Events.Opened({ page: Page.Create({ groupId }) })),
      RequestedRepositories: ($) =>
        $.emit(Events.Opened({ page: Page.CreateSeveral({ groupId: null }) })),
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { viewing, dialog }) => {
      const { route, snapshot, blocked } = h.props;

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

      const chosenGroup = several
        ? choices.find(({ selection }) => selection !== null && selection === route.search.group)
        : undefined;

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

      const tableInset = view.hiddenColumns.length === 0 ? "md:pe-32 md:*:-me-32" : "";
      const changeView = (next: ProjectsView) => Message.ChangedView({ view: next });

      return h.div
        .class(
          "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
          clearsAppHeader,
        )
        .children(
          FilterBar(h, {
            key: "filters",
            shown: h.props.shown,
            status: {
              text: counted ? plural(found, "project") : null,
              hint: null,
              note: null,
              searching: false,
            },
            filters: several
              ? projectFilters({
                  groups: view.grouped || selection !== null ? choices : [],
                  selection,
                  active: filters,
                  count,
                  onChange: (patch) => Message.Filtered({ patch }),
                })
              : [],
            onClear: Message.Filtered({ patch: noFilters }),
            search: several
              ? overviewSearch(h, {
                  inputRef: searchRef,
                  label: "Search projects",
                  value: search,
                  onSearch: (text) => Message.Searched({ search: text }),
                  onClear: Message.ClearedSearch(),
                })
              : null,
            actions: [
              overviewViewMenu(h, {
                view,
                hasGroups: groups.length > 0,
                defaultView: defaultProjectsView,
                columns: overviewColumns,
                open: viewing,
                onOpenChange: (open) => Message.ToggledView({ open }),
                onChange: changeView,
              }),
              manageGroupsButton(h, { hasGroups: groups.length > 0, onPress: manageGroups }),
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
          h.div.class("@container space-y-5", tableInset).children(
            sections.map((section) =>
              OverviewTable(h, {
                kind: "project",
                section,
                title:
                  section.group?.name ??
                  chosenGroup?.label ??
                  (view.grouped && choices.length > 0 ? "Other projects" : "Projects"),
                columns: overviewColumns.filter(
                  ({ column }) => !view.hiddenColumns.includes(column),
                ),
                sort: view.sort,
                defaultSort: defaultProjectsView.sort,
                row: (item) => projectRow(h, item, { view, costs }),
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
          dialogs,
        );
    },
  })
  .pipe(Component.provide([SavePreference.layer, ReadUsage.layer, CountOpenProblems.layer]));
