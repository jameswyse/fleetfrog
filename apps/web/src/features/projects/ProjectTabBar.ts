import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { PageTabs } from "#/ui/PageTabs.ts";

import { CountItems } from "../library/libraryQueries.ts";
import { noText } from "../sessions/sessionList.ts";
import { projectTabNames, ProjectTab } from "./projectTabs.ts";
import { ReadProblems, recordsOf } from "./recordQueries.ts";

const Events = UiSchema.TaggedEnum({ LeftEditor: {} });

export const ProjectTabBar = Html.component({
  name: "ProjectTabBar",
  props: Schema.Struct({
    ...recordsOf,
    current: Schema.NullOr(ProjectTab),
    repositories: Schema.Int,
    inEditor: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Events,
  events: Events,
  queries: {
    problems: {
      query: ReadProblems,
      args: ({ props: { owner, projectId } }) => ({ owner, projectId }),
    },
    library: {
      query: CountItems,
      args: ({ props: { owner } }) => ({ owner, text: noText }),
    },
  },
})
  .make({
    init: () => null,
    update: ($, event) => $.emit(event),
    view: (h) => {
      const { projectId, current, repositories, inEditor } = h.props;
      const problems = loadedValue(h.queries.problems);
      const library = loadedValue(h.queries.library);

      const totals: Partial<Record<ProjectTab, number | null>> = {
        problems: problems?.filter(({ status }) => status === "open").length ?? null,
        repositories,
        library:
          library &&
          library
            .filter(({ project }) => project === projectId)
            .reduce((sum, { items }) => sum + items, 0),
      };

      return PageTabs(h, {
        label: "Project",
        ...(inEditor && { onChooseCurrent: Events.LeftEditor() }),
        tabs: [
          {
            label: "Overview",
            href: AppRoute.Project.href({ params: { projectId } }),
            current: current === null,
          },
          ...ProjectTab.literals.map((tab) => ({
            label: projectTabNames[tab],
            href: AppRoute.Project.href({ params: { projectId }, search: { tab } }),
            current: current === tab,
            ...(tab in totals && { total: totals[tab] }),
          })),
        ],
      });
    },
  })
  .pipe(Component.provide([ReadProblems.layer, CountItems.layer]));
