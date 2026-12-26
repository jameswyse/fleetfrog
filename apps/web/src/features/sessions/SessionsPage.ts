import { Equal, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";

import { OpenLibraryList } from "../library/OpenLibraryList.ts";
import { LoadFailed } from "../overview/LoadFailed.ts";
import {
  listedIn,
  OpenProjectList,
  projectLibrary,
  projectSessions,
} from "../projects/OpenProjectList.ts";
import { LiveProjects, reopenRefused } from "../projects/projectCommands.ts";
import { AskedSearch } from "./askedSearch.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { SessionsPatch } from "./sessionFilters.ts";
import { noText } from "./sessionList.ts";
import { isSearchable, Purges, refreshSessions, SearchText } from "./sessionQueries.ts";
import { SessionReader } from "./SessionReader.ts";
import { HeldRows } from "./sessionRows.ts";
import { SessionsOverview, SessionsRoute } from "./SessionsOverview.ts";

export const SessionsPageRoute = AppRoute.subset(["Sessions", "Session"]);
type SessionsPageRoute = typeof SessionsPageRoute.Type;

const Model = Schema.Struct({
  overview: SessionsRoute,
  text: SearchText,
  held: Schema.NullOr(HeldRows),
});

const Message = UiSchema.TaggedEnum({
  LeftOverview: { overview: SessionsRoute },
  OpenedOverview: { overview: SessionsRoute },
  Searched: { text: SearchText },
  Narrowed: { search: SessionsPatch },
  Held: { held: Schema.NullOr(HeldRows) },
  Retried: {},
});

function overviewRoute({ overview }: { overview: SessionsRoute }, route: SessionsPageRoute) {
  return route._tag === "Sessions" ? route : overview;
}

function asksForOthers({ search }: SessionsRoute, { search: left }: SessionsRoute) {
  return (
    (search.edited !== undefined || search.folder !== undefined) && !Equal.equals(search, left)
  );
}

export const SessionsPage = Html.component({
  name: "SessionsPage",
  props: Schema.Struct({
    route: SessionsPageRoute,
    owner: Schema.String,
    asked: Schema.NullOr(AskedSearch),
  }),
  model: Model,
  message: Message,
  reads: { open: OpenProjectList, openLibrary: OpenLibraryList },
  queries: {
    purges: { query: Purges, args: ({ props: { owner } }) => ({ owner }) },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
  },
  children: ({ model, props: { route, owner }, queries }) => ({
    overview: Component.child(SessionsOverview, {
      props: {
        owner,
        route: overviewRoute(model, route),
        shown: route._tag === "Sessions",
        text: model.text,
        purges: loadedValue(queries.purges),
        project: null,
      },
      onEmit: (event) => event,
    }),
  }),
})
  .make({
    init: ({ props }) => ({
      overview: overviewRoute({ overview: AppRoute.Sessions() }, props.route),
      text: props.asked?.text ?? noText,
      held: null,
    }),
    onPropsChange: ({ route, asked }, previous) => {
      if (asked !== null && asked.times !== previous.asked?.times) {
        return Message.Searched({ text: asked.text });
      }

      if (route._tag !== "Sessions" && previous.route._tag === "Sessions") {
        return Message.LeftOverview({ overview: previous.route });
      }

      return route._tag === "Sessions" && previous.route._tag !== "Sessions"
        ? Message.OpenedOverview({ overview: route })
        : undefined;
    },
    update: {
      LeftOverview: ($, { overview }) => $.evolve({ overview }),
      OpenedOverview: ($, { overview }) =>
        asksForOthers(overview, $.model.overview) ? $.evolve({ text: noText }) : $.model,
      Searched: ($, { text }) => $.evolve({ text }),
      Narrowed: ($, { search }) =>
        $.props.route._tag === "Sessions"
          ? $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop))
          : $.model,
      Held: ($, { held }) => $.evolve({ held }),
      Retried: ($) => $.run(refreshSessions.make({}), ...reopenRefused($.queries.projects)),
    },
    view: (h, { overview, text, held }) => {
      const { route, owner } = h.props;
      const { purges } = h.queries;
      const count = loadedValue(purges);

      const failure = count === null ? failureOf(purges) : undefined;

      const page = h.div.class("flex flex-1 flex-col");

      const heading = h.h1
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("sr-only")
        .children("Sessions");

      if (failure !== undefined) {
        return page.children(
          heading,
          h.div.class("mx-auto w-full max-w-repositories px-4 pt-4 sm:px-8").children(
            LoadFailed(h, {
              key: "failure",
              props: {
                message: describeFailure(failure, "load sessions"),
                waiting: purges.waiting,
              },
              onEmit: () => Message.Retried(),
            }),
          ),
        );
      }

      if (route._tag === "Sessions") {
        return page.children(heading, h.children.overview());
      }

      const { project } = route.search;
      const opened = project === undefined ? null : listedIn(project, "sessions", h.reads.open);

      const listed =
        opened === null
          ? { overview, text, held }
          : { overview: projectSessions(opened.route), text: opened.text, held: null };

      const library =
        project === undefined
          ? h.reads.openLibrary.overview
          : projectLibrary(listedIn(project, "library", h.reads.open).route);

      return page.children(
        SessionReader(h, {
          key: route.params.session,
          props: {
            owner,
            purges: count,
            route,
            ...listed,
            library,
            text: isSearchable(listed.text) ? listed.text : noText,
          },
        }),
      );
    },
  })
  .pipe(Component.provide([Purges.layer, LiveProjects.layer]));
