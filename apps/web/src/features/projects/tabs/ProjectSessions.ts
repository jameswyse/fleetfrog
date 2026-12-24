import { Predicate, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";

import { describeFailure, failureOf } from "../../sessions/sessionFailure.ts";
import { SessionsPatch } from "../../sessions/sessionFilterMenu.ts";
import { noText } from "../../sessions/sessionList.ts";
import { Purges, SearchText } from "../../sessions/sessionQueries.ts";
import { SessionsOverview } from "../../sessions/SessionsOverview.ts";

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: SessionsPatch },
});

export const ProjectSessions = Html.component({
  name: "ProjectSessions",
  props: Schema.Struct({ owner: Schema.String, route: AppRoute.subset(["Project"]) }),
  model: Schema.Struct({ text: SearchText }),
  message: Message,
  queries: { purges: { query: Purges, args: ({ props: { owner } }) => ({ owner }) } },
})
  .make({
    init: () => ({ text: noText }),
    update: {
      Searched: ($, { text }) => $.evolve({ text }),
      Narrowed: ($, { search: { projects: _projects, group: _group, ...search } }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop)),
    },
    view: (h, { text }) => {
      const { owner, route } = h.props;
      const { machines, agents, period, from, to } = route.search;
      const purges = loadedValue(h.queries.purges);
      const failure = purges === null ? failureOf(h.queries.purges) : undefined;

      if (failure !== undefined) {
        return h.p
          .key("failure")
          .attr("role", "alert")
          .class("text-danger")
          .children(describeFailure(failure, "load sessions"));
      }

      return SessionsOverview(h, {
        key: "sessions",
        props: {
          owner,
          route: AppRoute.Sessions({
            search: {
              ...(machines && { machines: machines.filter(Predicate.isNotNull) }),
              ...(agents && { agents }),
              ...(period && { period }),
              ...(from && { from }),
              ...(to && { to }),
            },
          }),
          shown: true,
          text,
          purges,
          project: route.params.projectId,
        },
        onEmit: (event) => (event._tag === "Held" ? undefined : event),
      });
    },
  })
  .pipe(Component.provide(Purges.layer));
