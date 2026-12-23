import { Effect, Layer, Option } from "effect";
import { Headers } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { DemoVisitor, VisitorSignedIn } from "./demoVisitor.ts";

const services = VisitorSignedIn.pipe(
  Layer.provide(DashboardSessions.layer),
  Layer.provide(DemoVisitor.layer),
  Layer.provide(UserStore.layer),
  Layer.provide(AuthSettingsStore.layer),
  Layer.provide(configuredStore),
  Layer.provide(Layer.merge(TestDatabase, testHubConfig())),
);

test(
  "a demo visitor stays connected without a stored session",
  liveEffect(() =>
    Effect.gen(function* () {
      const sessions = yield* DashboardSessions;
      const viewer = yield* sessions.viewer(Headers.empty);

      const closed = yield* sessions
        .connect(viewer, Effect.never)
        .pipe(Effect.timeoutOption("300 millis"));

      assert(Option.isNone(closed));
    }).pipe(Effect.provide(services)),
  ),
);
