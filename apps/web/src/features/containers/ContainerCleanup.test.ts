import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { dateOnly } from "#/ui/dateFormats.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, machine, takeRequest } from "../fleet/testFleet.ts";
import { ContainerCleanup } from "./ContainerCleanup.ts";

test(
  "a volume has its own review and never includes the selected network",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const volume = {
          kind: "volumes",
          name: "backup",
          id: "backup",
          detail: "local",
          size: null,
          createdAt: "2025-07-11T08:00:00Z",
        } as const;

        const network = {
          kind: "networks",
          name: "closed",
          id: "closed",
          detail: "bridge",
          size: null,
          createdAt: null,
        } as const;

        const play = yield* HtmlPlay.make(ContainerCleanup, {
          machine: machine.id,
          name: "Studio",
          available: true,
          items: [volume, network],
        });

        const button = (name: string) => HtmlLocator.role("button", { name });

        const created = Locator.text("Created " + dateOnly.format(Date.parse(volume.createdAt)));
        yield* play.expect(created).toExist();
        yield* play.click(HtmlLocator.role("checkbox"));
        yield* play.expect(button("Review deletion")).toExist();
        yield* play.click(button("Review"));
        yield* play.expect(created).toExist();
        yield* play.expect(button("Delete volume")).toHaveAttribute("disabled", "");
        yield* play.click(HtmlLocator.role("checkbox"));
        yield* play.click(button("Delete volume"));
        const request = yield* takeRequest(sent, "CleanContainers");
        assert.deepEqual(request.payload, { machine: machine.id, items: [volume] });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
