import { DateTime, Effect, Equal, Schema, Stream, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { dayAndTime } from "#/ui/dateFormats.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { projectIcon } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { Switch } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { PullRequestPage, PullRequestQuery } from "@fleetfrog/protocol/dashboard/pullRequests";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultPullRequestsView, PullRequestsView } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { GithubIdentity } from "../../account/GithubIdentity.ts";
import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { RowHeightButtons } from "../../overview/LayoutButtons.ts";
import { DisplayOptions, menuRow, sortControl, toolClass } from "../../overview/overviewMenus.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../../overview/phoneDetails.ts";
import { editView, preview, viewDraft } from "../../overview/ViewDialog.ts";
import { viewCopy } from "../../preferences/preferenceCopy.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../../preferences/SavePreference.ts";
import { viewSaveNotice } from "../../preferences/viewSaveNotice.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { actionsAccess } from "../../settings/github/actionsAccess.ts";
import { CurrentLayout } from "../RepositoryLayoutService.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { checksOwner, columns, pullRequestRows, pullTitle } from "./pullRequestRows.ts";
import { TransferredRepository } from "./TransferredRepository.ts";

export class LivePullRequests extends Query.StreamService<LivePullRequests>()(
  "web/LivePullRequests",
  {
    args: { owner: Schema.NullOr(Schema.String), input: PullRequestQuery },
    success: Schema.NullOr(watchResult(PullRequestPage)),
    idleTimeToLive: 0,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ input, owner }) =>
          hub
            .watch((client) =>
              client.WatchPullRequests(input, {
                headers: { "x-fleetfrog-owner": owner ?? "open" },
              }),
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

const DismissedOwners = Schema.Array(Schema.String);

const dismissedOwners = (viewer: string | null) =>
  viewCopy(`fleetfrog.dismissedActions.${viewer ?? "open"}`, DismissedOwners, []);

const rememberDismissals = Command.make(
  "PullRequests/rememberDismissals",
  {
    args: {
      viewer: Schema.NullOr(Schema.String),
      owners: DismissedOwners,
      dismiss: Schema.Boolean,
    },
  },
  ({ viewer, owners, dismiss }) =>
    Effect.sync(() => {
      const copy = dismissedOwners(viewer);
      const others = copy.load().filter((owner) => !owners.includes(owner));

      copy.save(dismiss ? [...others, ...owners] : others);

      return Component.noop;
    }),
);

const access = Html.ref("Actions access", "p");
const queue = Html.ref("Pull request filter", "a");
const searchRef = Html.ref("Pull request search", "input");

const Message = UiSchema.TaggedEnum({
  Setup: { owner: Schema.String },
  Dismissed: { owner: Schema.String, url: Schema.String },
  Linking: { pending: Schema.Boolean },
  Read: { identified: Schema.Boolean, restored: Schema.Array(Schema.String) },
  Searched: { query: Schema.String },
  Cleared: {},
  FocusedSearch: {},
  ChoseGroup: { group: Schema.NullOr(RepositoryGroupId) },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChoseProject: { project: Schema.NullOr(Schema.String) },
  ClearedFilters: {},
  Resized: PhoneView.fields,
  ChangedView: { view: PullRequestsView },
  Saved: { state: SaveState },
  ToggledView: { draft: viewDraft(PullRequestsView) },
});

export const PullRequestsPage = Html.component({
  name: "PullRequestsPage",
  props: Schema.Struct({
    route: AppRoute.subset(["PullRequests"]),
    owner: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({
    ...PhoneView.fields,
    linking: Schema.Boolean,
    dismissed: DismissedOwners,
    viewing: viewDraft(PullRequestsView),
  }),
  reads: { toasts: { provider: ToastProvider, optional: true } },
  message: Message,
  queries: {
    hub: fleetQuery,
    layout: { query: CurrentLayout, args: () => ({}) },
    session: { query: CurrentSession, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    projects: {
      query: LiveProjects,
      args: ({ props }) => (props.owner === null ? undefined : { owner: props.owner }),
    },
    work: {
      query: LivePullRequests,
      onChange: (result) => {
        const entry = AsyncResult.getOrElse(result, () => null);

        if (entry?._tag !== "Ready") {
          return undefined;
        }

        const { rows, identified } = entry.value;
        const readable = new Set<string>();
        const denied = new Set<string>();

        for (const row of rows) {
          if (row.actions === "needs-access") {
            denied.add(checksOwner(row).toLowerCase());
          } else if (row.actions && row.actions !== "unavailable") {
            readable.add(checksOwner(row).toLowerCase());
          }
        }

        return Message.Read({
          identified,
          restored: [...readable].filter((owner) => !denied.has(owner)),
        });
      },
      args: ({ props, queries, model }) => {
        const { search } = props.route;
        const projects = AsyncResult.getOrElse(queries.projects, () => null)?.projects;
        const project = projects?.find(({ projectId }) => projectId === search.project);

        const group = AsyncResult.getOrElse(queries.layout, () => null)?.groups.find(
          (item) => item.id === search.group,
        );

        if ((search.project !== undefined && !project) || (search.group !== undefined && !group)) {
          return undefined;
        }

        const view =
          preview(model.viewing) ??
          AsyncResult.getOrElse(queries.preferences, () => null)?.pullRequests ??
          defaultPullRequestsView;

        return {
          owner: props.owner,
          input: {
            sort: view.sort,
            groupByRepo: view.groupByRepo,
            query: search.q ?? "",
            filter: search.all ? ("all" as const) : ("personal" as const),
            machine: search.machine ?? null,
            page: search.page ?? 0,
            repositories:
              project?.links
                .map(({ key }) => RepositoryKey.make(key))
                .filter((key) => !group || group.repositories.includes(key)) ??
              group?.repositories ??
              null,
          },
        };
      },
    },
  },
})
  .make({
    init: ({ props }) => ({
      phone: false,
      details: false,
      linking: false,
      viewing: null,
      dismissed: dismissedOwners(props.owner).load(),
    }),
    subscriptions: ({ props, queries }) => [
      watchPhoneView("pullRequests", Message.Resized),
      (queries.work.waiting ||
        (props.route.search.project !== undefined && queries.projects.waiting)) &&
        Router.unsettled,
      HtmlSubscription.shortcuts([{ key: "/", message: Message.FocusedSearch() }]),
    ],
    update: {
      Setup: ($, { owner }) => $.run(HtmlCommand.focus(access.at(owner), () => Component.noop)),
      Dismissed: ($, { owner, url }) => {
        const key = owner.toLowerCase();

        return $.evolve({ dismissed: [...$.model.dismissed, key] }).run(
          rememberDismissals.make({ viewer: $.props.owner, owners: [key], dismiss: true }),
          HtmlCommand.focus(pullTitle.at(url), () => Component.noop),
        );
      },
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      ChangedView: ($, { view }) => {
        const details = $.model.viewing?.details ?? $.model.details;

        const saved =
          AsyncResult.getOrElse($.queries.preferences, () => null)?.pullRequests ??
          defaultPullRequestsView;

        const next = $.evolve({ viewing: null, details }).run(
          ...rememberDetails("pullRequests", { current: $.model.details, details }),
          ...($.props.route.search.page &&
          (!Equal.equals(saved.sort, view.sort) || saved.groupByRepo !== view.groupByRepo)
            ? [
                Router.patchSearch(AppRoute, $.props.route, { page: undefined }).pipe(
                  Command.asNoop,
                ),
              ]
            : []),
        );

        return Equal.equals(view, saved)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "pullRequests", view), (state) =>
                Message.Saved({ state }),
              ),
            );
      },
      Saved: ($, { state }) => $.send(ToastProvider, viewSaveNotice("pull-requests", state)),
      ToggledView: ($, { draft }) => $.evolve({ viewing: draft }),
      Linking: ($, { pending }) => $.evolve({ linking: pending }),
      Read: ($, { identified, restored }) => {
        const dismissed = $.model.dismissed.filter((owner) => !restored.includes(owner));

        const next =
          dismissed.length === $.model.dismissed.length
            ? $
            : $.evolve({ dismissed }).run(
                rememberDismissals.make({
                  viewer: $.props.owner,
                  owners: restored,
                  dismiss: false,
                }),
              );

        if (!identified || !$.model.linking) {
          return next;
        }

        return next.evolve({ linking: false }).run(
          Router.patchSearch(AppRoute, $.props.route, { page: undefined, all: undefined }).pipe(
            Command.asNoop,
          ),
          HtmlCommand.focus(queue, () => Component.noop),
        );
      },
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
      ChoseGroup: ($, { group }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            group: group ?? undefined,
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
            group: undefined,
            machine: undefined,
            project: undefined,
            page: undefined,
          }).pipe(Command.asNoop),
        ),
    },
    view: (h, { viewing, phone, details, dismissed }) => {
      const { search } = h.props.route;
      const { work, hub, session, preferences, projects } = h.queries;

      const view =
        preview(viewing) ??
        (AsyncResult.isSuccess(preferences)
          ? preferences.value.pullRequests
          : defaultPullRequestsView);

      const current = viewing?.view ?? view;
      const changeView = (next: PullRequestsView) => Message.ChangedView({ view: next });

      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page", "Hub");
      }

      const machines = fleet.machines.filter((m) => m.features.repositories);
      const names = new Map(machines.map((machine) => [machine.id, machineLabel(machine)]));
      const snapshot = AsyncResult.getOrElse(projects, () => null);
      const list = snapshot?.projects ?? [];

      const groups = AsyncResult.getOrElse(h.queries.layout, () => null)?.groups ?? [];

      const missingGroup =
        search.group !== undefined && !groups.some((group) => group.id === search.group);

      const missingProject =
        search.project !== undefined && !list.some(({ projectId }) => projectId === search.project);

      const projectUnavailable =
        missingProject && (h.props.owner === null || !AsyncResult.isInitial(projects));

      const result =
        missingProject || missingGroup ? null : AsyncResult.getOrElse(work, () => null);

      const page = result?._tag === "Ready" ? result.value : null;
      const all = search.all || !page?.identified;
      const count = page ? (all ? page.total : page.personal) : 0;
      const index = search.page ?? 0;

      const empty = all
        ? "No matching pull requests."
        : "No matching reviews or pull requests of yours.";

      const lastPage = Math.max(0, Math.ceil(count / localWorkPageSize) - 1);

      const link = (number: number) =>
        AppRoute.PullRequests.href({ search: { ...search, page: number } });

      const transfers = page?.transferred?.map((path) =>
        TransferredRepository(h, { key: path, props: { path } }),
      );

      const warning =
        page &&
        (!page.connected || page.limited || page.failed || page.unavailable || transfers?.length);

      const pending = page?.failed ? 0 : (page?.pending ?? 0);

      const noResults =
        warning || pending || page?.partial || page?.stale
          ? "No matches in the available readings."
          : empty;

      const simple = phone && !(viewing?.details ?? details);

      const needsAccess = new Map<string, string>();

      if (simple || !view.hiddenColumns.includes("checks")) {
        for (const row of page?.rows ?? []) {
          const owner = checksOwner(row);

          if (
            row.actions === "needs-access" &&
            !dismissed.includes(owner.toLowerCase()) &&
            !needsAccess.has(owner)
          ) {
            needsAccess.set(owner, row.url);
          }
        }
      }

      const readings =
        page &&
        (page.latestReadAt || pending > 0 || page.stale > 0) &&
        h.p
          .class("flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-muted")
          .children(
            pending > 0
              ? h.span.children(
                  page.limited
                    ? `${plural(pending, "repo")} not read yet`
                    : `Reading ${plural(pending, "repo")}…`,
                )
              : page.latestReadAt &&
                  h.span.children(
                    "Last read ",
                    RelativeTime(h, { key: "latest", props: { at: page.latestReadAt } }),
                  ),
            page.stale > 0 && h.span.children("Old readings for " + plural(page.stale, "repo")),
          );

      return h.div.class("flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6").children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Repos"),
        FilterBar(h, {
          key: "filters",
          shown: true,
          navigation: repositoryViews(h, "pull-requests", { admin: isAdmin(session) }),
          status: {
            text: page ? plural(count, "pull request") : null,
            hint: null,
            note: null,
            searching: work.waiting,
          },
          search: overviewSearch(h, {
            inputRef: searchRef,
            label: "Search pull requests",
            value: search.q ?? "",
            shortcut: true,
            onSearch: (query) => Message.Searched({ query }),
            onClear: Message.Cleared(),
          }),
          filters: [
            (groups.length > 0 || missingGroup) &&
              singleFilter({
                id: "group",
                active: search.group,
                label: (value) =>
                  groups.find((group) => group.id === value)?.name ?? "Unknown group",
                options: groups.map(({ id, name }) => ({ value: id, label: name, count: null })),
                onChange: (value) => Message.ChoseGroup({ group: value ?? null }),
              }),
            singleFilter({
              id: "machine",
              picture: (id) => machines.find((machine) => machine.id === id),
              active: search.machine,
              label: (value) => names.get(value) ?? "Unknown machine",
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
            page?.identified &&
              h.a
                .ref(queue)
                .class(toolClass(Boolean(search.all)))
                .attr(
                  "href",
                  AppRoute.PullRequests.href({
                    search: {
                      ...Struct.omit(search, ["page", "all"]),
                      ...(!search.all && { all: true as const }),
                    },
                  }),
                )
                .children(search.all ? "Just yours" : `All open (${page.total})`),
            RowHeightButtons(h, view, changeView),
            DisplayOptions(h, {
              draft: viewing,
              ...(phone && { phoneDetails: details }),
              view,
              defaultView: defaultPullRequestsView,
              columns,
              onDraft: (draft) => Message.ToggledView({ draft }),
              onApply: changeView,
              order: [
                sortControl(h, {
                  sort: current.sort,
                  sorts: [
                    { by: "title", label: "Title" },
                    ...columns.map(({ column, label }) => ({ by: column, label })),
                  ],
                  startsAscending: "title",
                  onChange: (sort) =>
                    Message.ToggledView({
                      draft: editView(viewing, {
                        ...current,
                        sort: sort ?? defaultPullRequestsView.sort,
                      }),
                    }),
                }),
              ],
              grouping: [
                h.div.class(menuRow).children(
                  h.span.attr("aria-hidden", "true").children("Group by repo"),
                  Switch(h, {
                    label: "Group by repo",
                    checked: current.groupByRepo,
                    onToggle: (groupByRepo) =>
                      Message.ToggledView({
                        draft: editView(viewing, { ...current, groupByRepo }),
                      }),
                  }),
                ),
              ],
            }),
          ],
        }),
        missingGroup &&
          !AsyncResult.isInitial(h.queries.layout) &&
          h.button
            .attr("type", "button")
            .on("click", Message.ChoseGroup({ group: null }))
            .children("Group unavailable. Clear group filter"),
        result?._tag === "Failed" && h.p.attr("role", "alert").children(result.message),
        projectUnavailable
          ? h.p
              .attr("role", "status")
              .class("py-16 text-center text-sm text-ink-muted")
              .children(
                "This project is unavailable. ",
                h.button
                  .attr("type", "button")
                  .class("text-accent underline")
                  .on("click", Message.ChoseProject({ project: null }))
                  .children("Clear project filter"),
              )
          : result === null &&
              (!missingGroup || AsyncResult.isInitial(h.queries.layout)) &&
              pageLoadingMark(h, "Hub"),
        page && [
          Boolean(warning) &&
            h.div
              .class("space-y-1 rounded-md bg-changes-soft px-3 py-2 text-sm text-changes")
              .children(
                transfers && transfers.length > 1
                  ? h.details.children(
                      h.summary
                        .class("cursor-pointer py-1 underline")
                        .children(
                          `${transfers.length} repos changed owners. Update their remotes to see pull requests`,
                        ),
                      h.div.class("ps-3").children(transfers),
                    )
                  : transfers,
                !page.connected &&
                  h.p.children(
                    "Only pull requests reported by machines are available. ",
                    h.props.owner === null
                      ? "Enable sign-in before connecting GitHub."
                      : isAdmin(session)
                        ? h.a
                            .class("underline")
                            .attr("href", AppRoute.GithubSettings.href())
                            .children("Connect GitHub")
                        : "Ask an admin to connect GitHub.",
                  ),
                page.limited &&
                  h.p.children(
                    "GitHub request limit. The hub is checking less often. ",
                    page.oldestStaleAt && [
                      "Oldest reading ",
                      RelativeTime(h, { key: "oldest", props: { at: page.oldestStaleAt } }),
                      ". ",
                    ],
                    page.retryAt &&
                      `Next check ${dayAndTime.format(DateTime.toDate(page.retryAt))}.`,
                  ),
                page.connected &&
                  (page.failed || page.unavailable > 0) &&
                  h.p.children(
                    page.failed && "GitHub couldn't refresh some repos.",
                    page.unavailable > 0 && [
                      page.failed && " ",
                      `GitHub refused ${plural(page.unavailable, "repo")}.`,
                    ],
                    isAdmin(session) && [
                      " ",
                      h.a
                        .class("underline")
                        .attr("href", AppRoute.GithubSettings.href())
                        .children("GitHub settings"),
                    ],
                  ),
              ),
          !page.identified &&
            page.connected &&
            (h.props.owner === null
              ? h.p.class("text-sm text-ink-muted").children("Enable sign-in to find your reviews.")
              : GithubIdentity(h, {
                  key: h.props.owner,
                  props: { owner: h.props.owner, inline: true },
                  onEmit: { Linking: (event) => Message.Linking(event) },
                })),
          search.machine &&
            h.p
              .class("text-sm text-ink-muted")
              .children(
                page.identified
                  ? "Review requests without a local branch stay visible."
                  : "Requests without a local branch stay visible.",
              ),
          page.rows.length
            ? pullRequestRows(h, page, machines, view, {
                snapshot,
                onSort: (sort) => changeView({ ...view, sort }),
                simple,
                setup: (owner) => (needsAccess.has(owner) ? Message.Setup({ owner }) : undefined),
                count,
              })
            : h.div
                .class("flex flex-col items-center gap-2 py-16 text-center text-sm text-ink-muted")
                .children(count > 0 ? "This page is empty." : noResults),
          ...[...needsAccess].map(([owner, url]) =>
            h.p
              .key(owner)
              .ref(access.at(owner))
              .attr("tabindex", "-1")
              .class("flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted")
              .children(
                isAdmin(session)
                  ? actionsAccess(h, owner)
                  : h.span.children(
                      `Ask an admin to give the ${owner} token read access to Actions.`,
                    ),
                h.button
                  .attr("type", "button")
                  .class("min-h-6 hover:underline pointer-coarse:min-h-11")
                  .on("click", Message.Dismissed({ owner, url }))
                  .children("Dismiss"),
              ),
          ),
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
          readings,
        ],
      );
    },
  })
  .pipe(Component.provide([LivePullRequests.layer, LiveProjects.layer, SavePreference.layer]));
