import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Reactivity } from "effect/reactivity";
import { Component, Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";

import { OwnerClient } from "#/rpc/OwnerClient.ts";

import { App } from "./app/App.ts";
import { registerServiceWorker } from "./app/registerServiceWorker.ts";
import { AppRoute, routing } from "./app/routes.ts";
import { restorePlace } from "./app/scrollPlace.ts";
import { LiveAlerts } from "./features/alerts/liveAlerts.ts";
import { FileUpload } from "./features/library/adding/FileUpload.ts";
import { SaveText } from "./features/library/editing/SaveText.ts";
import { TaskTicks } from "./features/library/editing/TaskTicks.ts";
import { warnUnsavedTicks } from "./features/library/editing/warnUnsavedTicks.ts";
import { refreshPageScripts } from "./features/library/preview/page/refreshPageScripts.ts";
import {
  CurrentPreferences,
  LoadedPreferences,
  PreferencesService,
} from "./features/preferences/PreferencesService.ts";
import {
  CurrentLayout,
  RepositoryLayoutService,
} from "./features/repositories/RepositoryLayoutService.ts";
import { DashboardVersion } from "./rpc/DashboardVersion.ts";
import { Hub, LiveFleet, LiveRuns, MachineIcons } from "./rpc/Hub.ts";
import { hubQueryCache } from "./rpc/hubQueryCache.ts";
import { refreshOnChange } from "./rpc/refreshOnChange.ts";
import { reportPresence } from "./rpc/reportPresence.ts";
import { ServedDashboard } from "./rpc/ServedDashboard.ts";
import { CurrentSession, SessionService } from "./rpc/SessionService.ts";

import "./styles.css";

const session = SessionService.layer.pipe(Layer.provide(FetchHttpClient.layer));
const hub = Hub.layer.pipe(Layer.provideMerge(session));

const services = Layer.merge(PreferencesService.layer, RepositoryLayoutService.layer).pipe(
  Layer.provideMerge(hub),
);

const dashboard = Layer.mergeAll(
  FetchHttpClient.layer,
  FileUpload.layer,
  OwnerClient.layer,
  CurrentSession.layer,
  DashboardVersion.layer.pipe(Layer.provideMerge(ServedDashboard.layer)),
  LiveFleet.layer,
  LiveAlerts.layer,
  MachineIcons.layer,
  LiveRuns.layer,
  CurrentPreferences.layer,
  LoadedPreferences.layer,
  CurrentLayout.layer,
  warnUnsavedTicks.pipe(
    Layer.provideMerge(TaskTicks.layer),
    Layer.provideMerge(SaveText.layer),
    Layer.provide([FetchHttpClient.layer, FileUpload.layer, OwnerClient.layer]),
  ),
).pipe(Layer.provideMerge(services));

const root = document.getElementById("root");

if (root === null) {
  throw new Error("The page is missing its #root element.");
}

const initialLocation = Effect.gen(function* () {
  const router = yield* Router.Router;
  const route = yield* Router.currentRoute(AppRoute);

  return { route, hash: router.location().hash };
});

BrowserHost.mount(
  App.pipe(
    Component.provide(
      Layer.mergeAll(refreshPageScripts, reportPresence, refreshOnChange).pipe(
        Layer.provideMerge(hubQueryCache),
        Layer.provide(Reactivity.layer),
      ),
    ),
  ),
  initialLocation,
  root,
).pipe(
  Layer.provide([BrowserRouter.layer({ ...routing, warnOnUnload: false }), dashboard]),
  Layer.merge(Layer.merge(registerServiceWorker, restorePlace)),
  Layer.launch,
  Effect.withTracerEnabled(false),
  Effect.runFork,
);
