import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { settingsLoadingMark } from "./Loading.ts";
import { playWithToasts } from "./testToasts.ts";

test(
  "settings explain a slow hub after ten seconds",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* playWithToasts((h) => settingsLoadingMark(h, "Hub"));
      const message = Locator.text("Still waiting for the hub.");
      const reload = HtmlLocator.role("button", { name: "Reload" });

      yield* TestClock.adjust(9_999);
      yield* TestHost.settle;
      assert.equal(play.root.query(message), undefined);
      assert.equal(play.root.query(reload), undefined);
      yield* TestClock.adjust(1);
      yield* TestHost.settle;
      assert(play.root.query(message));
      assert(play.root.query(reload));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
