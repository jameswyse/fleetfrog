import { Effect, Layer, Predicate, Ref, Schema, SubscriptionRef } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Reactivity } from "effect/reactivity";
import { Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlPlay } from "effect/ui/html/testing";
import { TestHost, type Locator } from "effect/ui/testing";

import { AppRoute, routing } from "#/app/routes.ts";

import { testPreferences } from "../fleet/testFleet.ts";
import { OpenProjectList } from "../projects/OpenProjectList.ts";
import { ProjectLibrary } from "../projects/tabs/ProjectLibrary.ts";
import { SessionsPage } from "../sessions/SessionsPage.ts";
import { orchard, workshop } from "../sessions/testSessions.ts";
import { SaveText } from "./editing/SaveText.ts";
import { TaskTicks } from "./editing/TaskTicks.ts";
import { LibraryPage } from "./LibraryPage.ts";
import { OpenLibraryList } from "./OpenLibraryList.ts";
import { testLibraryHub, type savedItem } from "./testLibrary.ts";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";
import type { SavedPage } from "@fleetfrog/protocol/library/savedPage";

const PageRoute = AppRoute.subset([
  "Library",
  "LibraryItem",
  "LibraryVersion",
  "LibraryCompare",
  "Project",
  "Session",
]);
type PageRoute = typeof PageRoute.Type;

const Message = UiSchema.TaggedEnum({ ChangedRoute: { route: PageRoute } });

const Page = Html.component({
  name: "TestLibraryPage",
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
    view: (h, route) => {
      if (route._tag === "Session") {
        return SessionsPage(h, { props: { owner: "tester", route, asked: null } });
      }

      return route._tag === "Project"
        ? ProjectLibrary(h, { props: { owner: "tester", route } })
        : LibraryPage(h, { props: { owner: "tester", route } });
    },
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

export const openPage = Effect.fnUntraced(function* (
  route: PageRoute,
  options: {
    readonly items?: Parameters<typeof testLibraryHub>[0];
    readonly pageSize?: number;
    readonly text?: string | ((address: string) => string | null);
    readonly page?: (preferences: Preferences) => SavedPage;
    readonly held?: string;
    readonly unreadable?: boolean;
    readonly opened?: Preferences["openLibraryProjects"];
    readonly unanswered?: string;
  } = {},
) {
  const history = Router.memoryHistory(AppRoute.print(route));
  const hub = yield* testLibraryHub(options.items, options.pageSize);
  const preferences = yield* testPreferences;

  yield* SubscriptionRef.update(preferences.state, (saved) => ({
    ...saved,
    library: { ...saved.library, layout: "list" as const, compact: false },
    openLibraryProjects: options.opened ?? [orchard, workshop, null],
  }));

  if (options.held !== undefined) {
    yield* hub.hold(options.held);
  }

  const files = HttpClient.make((request, url) => {
    const { page } = options;

    if (page !== undefined && url.searchParams.has("page")) {
      return Effect.map(SubscriptionRef.get(preferences.state), (current) =>
        HttpClientResponse.fromWeb(request, Response.json(page(current))),
      );
    }

    if (options.unanswered !== undefined && url.pathname.includes(options.unanswered)) {
      return Effect.never;
    }

    const saved = hub.texts.get(url.pathname);

    if (saved) {
      return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(saved)));
    }

    const lead = /\/(report\.md|index\.html)$/u.test(url.pathname);
    const written = lead || Predicate.isFunction(options.text) ? options.text : undefined;
    const text = Predicate.isFunction(written) ? written(url.pathname) : written;

    const answer = new Response(text ?? `Saved at ${url.pathname}`, {
      status: options.unreadable || text === null ? 404 : 200,
    });

    return Effect.succeed(HttpClientResponse.fromWeb(request, answer));
  }).pipe(HttpClient.mapRequest(HttpClientRequest.prependUrl("https://dashboard.example.test")));

  const context = yield* Layer.build(
    TaskTicks.layer.pipe(
      Layer.provideMerge(SaveText.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          hub.layer,
          hub.uploads,
          preferences.layer,
          Layer.succeed(HttpClient.HttpClient, files),
          Router.memory({ ...routing, history }),
        ),
      ),
    ),
  );

  const play = yield* HtmlPlay.make(Page, { route }).pipe(Effect.provide(context));
  const router = yield* Router.Router.pipe(Effect.provide(context));
  const visit = (href: string) => router.navigate(href).pipe(Effect.andThen(TestHost.settle));
  const back = router.back.pipe(Effect.andThen(TestHost.settle));

  const follow = (locator: Locator.Locator) => visit(String(play.root.get(locator).attrs?.href));

  yield* TestHost.settle;

  const change = Effect.fnUntraced(function* (items: ReadonlyArray<ReturnType<typeof savedItem>>) {
    yield* Ref.set(hub.items, items);
    yield* Reactivity.invalidate(["saves"]).pipe(Effect.provide(context));
    yield* TestHost.settle;
  });

  return {
    play,
    hub,
    preferences,
    follow,
    visit,
    back,
    change,
    address: () => history.entries().at(-1),
  };
});
