import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSessionHub } from "../../sessions/testSessions.ts";
import { ClientSettings } from "./ClientSettings.ts";

const browserPage = Effect.acquireRelease(
  Effect.sync(() =>
    Object.assign(globalThis, { window: { location: { origin: "https://hub.example.test" } } }),
  ),
  () => Effect.sync(() => Reflect.deleteProperty(globalThis, "window")),
);

const grant = (id: string, label: string) => ({
  id,
  label,
  revision: 1,
  access: "read" as const,
  projects: "all" as const,
  historyRead: false,
  signedIn: { through: "client.example.test", at: "2026-12-01T00:00:00.000Z" },
});

test(
  "returning to an open Clients page shows a client allowed in another tab, and keeps the list meanwhile",
  testEffect(() =>
    Effect.gen(function* () {
      yield* browserPage;
      const { grants, hold, layer } = yield* testSessionHub;
      grants.push(grant("ea5b7090-7f33-4a09-973b-efd68f855c82", "Workshop"));

      const play = yield* HtmlPlay.make(ClientSettings, { owner: "tester" }).pipe(
        Effect.provide(yield* Layer.build(layer)),
      );

      const listed = () =>
        play.root.all(HtmlLocator.role("heading", { level: 3 })).map(Locator.textOf);

      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop"]);

      yield* TestHost.setVisible(false);
      grants.push(grant("fd30f838-f7af-4a57-a558-d567d9bd73bc", "Orchard notebook"));
      const { release } = yield* hold("ListGrants");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop"]);
      assert.equal(play.root.query(Locator.text("Loading clients…")), undefined);

      yield* release;
      yield* TestHost.settle;
      assert.deepEqual(listed(), ["Workshop", "Orchard notebook"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
