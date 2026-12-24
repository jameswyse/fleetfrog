import { Effect, Layer, Schema } from "effect";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";

import { AppRoute, routing } from "#/app/routes.ts";

import { OpenProjectLibrary } from "../library/OpenProjectLibrary.ts";
import { orchard } from "../sessions/testSessions.ts";

import type { View } from "effect/ui";

import type { ProjectRoute } from "./projectSelection.ts";

const OpenRoute = AppRoute.subset(["Project"]);
const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: OpenRoute } });

type Message = typeof Message.Type;

export const openProjectTab = Effect.fnUntraced(function* <Services>(
  services: Layer.Layer<Services>,
  search: ProjectRoute["search"],
  tab: (
    h: Html.H<Message>,
    route: ProjectRoute,
  ) => View.Content<
    Message,
    Services | Router.PatchSearch | Router.Push | Component.Shared<"OpenProjectLibrary">
  >,
) {
  const route = AppRoute.Project({ params: { projectId: orchard }, search });
  const history = Router.memoryHistory(AppRoute.print(route));

  const RoutedTab = Html.component({
    name: "RoutedTab",
    props: Schema.Struct({ route: OpenRoute }),
    model: OpenRoute,
    message: Message,
  })
    .make({
      init: ($) => $.props.route,
      update: { ChangedRoute: ($, { route: next }) => $.set(next) },
      subscriptions: ({ model }) => [
        Router.subscription(OpenRoute, model, (next) => Message.ChangedRoute({ route: next })),
      ],
      view: (h, current) => h.main.children(tab(h, current)),
    })
    .pipe(
      Component.provide([
        {
          provider: OpenProjectLibrary,
          props: (_: { readonly route: ProjectRoute }, current: ProjectRoute) => ({
            owner: "tester",
            route: current,
          }),
        },
      ]),
    );

  const play = yield* HtmlPlay.make(RoutedTab, { route }).pipe(
    Effect.provide(
      yield* Layer.build(Layer.merge(services, Router.memory({ ...routing, history }))),
    ),
  );

  yield* TestHost.settle;

  return { play, history };
});
