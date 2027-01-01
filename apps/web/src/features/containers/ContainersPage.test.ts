import { DateTime, Effect, Exit, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live, machine, offline, takeRequest } from "../fleet/testFleet.ts";
import { ContainersPage } from "./ContainersPage.ts";

test(
  "a partial stop remains visible when the last unhealthy container leaves Problems only",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const now = yield* DateTime.now;
        yield* SubscriptionRef.set(
          state,
          live({
            ...fleet,
            machines: [
              {
                ...machine,
                connection: {
                  _tag: "Online",
                  since: now,
                  capabilities: {
                    allowedTiers: ["containers", "container-control"],
                    controlsContainers: true,
                    reportsContainers: true,
                    updatesItself: true,
                    policyReadable: true,
                  },
                },
              },
            ],
          }),
        );

        const play = yield* HtmlPlay.make(ContainersPage, {
          route: AppRoute.Containers({ search: {} }),
          admin: true,
        });

        const watch = yield* takeRequest(sent, "WatchContainers");

        const report = (stopped: boolean) =>
          write({
            _tag: "Chunk",
            clientId: 0,
            requestId: watch.id,
            values: [
              [
                {
                  machineId: machine.id,
                  status: "Ready",
                  sampledAt: now,
                  inventory: {
                    images: [],
                    networks: [],
                    volumes: [],
                    containers: ["web", "db"].map((name) => ({
                      id: name,
                      name,
                      image: name,
                      imageId: name,
                      created: 1,
                      state: name === "web" && stopped ? "exited" : "running",
                      health: name === "web" && !stopped ? "unhealthy" : null,
                      project: "photos",
                      service: name,
                      ports: [],
                      networks: [],
                      volumes: [],
                    })),
                  },
                },
              ],
            ],
          });

        const button = (name: string) => HtmlLocator.role("button", { name });
        yield* report(false);
        yield* TestHost.settle;
        yield* play.click(button("Filters"));
        yield* play.click(button("Problems only"));
        const menu = button("Actions for photos on studio");
        yield* play.click(menu);
        yield* play.click(button("Stop 2 containers"));
        yield* play.click(button("Stop 2 containers"));
        const stop = yield* takeRequest(sent, "ControlContainers");
        assert.match(stop.payload, { action: "stop", composeProject: "photos" });
        yield* report(true);
        yield* TestHost.settle;
        yield* play.expect(menu).toBeAbsent();
        const problem = "Docker couldn't stop db.";
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: stop.id,
          exit: Exit.succeed({ changed: ["web"], problem }),
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text(problem)).toExist();
        yield* play.expect(Locator.text("Stopped web.")).toExist();
        yield* play.click(button("Problems only"));
        yield* play.expect(Locator.text(problem)).toExist();
        yield* play.click(menu);
        yield* play.click(button("Restart 1 container"));
        yield* play.click(button("Restart 1 container"));
        const restart = yield* takeRequest(sent, "ControlContainers");
        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [offline] }));
        yield* TestHost.settle;
        yield* play.expect(menu).toBeAbsent();

        const unknown =
          "FleetFrog couldn't confirm what changed. Check the containers before trying again.";

        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: restart.id,
          exit: Exit.succeed({ changed: [], problem: unknown }),
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text(problem)).toBeAbsent();
        yield* play.expect(Locator.text(unknown)).toExist();
        yield* play.click(button("Dismiss result"));
        yield* play.expect(Locator.text(unknown)).toBeAbsent();
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
