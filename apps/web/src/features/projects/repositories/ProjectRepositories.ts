import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery, currentSnapshot } from "#/rpc/fleetQuery.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Project } from "@fleetfrog/protocol/projects";

import { repositoryMatches } from "../../repositories/checkoutSummary.ts";
import { filterChoices } from "../../repositories/filterChoices.ts";
import { Filter } from "../../repositories/gridLayout.ts";
import { missingRepository } from "../../repositories/panel/missingRepository.ts";
import { panelQueries, runsOf } from "../../repositories/panel/panelQueries.ts";
import { RepositorySelection, selectionKey } from "../../repositories/RepositorySelection.ts";
import { repositoryTitle } from "../projectLabels.ts";
import { attentionFirst, projectRepositories } from "../projectRepositories.ts";
import { copiesTable, copyLink, involves, repositoryLink } from "./copiesTable.ts";
import { RepositoryBatchActions } from "./RepositoryBatchActions.ts";
import { repositoryHref } from "./repositoryHref.ts";
import { backToRepositories, repositoryHeading, repositoryPage } from "./repositoryPage.ts";

import type { RepositoryFilter } from "../../repositories/checkoutSummary.ts";
import type { RepositoryCopies } from "../projectRepositories.ts";

const Message = UiSchema.TaggedEnum({
  Filtered: { filter: Filter },
  ChoseMachine: { machine: MachineId },
  ChosePath: { path: Schema.String },
  LeftRepository: { left: RepositorySelection },
  ReturnedToCopy: { copy: RepositorySelection },
  ReturnedToList: { repository: Schema.String },
});

const tabHeading = Html.ref("Repositories tab heading", "h3");

const nothingShown = {
  all: "No repositories linked yet.",
  changes: "No copy has changes.",
  "out-of-sync": "Every copy is in sync.",
} satisfies Record<RepositoryFilter, string>;

const isShown =
  (filter: RepositoryFilter) =>
  ({ repository }: RepositoryCopies) =>
    filter === "all" ||
    (repository !== null && repositoryMatches({ repository, filter, query: "" }));

export const ProjectRepositories = Html.component({
  name: "ProjectRepositories",
  props: Schema.Struct({ project: Project, route: AppRoute.subset(["Project"]) }),
  model: Schema.Null,
  message: Message,
  queries: { ...panelQueries, fleet: fleetQuery },
}).make({
  init: () => null,
  onPropsChange: ({ route }, previous) => {
    const { repo: repository, machine = null } = previous.route.search;

    return repository !== undefined && route.search.repo === undefined
      ? Message.LeftRepository({ left: { repository, machine } })
      : undefined;
  },
  update: {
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
  view: (h) => {
    const { project, route } = h.props;
    const { projectId, links, name } = project;
    const { filter, repo, machine, path } = route.search;
    const hub = h.queries.fleet;
    const snapshot = currentSnapshot(hub);
    const runs = runsOf(h.queries.runs);

    if (repo !== undefined) {
      if (snapshot === null) {
        return waitingForHub(h, hub, "pane");
      }

      const { fleet, receivedAt } = snapshot;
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
              search: { tab: "repositories", ...(filter && { filter }) },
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
              ...(filter && { filter }),
            }),
          onChooseMachine: ({ id }) => Message.ChoseMachine({ machine: id }),
          onChoosePath: (chosen) => Message.ChosePath({ path: chosen }),
        }),
      );
    }

    const heading = h.h3
      .ref(tabHeading)
      .attr("tabindex", "-1")
      .class("font-semibold focus-visible:outline-none")
      .children("Repositories");

    const empty = (text: string) =>
      h.p
        .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
        .children(text);

    if (links.length === 0) {
      return h.section
        .class("space-y-3")
        .children(
          h.div
            .class("flex min-h-9 items-center")
            .children(
              heading,
              forwardLink(
                h,
                AppRoute.Project.href({ params: { projectId }, search: { tab: "links" } }),
                "Link repositories",
              ),
            ),
          empty(nothingShown.all),
        );
    }

    if (snapshot === null) {
      return waitingForHub(h, hub, "pane");
    }

    const { fleet } = snapshot;
    const chosen = filter ?? "all";
    const { repositories } = projectRepositories(links, fleet);
    const shown = attentionFirst(repositories.filter(isShown(chosen)));

    return h.section.class("@container space-y-3").children(
      h.div.class("flex flex-wrap items-center gap-x-4 gap-y-2").children(
        heading,
        filterChoices(h, {
          filter: chosen,
          labelClass: "@max-[50rem]:sr-only",
          count: (value) => repositories.filter(isShown(value)).length,
          onChoose: (value) => Message.Filtered({ filter: value }),
        }),
        RepositoryBatchActions(h, {
          key: "actions",
          props: {
            fleet,
            live: AsyncResult.isSuccess(hub) && hub.value.status === "Live",
            title: name,
            repositories: shown.flatMap(({ repository }) => repository ?? []),
          },
        }),
      ),
      shown.length === 0
        ? empty(nothingShown[chosen])
        : copiesTable(h, {
            machines: fleet.machines.filter((on) => repositories.some(involves(on, runs))),
            repositories: shown,
            runs,
            href: (key, on) =>
              repositoryHref(projectId, {
                key,
                ...(on && { machine: on.id }),
                ...(filter && { filter }),
              }),
          }),
    );
  },
});
