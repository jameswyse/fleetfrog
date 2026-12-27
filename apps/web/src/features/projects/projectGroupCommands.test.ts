import { Deferred, Effect, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { defaultProjectsView } from "@fleetfrog/protocol/domain/preferences";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ProjectOptions } from "../groups/GroupOptions.ts";
import { projectGroupCommands } from "./projectGroupCommands.ts";
import { other, projectId } from "./testProjects.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";

const garden = { id: other, name: "Garden", color: null, icon: null };
const kitchen = { id: projectId, name: "Kitchen", color: null, icon: null };
const handle = (name: string) => HtmlLocator.role("button", { name: `Move ${name}` });

test(
  "one Apply sends only the final order with the original project directory revision",
  testEffect(() =>
    Effect.gen(function* () {
      const sent = yield* Queue.unbounded<DirectoryChange>();
      const firstSaved = yield* Deferred.make<void>();

      const client = Layer.effect(
        OwnerClient,
        makeOwnerClient(() =>
          Effect.succeed({
            request: () => Effect.never,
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
          const play = yield* HtmlPlay.make(ProjectOptions, {
            dialog: { _tag: "Manage" },
            columns: [],
            view: defaultProjectsView,
            revision: 4,
            groups: [garden, kitchen],
            members: [],
          });

          for (const _ of ["first", "second", "third"]) {
            yield* play.click(handle("Kitchen"));
            yield* play.click(handle("Garden"));
          }

          assert.equal(yield* Queue.size(sent), 0);
          yield* play.click(HtmlLocator.role("button", { name: "Apply" }));
        }).pipe(Effect.scoped);

        assert.deepEqual(yield* Queue.takeAll(sent), [
          { _tag: "SaveGroups", revision: 4, groups: [kitchen, garden], members: {} },
        ]);

        yield* Deferred.succeed(firstSaved, undefined);
        yield* TestHost.settle;
        assert.deepEqual(yield* Queue.clear(sent), []);
      }).pipe(Effect.provide(projectGroupCommands("tester").pipe(Layer.provideMerge(client))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
