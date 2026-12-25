import { Effect, Layer, Schema } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { AppRoute, routing } from "#/app/routes.ts";

import { testPreferences } from "../fleet/testFleet.ts";
import { OpenLibraryList } from "../library/OpenLibraryList.ts";
import { OpenProjectList } from "../projects/OpenProjectList.ts";
import { ProjectSessions } from "../projects/tabs/ProjectSessions.ts";
import { SessionsPage } from "./SessionsPage.ts";
import { testSessionHub } from "./testSessions.ts";

import type { Locator } from "effect/ui/testing";

import type { ChangeTopic } from "@fleetfrog/protocol/dashboard/changeTopic";

const PageRoute = AppRoute.subset(["Sessions", "Session", "Project"]);
type PageRoute = typeof PageRoute.Type;

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: PageRoute } });

const Page = Html.component({
  name: "TestSessionsPage",
  props: Schema.Struct({ route: PageRoute }),
  model: PageRoute,
  message: Message,
})
  .make({
    init: ($) => $.set($.props.route),
    update: { ChangedRoute: ($, { route }) => $.set(route) },
    subscriptions: ({ model }) => [
      Router.subscription(PageRoute, model, (route) => Message.ChangedRoute({ route })),
    ],
    view: (h, route) =>
      route._tag === "Project"
        ? ProjectSessions(h, { props: { owner: "tester", route } })
        : SessionsPage(h, { props: { owner: "tester", route, asked: null } }),
  })
  .pipe(
    Component.provide([
      {
        provider: OpenProjectList,
        props: (_: { readonly route: PageRoute }, route: PageRoute) => ({ owner: "tester", route }),
      },
      {
        provider: OpenLibraryList,
        props: (_: { readonly route: PageRoute }, route: PageRoute) => ({ route }),
      },
    ]),
  );

type SessionHub = Effect.Success<typeof testSessionHub>;

export const openPage = Effect.fnUntraced(function* (
  route: PageRoute,
  prepare: (hub: SessionHub) => Effect.Effect<unknown> = () => Effect.void,
) {
  const history = Router.memoryHistory(AppRoute.print(route));
  const hub = yield* testSessionHub;
  yield* prepare(hub);
  const preferences = yield* testPreferences;

  const context = yield* Layer.build(
    Layer.mergeAll(hub.layer, preferences.layer, Router.memory({ ...routing, history })),
  );

  const play = yield* HtmlPlay.make(Page, { route }).pipe(Effect.provide(context));
  const { navigate, back } = yield* Router.Router.pipe(Effect.provide(context));

  const go = (href: string) => navigate(href).pipe(Effect.andThen(TestHost.settle));

  const follow = (locator: Locator.Locator) => go(String(play.root.get(locator).attrs?.href));

  const pass = (time: "300 millis" | "5 seconds" | "30 seconds" | "20 minutes") =>
    TestClock.adjust(time).pipe(Effect.andThen(TestHost.settle));

  const told = (topic: ChangeTopic) =>
    Reactivity.invalidate([topic]).pipe(Effect.provide(context), Effect.andThen(TestHost.settle));

  const address = () => history.entries().at(-1);

  yield* TestHost.settle;

  return {
    play,
    hub,
    go,
    follow,
    pass,
    told,
    address,
    back: Effect.andThen(back, TestHost.settle),
  };
});
