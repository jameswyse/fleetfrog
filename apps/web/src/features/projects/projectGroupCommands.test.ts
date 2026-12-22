import { Deferred, Effect, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ManageGroups } from "../groups/ManageGroups.ts";
import { projectGroupCommands } from "./projectGroupCommands.ts";
import { other, projectId } from "./testProjects.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";

const garden = { id: other, name: "Garden", color: null, icon: null };
const kitchen = { id: projectId, name: "Kitchen", color: null, icon: null };
const handle = (name: string) => HtmlLocator.role("button", { name: `Move ${name}` });

test(
  "a second order is saved after the first, even when the dialog closes in between",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Queue.unbounded<DirectoryChange>();
      const firstSaved = yield* Deferred.make<void>();

      const client = Layer.effect(
        OwnerClient,
        makeOwnerClient(() =>
          Effect.succeed({
            request: () => Effect.die("Unexpected read"),
            watch: () => Stream.die("Unexpected watch"),
            save: () => Effect.die("Unexpected project change"),
            arrange: (change) =>
              Queue.offer(sent, change).pipe(
                Effect.andThen(Deferred.await(firstSaved)),
                Effect.as({ revision: 1 }),
              ),
          }),
        ),
      );

      yield* Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(ManageGroups, {
            kind: "project",
            groups: [garden, kitchen],
            members: [],
          });

          for (const _ of ["first", "second"]) {
            yield* play.click(handle("Kitchen"));
            yield* play.click(handle("Garden"));
          }
        }).pipe(Effect.scoped);

        assert.deepEqual(yield* Queue.takeAll(sent), [
          { _tag: "ArrangeGroups", groupIds: [kitchen.id, garden.id] },
        ]);

        yield* Deferred.succeed(firstSaved, undefined);
        yield* TestHost.settle;
        assert.deepEqual(yield* Queue.clear(sent), [
          { _tag: "ArrangeGroups", groupIds: [garden.id, kitchen.id] },
        ]);
      }).pipe(Effect.provide(projectGroupCommands("tester").pipe(Layer.provideMerge(client))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
