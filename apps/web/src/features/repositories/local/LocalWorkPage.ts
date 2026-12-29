import { Effect, Equal, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { changedMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { projectIcon } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  LocalWorkPage as WorkPage,
  localWorkPageSize,
  LocalWorkQuery,
  WorkFilter,
} from "@fleetfrog/protocol/dashboard/localWork";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultLocalWorkView, LocalWorkView } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { RowHeightButtons } from "../../overview/LayoutButtons.ts";
import { toolClass, DisplayOptions } from "../../overview/overviewMenus.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../../overview/phoneDetails.ts";
import { preview, viewDraft } from "../../overview/ViewDialog.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../../preferences/SavePreference.ts";
import { viewSaveNotice } from "../../preferences/viewSaveNotice.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { EditGrid, GridEdit, layoutFailure } from "../gridLayout.ts";
import { CurrentLayout } from "../RepositoryLayoutService.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { columns, localWorkRows } from "./localWorkRows.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export class LiveLocalWork extends Query.StreamService<LiveLocalWork>()("web/LiveLocalWork", {
  args: { owner: Schema.NullOr(Schema.String), input: LocalWorkQuery },
  success: Schema.NullOr(watchResult(WorkPage)),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ input, owner }) =>
          hub
            .watch((client) =>
              client.WatchLocalWork(input, { headers: { "x-fleetfrog-owner": owner ?? "open" } }),
            )
            .pipe(
              Stream.merge(
                hub.fleet.pipe(
                  Stream.filter(({ status }) => status !== "Connecting" && status !== "Live"),
                  Stream.as(null),
                ),
              ),
            ),
    ),
  );
}

const layoutChange = notice("repository-layout");
const searchRef = Html.ref("Local work search", "input");

const Message = UiSchema.TaggedEnum({
  Searched: { query: Schema.String },
  Cleared: {},
  FocusedSearch: {},
  Filtered: { filter: Schema.NullOr(WorkFilter) },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChoseProject: { project: Schema.NullOr(Schema.String) },
  ClearedFilters: {},
  Resized: PhoneView.fields,
  ChangedView: { view: LocalWorkView },
  Saved: { state: SaveState },
  ToggledView: { draft: viewDraft(LocalWorkView) },
  ChangedVisibility: { edit: GridEdit.cases.Hide },
  Failed: { error: Schema.String },
  ChangedMenu: { change: ContextMenuChange },
});

const states = {
  changes: "Changes",
  push: "To push",
  untracked: "Without upstream",
  stashes: "Stashes",
  cleanup: "Merged worktrees",
  hidden: "Hidden",
};

const reasons = {
  offline: "Offline",
  unread: "Not fully scanned",
  partial: "Incomplete scan",
  stale: "Scan overdue",
};

function warnings<M>(h: Html.H<M>, page: WorkPage, machines: ReadonlyMap<string, Machine>) {
  const details = page.warnings.map(({ machine: id, reason, readAt }) => {
    const machine = machines.get(id);

    return h.span
      .key(id)
      .class("block max-md:wrap-anywhere md:truncate")
      .children(
        machine ? MachineLabel(h, { key: id, machine }) : "Unknown machine",
        " · ",
        reasons[reason],
        " · ",
        readAt
          ? ["Last status scan ", RelativeTime(h, { key: id, props: { at: readAt } })]
          : "Not read yet",
      );
  });

  if (!details.length) {
    return null;
  }

  return h.details
    .class("rounded-md bg-changes-soft px-3 text-sm text-changes")
    .children(
      h.summary
        .class("flex min-h-10 max-md:min-h-11 cursor-pointer items-center gap-2")
        .children(
          Icon(h, TriangleAlert),
          h.span
            .class("md:truncate")
            .children(plural(details.length, "machine") + " with missing or old readings"),
        ),
      h.div.class("max-h-48 space-y-1 overflow-y-auto overscroll-contain pb-3").children(details),
    );
}

export const LocalWorkPage = Html.component({
  name: "LocalWorkPage",
  props: Schema.Struct({
    route: AppRoute.subset(["LocalWork"]),
    owner: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    ...PhoneView.fields,
    viewing: viewDraft(LocalWorkView),
    menu: Schema.NullOr(OpenContextMenu),
  }),
  reads: { toasts: { provider: ToastProvider, optional: true } },
  message: Message,
  queries: {
    hub: fleetQuery,
    session: { query: CurrentSession, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    layout: { query: CurrentLayout, args: () => ({}) },
    projects: {
      query: LiveProjects,
      args: ({ props }) => (props.owner === null ? undefined : { owner: props.owner }),
    },
    work: {
      query: LiveLocalWork,
      args: ({ props, queries }) => {
        const { search } = props.route;
        const projects = AsyncResult.getOrElse(queries.projects, () => null)?.projects;
        const project = projects?.find(({ projectId }) => projectId === search.project);

        if (!AsyncResult.isSuccess(queries.layout) || (search.project !== undefined && !project)) {
          return undefined;
        }

        return {
          owner: props.owner,
          input: {
            hidden: queries.layout.value.hidden ?? [],
            query: search.q ?? "",
            filter: search.filter ?? null,
            machine: search.machine ?? null,
            page: search.page ?? 0,
            repositories: project?.links.map(({ key }) => RepositoryKey.make(key)) ?? null,
          },
        };
      },
    },
  },
})
  .make({
    init: () => ({ phone: false, details: false, viewing: null, menu: null }),
    subscriptions: ({ props, queries }) => [
      watchPhoneView("localWork", Message.Resized),
      (queries.work.waiting ||
        (props.route.search.project !== undefined && queries.projects.waiting)) &&
        Router.unsettled,
      HtmlSubscription.shortcuts([{ key: "/", message: Message.FocusedSearch() }]),
    ],
    update: {
      Searched: ($, { query }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            q: query || undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      Cleared: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: undefined, page: undefined }).pipe(
            Command.asNoop,
          ),
          HtmlCommand.focus(searchRef, () => Component.noop),
        ),
      FocusedSearch: ($) =>
        $.run(
          HtmlCommand.focus(searchRef, () => Component.noop),
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      Filtered: ($, { filter }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            filter: filter ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      ChoseMachine: ($, { machine }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machine: machine ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      ChoseProject: ($, { project }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            project: project ?? undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      ClearedFilters: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            filter: undefined,
            machine: undefined,
            project: undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      ChangedView: ($, { view }) => {
        const details = $.model.viewing?.details ?? $.model.details;

        const saved =
          AsyncResult.getOrElse($.queries.preferences, () => null)?.localWork ??
          defaultLocalWorkView;

        const next = $.evolve({ viewing: null, details }).run(
          ...rememberDetails("localWork", { current: $.model.details, details }),
        );

        return Equal.equals(view, saved)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "localWork", view), (state) =>
                Message.Saved({ state }),
              ),
            );
      },
      Saved: ($, { state }) => $.send(ToastProvider, viewSaveNotice("local-work", state)),
      ToggledView: ($, { draft }) => $.evolve({ viewing: draft }),
      ChangedVisibility: ($, { edit }) =>
        $.evolve({ menu: null })
          .send(ToastProvider, layoutChange.cleared)
          .run(
            HtmlCommand.focus(searchRef, () => Component.noop),
            EditGrid.make({ edit }).pipe(
              Command.match({
                onFailure: (error) => Message.Failed({ error: layoutFailure(error) }),
                onSuccess: () => Component.noop,
              }),
            ),
          ),
      Failed: ($, { error }) => $.send(ToastProvider, layoutChange.failed(error)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change)($.model.menu) }),
    },
    view: (h, { viewing, menu, phone, details }) => {
      const { search } = h.props.route;
      const { work, hub, session, preferences, projects } = h.queries;

      const view =
        preview(viewing) ??
        (AsyncResult.isSuccess(preferences) ? preferences.value.localWork : defaultLocalWorkView);

      const changeView = (next: LocalWorkView) => Message.ChangedView({ view: next });
      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page", "Hub");
      }

      const machines = fleet.machines.filter((m) => m.features.repositories);
      const byId = new Map(machines.map((machine) => [machine.id, machine]));
      const snapshot = AsyncResult.getOrElse(projects, () => null);
      const list = snapshot?.projects ?? [];

      const missingProject =
        search.project !== undefined && !list.some(({ projectId }) => projectId === search.project);

      const projectUnavailable =
        missingProject && (h.props.owner === null || !AsyncResult.isInitial(projects));

      const result = missingProject ? null : AsyncResult.getOrElse(work, () => null);
      const page = result?._tag === "Ready" ? result.value : null;
      const count = page?.counts[search.filter ?? "all"] ?? 0;
      const index = search.page ?? 0;
      const cleanup = search.filter === "cleanup";

      const lastPage = Math.max(0, Math.ceil(count / localWorkPageSize) - 1);

      const empty = cleanup
        ? "No merged worktrees to review."
        : page?.warnings.length
          ? "No matching work in the available readings."
          : "No matching local work.";

      const link = (number: number) =>
        AppRoute.LocalWork.href({ search: { ...search, page: number } });

      const content = h.div.class(
        "flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6",
        viewing?.preview && "max-md:pb-24",
      );

      return content.children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Repos"),
        FilterBar(h, {
          key: "filters",
          shown: true,
          navigation: repositoryViews(h, "local-work", { admin: isAdmin(session) }).class(
            "max-md:[&_a]:min-h-11 max-md:[&_a]:min-w-11",
          ),
          status: {
            text: page ? plural(count, "item") : null,
            hint: null,
            note: null,
            searching: work.waiting,
          },
          search: overviewSearch(h, {
            inputRef: searchRef,
            label: "Search local work",
            value: search.q ?? "",
            shortcut: true,
            onSearch: (query) => Message.Searched({ query }),
            onClear: Message.Cleared(),
          }),
          filters: [
            singleFilter({
              id: "state",
              active: search.filter,
              label: (value) => states[value],
              options: WorkFilter.literals
                .filter((value) => value !== "cleanup" || cleanup || isAdmin(session))
                .map((value) => ({
                  value,
                  label: states[value],
                  count: page?.counts[value] ?? null,
                })),
              shortcuts: { allCount: page?.counts.all ?? null },
              onChange: (value) => Message.Filtered({ filter: value ?? null }),
            }),
            singleFilter({
              id: "machine",
              picture: (id) => byId.get(id),
              active: search.machine,
              label: (value) => {
                const machine = byId.get(value);

                return machine ? machineLabel(machine) : "Unknown machine";
              },
              options: machines.map((machine) => ({
                value: machine.id,
                label: machineLabel(machine),
                count: null,
              })),
              onChange: (value) => Message.ChoseMachine({ machine: value ?? null }),
            }),
            (h.props.owner !== null || missingProject) &&
              singleFilter({
                id: "project",
                picture: (id) => projectIcon(snapshot, id),
                active: search.project,
                label: (value) =>
                  list.find(({ projectId }) => projectId === value)?.name ?? "Unknown project",
                options: list.map(({ projectId, name }) => ({
                  value: projectId,
                  label: name,
                  count: null,
                })),
                onChange: (value) => Message.ChoseProject({ project: value ?? null }),
              }),
          ],
          onClear: Message.ClearedFilters(),
          actions: [
            RowHeightButtons(h, view, changeView),
            DisplayOptions(h, {
              draft: viewing,
              ...(phone && { phoneDetails: details }),
              view,
              defaultView: defaultLocalWorkView,
              columns,
              onDraft: (draft) => Message.ToggledView({ draft }),
              onApply: changeView,
            }),
          ],
        }),
        result?._tag === "Failed" && h.p.attr("role", "alert").children(result.message),
        projectUnavailable
          ? h.p
              .attr("role", "status")
              .class("py-16 text-center text-sm text-ink-muted")
              .children(
                "This project is unavailable. ",
                h.button
                  .attr("type", "button")
                  .class("text-accent underline max-md:min-h-11")
                  .on("click", Message.ChoseProject({ project: null }))
                  .children("Clear project filter"),
              )
          : result === null && pageLoadingMark(h, "Hub"),
        page && [
          warnings(h, page, byId),
          page.rows.length
            ? localWorkRows(h, page, {
                machines: byId,
                phone,
                simple: phone && !(viewing?.preview ? (viewing.details ?? details) : details),
                view,
                menu,
                layout: AsyncResult.getOrElse(h.queries.layout, () => null),
                onVisibility: (edit) => Message.ChangedVisibility({ edit }),
                onChange: (change) => Message.ChangedMenu({ change }),
              })
            : h.p
                .class("py-16 text-center text-sm text-ink-muted")
                .children(count > 0 ? "This page is empty." : empty),
          (index > 0 || count > localWorkPageSize) &&
            h.nav
              .attr("aria-label", "Results")
              .class("flex items-center justify-center gap-4 text-sm")
              .children(
                index > 0 &&
                  h.a
                    .class(toolClass(false))
                    .attr("href", link(Math.min(index - 1, lastPage)))
                    .children(index > lastPage + 1 ? "Last page" : "Previous"),
                `Page ${index + 1}`,
                count > (index + 1) * localWorkPageSize &&
                  h.a
                    .class(toolClass(false))
                    .attr("href", link(index + 1))
                    .children("Next"),
              ),
        ],
      );
    },
  })
  .pipe(
    Component.provide([
      LiveLocalWork.layer,
      LiveProjects.layer,
      SavePreference.layer,
      EditGrid.layer,
    ]),
  );
