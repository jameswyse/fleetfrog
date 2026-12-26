import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";

import { LoadFailed } from "../../overview/LoadFailed.ts";
import { describeFailure, failureOf } from "../../sessions/sessionFailure.ts";
import { SessionsPatch } from "../../sessions/sessionFilters.ts";
import { Purges, refreshSessions, SearchText } from "../../sessions/sessionQueries.ts";
import { SessionsOverview } from "../../sessions/SessionsOverview.ts";
import { listedIn, OpenProjectList, projectSessions, Searched } from "../OpenProjectList.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: SessionsPatch },
  Retried: {},
});

export const ProjectSessions = Html.component({
  name: "ProjectSessions",
  props: Schema.Struct({ owner: Schema.String, route: AppRoute.subset(["Project"]) }),
  model: Schema.Null,
  message: Message,
  reads: { open: OpenProjectList },
  queries: { purges: { query: Purges, args: ({ props: { owner } }) => ({ owner }) } },
})
  .make({
    init: () => null,
    update: {
      Searched: ($, { text }) => $.send(OpenProjectList, Searched({ text })),
      Narrowed: ($, { search: { projects: _projects, group: _group, ...search } }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop)),
      Retried: ($) => $.run(refreshSessions.make({})),
    },
    view: (h) => {
      const { owner, route } = h.props;
      const project = route.params.projectId;
      const purges = loadedValue(h.queries.purges);
      const failure = purges === null ? failureOf(h.queries.purges) : undefined;

      if (failure !== undefined) {
        return LoadFailed(h, {
          key: "failure",
          props: {
            message: describeFailure(failure, "load sessions"),
            waiting: h.queries.purges.waiting,
          },
          onEmit: () => Message.Retried(),
        });
      }

      return SessionsOverview(h, {
        key: "sessions",
        props: {
          owner,
          route: projectSessions(route),
          shown: true,
          text: listedIn(project, "sessions", h.reads.open).text,
          purges,
          project,
        },
        onEmit: (event) => (event._tag === "Held" ? undefined : event),
      });
    },
  })
  .pipe(Component.provide(Purges.layer));
