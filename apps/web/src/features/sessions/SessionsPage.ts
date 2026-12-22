import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";

import { describeFailure, failureOf } from "./sessionFailure.ts";
import { noText } from "./sessionList.ts";
import { isSearchable, Purges, SearchText } from "./sessionQueries.ts";
import { SessionReader } from "./SessionReader.ts";
import { SessionsOverview, SessionsRoute } from "./SessionsOverview.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export const SessionsPageRoute = AppRoute.subset(["Sessions", "Session"]);
type SessionsPageRoute = typeof SessionsPageRoute.Type;

const Model = Schema.Struct({ overview: SessionsRoute, text: SearchText });

const Message = UiSchema.TaggedEnum({
  LeftOverview: { overview: SessionsRoute },
  Searched: { text: SearchText },
});

function overviewRoute({ overview }: { overview: SessionsRoute }, route: SessionsPageRoute) {
  return route._tag === "Sessions" ? route : overview;
}

function purgeCount(result: AsyncResult.AsyncResult<number, ClientError>) {
  return failureOf(result)?._tag === "Denied" ? null : Option.getOrNull(AsyncResult.value(result));
}

export const SessionsPage = Html.component({
  name: "SessionsPage",
  props: Schema.Struct({ route: SessionsPageRoute, owner: Schema.String }),
  model: Model,
  message: Message,
  restore: false,
  queries: { purges: { query: Purges, args: ({ props: { owner } }) => ({ owner }) } },
  children: ({ model, props: { route, owner }, queries }) => ({
    overview: Component.child(SessionsOverview, {
      props: {
        owner,
        route: overviewRoute(model, route),
        shown: route._tag === "Sessions",
        text: model.text,
        purges: purgeCount(queries.purges),
      },
      onEmit: { Searched: ({ text }) => Message.Searched({ text }) },
    }),
  }),
})
  .make({
    init: ({ props }) => ({
      overview: overviewRoute({ overview: AppRoute.Sessions() }, props.route),
      text: noText,
    }),
    onPropsChange: ({ route }, previous) =>
      route._tag !== "Sessions" && previous.route._tag === "Sessions"
        ? Message.LeftOverview({ overview: previous.route })
        : undefined,
    update: {
      LeftOverview: ($, { overview }) => $.evolve({ overview }),
      Searched: ($, { text }) => $.evolve({ text }),
    },
    view: (h, { overview, text }) => {
      const { route, owner } = h.props;
      const { purges } = h.queries;
      const count = purgeCount(purges);

      const failure = count === null ? failureOf(purges) : undefined;

      const alert =
        failure !== undefined &&
        h.p
          .key("failure")
          .attr("role", "alert")
          .class("px-4 pt-4 text-sm text-danger sm:px-8")
          .children(describeFailure(failure, "load sessions"));

      const page = h.div.class("flex flex-1 flex-col");

      const heading = h.h1
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("sr-only")
        .children("Sessions");

      if (failure?._tag === "Denied") {
        return page.children(alert, heading);
      }

      return route._tag === "Session"
        ? page.children(
            alert,
            SessionReader(h, {
              key: route.params.session,
              props: {
                owner,
                purges: count,
                route,
                overview,
                text: isSearchable(text) ? text : noText,
              },
            }),
          )
        : page.children(alert, heading, h.children.overview());
    },
  })
  .pipe(Component.provide(Purges.layer));
