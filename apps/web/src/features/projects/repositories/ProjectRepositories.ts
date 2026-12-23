import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery, currentSnapshot } from "#/rpc/fleetQuery.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { Project } from "@fleetfrog/protocol/projects";

import { repositoryMatches } from "../../repositories/checkoutSummary.ts";
import { filterChoices } from "../../repositories/filterChoices.ts";
import { Filter } from "../../repositories/gridLayout.ts";
import { missingRepository } from "../../repositories/panel/missingRepository.ts";
import { isAdmin, panelQueries, runsOf } from "../../repositories/panel/panelQueries.ts";
import { attentionFirst, projectRepositories } from "../projectRepositories.ts";
import { copiesTable, repositoryLink } from "./copiesTable.ts";
import { RepositoryBatchActions } from "./RepositoryBatchActions.ts";
import { repositoryHref } from "./repositoryHref.ts";
import {
  backToRepositories,
  copyRegion,
  repositoryHeading,
  repositoryPage,
} from "./repositoryPage.ts";

import type { RepositoryFilter } from "../../repositories/checkoutSummary.ts";
import type { RepositoryCopies } from "../projectRepositories.ts";

const Message = UiSchema.TaggedEnum({
  Filtered: { filter: Filter },
  ChosePath: { path: Schema.String },
  OpenedRepository: {},
  ChoseMachine: {},
  LeftRepository: { key: Schema.String },
});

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
    const { repo, machine } = route.search;
    const { repo: left, machine: before } = previous.route.search;

    if (repo === undefined) {
      return left && Message.LeftRepository({ key: left });
    }

    if (repo !== left) {
      return Message.OpenedRepository();
    }

    return machine === before ? undefined : Message.ChoseMachine();
  },
  update: {
    Filtered: ($, { filter }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          filter: filter === "all" ? undefined : filter,
        }).pipe(Command.asNoop),
      ),
    ChosePath: ($, { path }) =>
      $.run(Router.patchSearch(AppRoute, $.props.route, { path }).pipe(Command.asNoop)),
    OpenedRepository: ($) => $.run(HtmlCommand.focus(repositoryHeading, () => Component.noop)),
    ChoseMachine: ($) =>
      $.run(HtmlCommand.focus(copyRegion, () => Component.noop, { preventScroll: true })),
    LeftRepository: ($, { key }) =>
      $.run(HtmlCommand.focus(repositoryLink.at(key), () => Component.noop)),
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
      const copies = projectRepositories(links, fleet).repositories.find(({ key }) => key === repo);

      const repository =
        copies?.repository ?? fleet.repositories.find(({ key }) => key === repo) ?? null;

      const page = h.section
        .key(repo)
        .class("@container space-y-3")
        .children(
          backToRepositories(
            h,
            AppRoute.Project.href({
              params: { projectId },
              search: { tab: "repositories", ...(filter && { filter }) },
            }),
          ),
        );

      if (repository === null) {
        const { title, reason } = missingRepository(h, {
          fleet,
          repository: repo,
          admin: isAdmin(h.queries.session),
        });

        return page.children(
          h.h3
            .ref(repositoryHeading)
            .attr("tabindex", "-1")
            .class("text-lg font-semibold focus-visible:outline-none")
            .children(title),
          reason,
        );
      }

      return page.children(
        repositoryPage(h, {
          fleet,
          receivedAt,
          runs,
          repository,
          title: copies?.title ?? repository.label,
          purpose: copies?.link.purpose ?? "",
          machine: machine ?? null,
          path: path ?? null,
          href: ({ id }) =>
            repositoryHref(projectId, {
              key: repo,
              machine: id,
              ...(filter && { filter }),
            }),
          onChoosePath: (chosen) => Message.ChosePath({ path: chosen }),
        }),
      );
    }

    const heading = h.h3.class("font-semibold").children("Repositories");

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
    const { machines, repositories } = projectRepositories(links, fleet);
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
            filtered: chosen !== "all",
          },
        }),
      ),
      shown.length === 0
        ? empty(nothingShown[chosen])
        : copiesTable(h, {
            machines,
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
