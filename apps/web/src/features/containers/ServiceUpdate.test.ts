import { Effect, Exit, Queue } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, machine, takeRequest } from "../fleet/testFleet.ts";
import { ChangeService, ReviewService } from "./ServiceUpdate.ts";

test(
  "opening a service checks eligibility without pulling and cancelling leaves it running",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(
          ReviewService.pipe(Component.provide([ChangeService.layer])),
          { machine: machine.id, id: "web", restore: false, pending: false },
        );

        const button = (name: string) => HtmlLocator.role("button", { name });
        const inspect = yield* takeRequest(sent, "UpdateService");
        assert.deepEqual(inspect.payload, {
          machine: machine.id,
          request: { action: "inspect", id: "web" },
        });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: inspect.id,
          exit: Exit.succeed({ changed: [], problem: null }),
        });
        yield* TestHost.settle;
        yield* play.click(button("Pull image and review"));
        const pull = yield* takeRequest(sent, "UpdateService");
        assert.deepEqual(pull.payload, {
          machine: machine.id,
          request: { action: "review", id: "web" },
        });

        const review = {
          name: "site",
          id: "web",
          previous: "old",
          target: "next",
          tag: "app:latest",
          digest: "digest",
          settings: "settings",
          volumes: ["records"],
          files: {
            count: 11,
            paths: ["/custom/config"],
            fingerprint: "a",
            runtime: { count: 2, paths: ["/photo.jpg"] },
          },
          changes: ["Cmd"],
          shared: ["worker"],
        };

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: pull.id,
          exit: Exit.succeed({ changed: [], problem: null, review }),
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text("records")).toExist();
        yield* play.expect(button("Update service")).toExist();
        yield* play.expect(Locator.text("Also deleted")).toExist();
        yield* play.expect(Locator.text("/photo.jpg and 1 more")).toExist();
        yield* play.expect(Locator.text("/custom/config")).toExist();
        yield* play.expect(button("Update service")).toBeDisabled();
        yield* play.click(HtmlLocator.role("checkbox"));
        yield* play.expect(button("Update service")).toBeDisabled(false);
        yield* play.click(button("Cancel"));
        yield* play.expect(button("Pull image and review")).toExist();
        assert.deepEqual(yield* Queue.clear(sent), []);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
