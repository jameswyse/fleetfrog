import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { routing } from "#/app/routes.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { CodingAgents } from "./CodingAgents.ts";
import { machine } from "./testFleet.ts";

const openAgents = (t3CodeVersion: string | null) =>
  HtmlPlay.make(CodingAgents, {
    owner: "tester",
    machine: { ...machine, t3CodeVersion },
    comparable: true,
  });

const refused = Layer.mergeAll(
  Layer.mock(OwnerClient, { request: () => Effect.fail(new Denied({})) }),
  Router.memory(routing),
).pipe(Layer.provideMerge(TestHost.layer()));

test(
  "someone who can't read sessions still sees T3 Code, and no section when a machine has nothing to show",
  testEffect(() =>
    Effect.gen(function* () {
      const withT3Code = yield* openAgents("0.9.1");
      yield* withT3Code.expect(Locator.text("0.9.1")).toExist();
      assert.equal(
        withT3Code.root.get(HtmlLocator.role("link", { name: "Compare versions" })).attrs?.href,
        "/fleet/versions?tool=t3-code",
      );

      const withNothing = yield* openAgents(null);
      yield* withNothing.expect(HtmlLocator.role("heading")).toBeAbsent();
    }).pipe(Effect.provide(refused)),
  ),
);
