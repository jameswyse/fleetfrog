import { Option, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { repositoryQuery, currentSnapshot } from "#/rpc/fleetQuery.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  type MenuSections,
  OpenContextMenu,
  openInNewTab,
} from "#/ui/ContextMenu.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Project } from "@fleetfrog/protocol/projects";

import { phoneWidth } from "../../overview/phoneDetails.ts";
import { preview, viewDraft } from "../../overview/ViewDialog.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { SavePreference } from "../../preferences/SavePreference.ts";
import { viewSaveNotice } from "../../preferences/viewSaveNotice.ts";
import { Filter } from "../../repositories/gridLayout.ts";
import { savedColumns, saveColumns, shownMachines } from "../../repositories/machineColumns.ts";
import { missingRepository } from "../../repositories/panel/missingRepository.ts";
import { panelQueries, runsOf } from "../../repositories/panel/panelQueries.ts";
import { repositoryMatches } from "../../repositories/repositoryFilter.ts";
import { repositoryFleet } from "../../repositories/repositoryFleet.ts";
import { RepositorySelection, selectionKey } from "../../repositories/RepositorySelection.ts";
import {
  repositoryBar,
  repositorySearch,
  repositoryStates,
} from "../../repositories/RepositoryToolbar.ts";
import { RepositoryView, repositoryViewOptions } from "../../repositories/ViewControls.ts";
import { addTo } from "../addTo.ts";
import { icon } from "../directoryIcons.ts";
import { Page } from "../directoryModel.ts";
import { repositoryTitle } from "../projectLabels.ts";
import { sortedCopies, projectRepositories } from "../projectRepositories.ts";
import { copiesTable, copyLink, involves, repositoryLink } from "./copiesTable.ts";
import { RepositoryBatchActions } from "./RepositoryBatchActions.ts";
import { repositoryHref } from "./repositoryHref.ts";
import { backToRepositories, repositoryHeading, repositoryPage } from "./repositoryPage.ts";

import type { ProjectLink } from "@fleetfrog/protocol/projects";

import type { RepositoryFilter } from "../../repositories/repositoryFilter.ts";

const Events = UiSchema.TaggedEnum({ Opened: { page: Page } });

const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  Opened: { page: Page },
  Searched: { query: Schema.String },
  ClearedSearch: {},
  ChangedView: { draft: viewDraft(RepositoryView) },
  Applied: { view: RepositoryView },
  Saved: { state: SaveState },
  ChangedMenu: { change: ContextMenuChange },
  Filtered: { filter: Filter },
  ChoseMachine: { machine: MachineId },
  ChosePath: { path: Schema.String },
  LeftRepository: { left: RepositorySelection },
  ReturnedToCopy: { copy: RepositorySelection },
  ReturnedToList: { repository: Schema.String },
});

type Message = typeof Message.Type;

const tabHeading = Html.ref("Repositories tab heading", "h3");

const nothingShown = {
  all: "No repos linked yet.",
  changes: "No copy has changes.",
  "out-of-sync": "Every copy is in sync.",
} satisfies Record<RepositoryFilter, string>;

const editRepo = ({ linkId, revision, title, key, purpose }: ProjectLink) =>
  Message.Opened({
    page: Page.Repository({ linkId, revision, title: title ?? "", key, purpose }),
  });

export const ProjectRepositories = Html.component({
  name: "ProjectRepositories",
  props: Schema.Struct({
    project: Project,
    route: AppRoute.subset(["Project"]),
    blocked: Schema.Boolean,
  }),
  model: Schema.Struct({
    phone: Schema.Boolean,
    viewing: viewDraft(RepositoryView),
    menu: Schema.NullOr(OpenContextMenu),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    ...panelQueries,
    fleet: repositoryQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
  },
})
  .make({
    init: () => ({ phone: false, viewing: null, menu: null }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
    ],
    onPropsChange: ({ route }, previous) => {
      const { repo: repository, machine = null } = previous.route.search;

      return repository !== undefined && route.search.repo === undefined
        ? Message.LeftRepository({ left: { repository, machine } })
        : undefined;
    },
    update: {
      Resized: ($, { phone }) => $.evolve({ phone }),
      Opened: ($, { page }) => $.emit(Events.Opened({ page })),
      Searched: ($, { query }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: query || undefined }).pipe(
            Command.asNoop,
          ),
        ),
      ClearedSearch: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: undefined }).pipe(Command.asNoop),
          HtmlCommand.focus(repositorySearch, () => Component.noop),
        ),
      ChangedView: ($, { draft }) => $.evolve({ viewing: draft }),
      Applied: ($, { view: { sort, ...columns } }) =>
        $.evolve({ viewing: null }).run(
          ...saveColumns($.queries.preferences, columns, (state) => Message.Saved({ state })),
          Router.patchSearch(AppRoute, $.props.route, {
            repoSort: sort === "attention" ? undefined : sort,
          }).pipe(Command.asNoop),
        ),
      Saved: ($, { state }) => $.send(ToastProvider, viewSaveNotice("grid", state)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      Filtered: ($, { filter }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            { filter: filter === "all" ? undefined : filter },
            { history: "push" },
          ).pipe(Command.asNoop),
        ),
      ChoseMachine: ($, { machine }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            { machine, path: undefined },
            { history: "push" },
          ).pipe(Command.asNoop),
        ),
      ChosePath: ($, { path }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { path }, { history: "push" }).pipe(
            Command.asNoop,
          ),
        ),
      LeftRepository: ($, { left }) =>
        $.run(
          HtmlCommand.measure(copyLink.at(selectionKey(left)), (box) =>
            Option.exists(box, ({ width }) => width > 0)
              ? Message.ReturnedToCopy({ copy: left })
              : Message.ReturnedToList({ repository: left.repository }),
          ),
        ),
      ReturnedToCopy: ($, { copy }) =>
        $.run(HtmlCommand.focus(copyLink.at(selectionKey(copy)), () => Component.noop)),
      ReturnedToList: ($, { repository }) =>
        $.run(HtmlCommand.focus(tabHeading, () => Component.noop, { preventScroll: true })).run(
          HtmlCommand.focus(repositoryLink.at(repository), () => Component.noop),
        ),
    },
    view: (h, { phone, viewing, menu }) => {
      const { project, route, blocked } = h.props;
      const { projectId, links, name } = project;

      const {
        filter,
        repo,
        machine,
        path,
        q: query = "",
        repoSort: sort = "attention",
      } = route.search;

      const list = Struct.pick(route.search, ["filter", "q", "repoSort"]);
      const hub = h.queries.fleet;
      const snapshot = currentSnapshot(hub);
      const runs = runsOf(h.queries.runs);

      if (repo !== undefined) {
        if (snapshot === null) {
          return waitingForHub(h, hub, "pane", "Repositories");
        }

        const { receivedAt } = snapshot;
        const fleet = repositoryFleet(snapshot.fleet);
        const link = links.find(({ key }) => key === repo);
        const repository = fleet.repositories.find(({ key }) => key === repo);

        const page = h.section
          .key(repo)
          .class("space-y-3")
          .children(
            backToRepositories(
              h,
              AppRoute.Project.href({
                params: { projectId },
                search: { tab: "repositories", ...list },
              }),
            ),
          );

        if (repository === undefined) {
          const { title, reason } = missingRepository(h, {
            fleet,
            repository: repo,
            admin: isAdmin(h.queries.session),
          });

          return page.children(repositoryHeading(h, title), reason);
        }

        return page.children(
          repositoryPage(h, {
            fleet,
            receivedAt,
            runs,
            repository,
            title: link ? repositoryTitle(link) : repository.label,
            purpose: link?.purpose ?? "",
            machine: machine ?? null,
            path: path ?? null,
            href: ({ id }) =>
              repositoryHref(projectId, {
                key: repo,
                machine: id,
                ...list,
              }),
            onChooseMachine: ({ id }) => Message.ChoseMachine({ machine: id }),
            onChoosePath: (chosen) => Message.ChosePath({ path: chosen }),
          }),
        );
      }

      const heading = h.h3
        .ref(tabHeading)
        .attr("tabindex", "-1")
        .class("sr-only")
        .children("Repos");

      const add = addTo(h, {
        label: "Link repos",
        disabled: blocked,
        onPress: Message.Opened({ page: Page.LinkMany() }),
      });

      const empty = (text: string) =>
        h.p
          .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
          .children(text);

      if (links.length === 0) {
        return h.section.class("space-y-3").children(heading, add, empty(nothingShown.all));
      }

      if (snapshot === null) {
        return waitingForHub(h, hub, "pane", "Repositories");
      }

      const fleet = repositoryFleet(snapshot.fleet);
      const chosen = filter ?? "all";
      const { repositories } = projectRepositories(links, fleet);
      const text = query.trim().toLowerCase();

      const matching = repositories.filter(
        ({ title, link, repository }) =>
          title.toLowerCase().includes(text) ||
          link.purpose.toLowerCase().includes(text) ||
          (repository !== null && repositoryMatches({ repository, filter: "all", query })),
      );

      const byState = (value: RepositoryFilter) =>
        value === "all"
          ? matching
          : matching.filter(
              ({ repository }) =>
                repository !== null && repositoryMatches({ repository, filter: value, query: "" }),
            );

      const view = { sort, ...savedColumns(h.queries.preferences) };
      const current = preview(viewing) ?? view;
      const shown = sortedCopies(byState(chosen), current.sort);

      const emptySearch =
        matching.length === 0 ? "No repos match your search." : "No repos match these filters.";

      const href = (key: string, on?: { readonly id: MachineId }) =>
        repositoryHref(projectId, { key, ...(on && { machine: on.id }), ...list });

      const target = shown.find((row) => row.link.linkId === menu?.target);

      const sections: MenuSections<Message> = target
        ? [
            target.repository ? [openInNewTab(h, href(target.key))] : [],
            [
              {
                kind: "action",
                label: "Edit repo",
                icon: icon(h, "edit"),
                onPick: editRepo(target.link),
                disabled: blocked,
              },
            ],
          ]
        : [];

      const compactSearch = query === "" && chosen === "all" && "max-md:[--filter-search-min:5rem]";

      return h.section.class("@container space-y-3", compactSearch).children(
        heading,
        repositoryBar(h, {
          states: repositoryStates,
          inlineStates: !phone,
          query,
          filter: chosen,
          shown: true,
          shortcut: false,
          count: (value) => byState(value).length,
          onFilter: (value) => Message.Filtered({ filter: value }),
          onSearch: (value) => Message.Searched({ query: value }),
          onClearSearch: Message.ClearedSearch(),
          actions: [
            repositoryViewOptions(
              h,
              {
                draft: viewing,
                view,
                onDraft: (draft) => Message.ChangedView({ draft }),
                onApply: (value) => Message.Applied({ view: value }),
              },
              fleet.machines,
            ),
            RepositoryBatchActions(h, {
              key: "actions",
              props: {
                fleet,
                phone,
                live: AsyncResult.isSuccess(hub) && hub.value.status === "Live",
                title: name,
                repositories: shown.flatMap(({ repository }) => repository ?? []),
              },
            }),
            add,
          ],
        }),
        shown.length === 0
          ? empty(text ? emptySearch : nothingShown[chosen])
          : ContextMenu(h, {
              key: "project-repos",
              label: target?.title ?? "Repo actions",
              open: target ? menu : null,
              onChange: (change) => Message.ChangedMenu({ change }),
              sections,
              view: (area) =>
                copiesTable(h, {
                  machines: shownMachines(fleet.machines, current).filter((on) =>
                    repositories.some(involves(on, runs)),
                  ),
                  repositories: shown,
                  runs,
                  href,
                  area,
                  blocked,
                  onEdit: editRepo,
                }),
            }),
      );
    },
  })
  .pipe(Component.provide(SavePreference.layer));
