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
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { PullRequestPage, PullRequestQuery } from "@fleetfrog/protocol/dashboard/pullRequests";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { GithubToken } from "@fleetfrog/protocol/domain/github";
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
import { connectionForm } from "../../settings/connections/connectionForm.ts";
import { CurrentLayout } from "../RepositoryLayoutService.ts";
import { repositoryViews } from "../repositoryViews.ts";
import { pullRequestRows } from "./pullRequestRows.ts";

const { Form: LinkAccount } = connectionForm({
  service: "GithubIdentity",
  secret: GithubToken,
  label: "Token",
  placeholder: "github_pat_…",
  invalid: "Enter a fine-grained token. It starts with github_pat_.",
  explain: () => [
    "Use a token with public read-only access to identify your GitHub account. FleetFrog keeps your account ID and login and discards the token. You can revoke it after linking.",
  ],
  create: () => ({
    text: "Create a token on GitHub",
    href: "https://github.com/settings/personal-access-tokens/new?name=FleetFrog+identity&expires_in=1",
  }),
  connect: (client, token) => client.LinkGithub({ token }),
});

class UnlinkAccount extends Command.Service<UnlinkAccount>()("web/UnlinkGithub", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => save(hub.write((client) => client.LinkGithub({ token: null })))),
  );
}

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
  Link: { open: Schema.Boolean },
  Unlink: {},
  Unlinked: { state: SaveState },
});

export const PullRequestsPage = Html.component({
  name: "PullRequestsPage",
  props: Schema.Struct({
    route: AppRoute.subset(["PullRequests"]),
    owner: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ linking: Schema.Boolean, state: SaveState }),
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
    init: () => ({ linking: false, state: SaveState.Idle() }),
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
      Link: ($, { open }) => $.evolve({ linking: open }),
      Unlink: ($) =>
        $.evolve({ state: SaveState.Saving() }).run(
          UnlinkAccount.make({}).pipe(Command.map((state) => Message.Unlinked({ state }))),
        ),
      Unlinked: ($, { state }) => $.evolve({ state }),
    },
    view: (h, { linking, state }) => {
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

      const limited =
        page &&
        (!page.connected ||
          page.limited ||
          page.failed ||
          page.partial ||
          page.unavailable ||
          page.stale);

      const noResults = limited ? "No matches in the available readings." : empty;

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
          Boolean(limited) &&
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
                page.partial > 0 &&
                  h.p.children(
                    "Partial list for " +
                      plural(page.partial, "repo") +
                      ". Some reviews may be missing. Public repos can be restricted to personal requests. Each reading covers up to 100 requests and 20 reviewers.",
                  ),
                page.stale > 0 &&
                  h.p.children("Old readings for " + plural(page.stale, "repo") + "."),
              ),
          !page.identified &&
            page.connected &&
            h.p.class("text-sm text-ink-muted").children(
              h.props.owner === null
                ? "Enable sign-in to find your reviews."
                : [
                    "Showing everyone's pull requests. ",
                    h.button
                      .attr("type", "button")
                      .class("min-h-8 text-accent underline")
                      .on("click", Message.Link({ open: true }))
                      .children("Link GitHub to find your reviews"),
                  ],
            ),
          page.linked &&
            h.p
              .class("text-sm text-ink-muted")
              .children(
                "@" + page.linked + " · ",
                h.button
                  .attr("type", "button")
                  .class("min-h-8 text-accent underline")
                  .on("click", Message.Unlink())
                  .children("Unlink GitHub"),
                SaveStatus(h, { state }),
              ),
          linking &&
            LinkAccount(h, {
              key: "identity",
              props: { account: null, connected: false, dialog: "Link your GitHub account" },
              onEmit: { Done: () => Message.Link({ open: false }) },
            }),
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
  .pipe(Component.provide([LivePullRequests.layer, LiveProjects.layer, UnlinkAccount.layer]));
