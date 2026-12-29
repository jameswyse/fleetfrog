import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost, Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { machine } from "../fleet/testFleet.ts";
import { ContainerControls } from "./ContainerControls.ts";

test(
  "a project restart lists the running containers before it sends a command",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ContainerControls, {
        machine: machine.id,
        machineName: "Studio",
        project: "photos",
        pending: false,
        members: [
          { id: "a", name: "web", state: "running" },
          { id: "b", name: "db", state: "running" },
          { id: "c", name: "mail", state: "exited" },
        ],
      });

      const button = (name: string) => HtmlLocator.role("button", { name });
      yield* play.click(button("Actions for photos on Studio"));
      yield* play.expect(button("Start 1 container")).toExist();
      yield* play.click(button("Restart 2 containers"));
      yield* play.expect(HtmlLocator.role("dialog")).toExist();
      assert(play.root.query(Locator.text("web", { exact: true })));
      assert.equal(play.root.query(Locator.text("mail", { exact: true })), undefined);
      yield* play.click(button("Cancel"));
      yield* play.expect(button("Actions for photos on Studio")).toExist();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), Layer.mock(Hub, {})))),
  ),
);
