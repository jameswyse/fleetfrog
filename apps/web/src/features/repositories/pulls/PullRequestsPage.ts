import { Effect, Schema, Stream, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { PullRequestPage, PullRequestQuery } from "@fleetfrog/protocol/dashboard/pullRequests";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { defaultLocalWorkView } from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId } from "@fleetfrog/protocol/domain/repositoryLayout";

import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { singleFilter } from "../../overview/filters/pageFilters.ts";
import { toolClass } from "../../overview/overviewMenus.ts";
import { overviewSearch } from "../../overview/overviewSearch.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { CurrentLayout } from "../RepositoryLayoutService.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { pullRequestRows } from "./pullRequestRows.ts";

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

const searchRef = Html.ref("Pull request search", "input");

const Message = UiSchema.TaggedEnum({
  Searched: { query: Schema.String },
  Cleared: {},
  FocusedSearch: {},
  ChoseGroup: { group: Schema.NullOr(RepositoryGroupId) },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChoseProject: { project: Schema.NullOr(Schema.String) },
  ClearedFilters: {},
});

export const PullRequestsPage = Html.component({
  name: "PullRequestsPage",
  props: Schema.Struct({
    route: AppRoute.subset(["PullRequests"]),
    owner: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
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
      args: ({ props, queries }) => {
        const { search } = props.route;
        const projects = AsyncResult.getOrElse(queries.projects, () => null)?.projects;
        const project = projects?.find(({ projectId }) => projectId === search.project);

        const group = AsyncResult.getOrElse(queries.layout, () => null)?.groups.find(
          (item) => item.id === search.group,
        );

        if ((search.project !== undefined && !project) || (search.group !== undefined && !group)) {
          return undefined;
        }

        return {
          owner: props.owner,
          input: {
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
    init: () => null,
    subscriptions: ({ props, queries }) => [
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
    view: (h) => {
      const { search } = h.props.route;
      const { work, hub, session, preferences, projects } = h.queries;

      const view = AsyncResult.isSuccess(preferences)
        ? preferences.value.localWork
        : defaultLocalWorkView;

      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page");
      }

      const machines = fleet.machines.filter((m) => m.features.repositories);
      const names = new Map(machines.map((machine) => [machine.id, machineLabel(machine)]));
      const list = AsyncResult.getOrElse(projects, () => null)?.projects ?? [];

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

      const warning = page && (!page.connected || page.limited || page.failed || page.unavailable);

      const noResults =
        warning || page?.partial || page?.stale ? "No matches in the available readings." : empty;

      return h.div.class("flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6").children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Repos"),
        FilterBar(h, {
          key: "filters",
          shown: true,
          navigation: repositoryViews(h, "pull-requests"),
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
              pageLoadingMark(h),
        page && [
          Boolean(warning) &&
            h.div
              .class("space-y-1 rounded-md bg-changes-soft px-3 py-2 text-sm text-changes")
              .children(
                !page.connected &&
                  h.p.children(
                    "Only branches reported by machines are available. ",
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
                  h.p.children("GitHub is limiting requests. Some readings may be old."),
                page.failed &&
                  h.p.children(
                    "GitHub couldn't refresh some repos. Check access in GitHub settings.",
                  ),
                page.connected &&
                  page.unavailable > 0 &&
                  h.p.children(
                    plural(page.unavailable, "repo") +
                      " without a current GitHub reading. Check access in GitHub settings.",
                  ),
              ),
          (page.latestReadAt || page.partial > 0 || page.stale > 0) &&
            h.div
              .class(
                "flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted",
              )
              .children(
                page.latestReadAt &&
                  h.span.children(
                    "Last read ",
                    RelativeTime(h, { key: "latest", props: { at: page.latestReadAt } }),
                  ),
                page.stale > 0 && h.span.children("Old readings for " + plural(page.stale, "repo")),
                page.partial > 0 &&
                  h.details
                    .class("min-w-0")
                    .children(
                      h.summary
                        .class("cursor-pointer underline decoration-dotted underline-offset-4")
                        .children(
                          "Some pull requests in " +
                            plural(page.partial, "repo") +
                            " may be missing",
                        ),
                      h.p
                        .class("mt-1 max-w-prose")
                        .children(
                          "GitHub can limit access to public repos or individual fields. Each reading covers up to 100 open pull requests per repo and 20 review requests per pull request.",
                        ),
                    ),
              ),
          !page.identified &&
            page.connected &&
            h.p
              .class("text-sm text-ink-muted")
              .children(
                h.props.owner === null
                  ? "Enable sign-in to find your reviews."
                  : h.a
                      .class("text-accent underline")
                      .attr("href", AppRoute.Account.href())
                      .children("Link GitHub in Profile to find your reviews"),
              ),
          search.machine &&
            h.p
              .class("text-sm text-ink-muted")
              .children(
                page.identified
                  ? "Review requests without a local branch stay visible."
                  : "Requests without a local branch stay visible.",
              ),
          page.rows.length
            ? pullRequestRows(h, page, view.compact ? "compact" : "regular")
            : h.p
                .class("py-16 text-center text-sm text-ink-muted")
                .children(count > 0 ? "This page is empty." : noResults),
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
  .pipe(Component.provide([LivePullRequests.layer, LiveProjects.layer]));
