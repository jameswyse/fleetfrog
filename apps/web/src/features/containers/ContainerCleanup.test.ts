import { Effect, Exit, Layer, MutableRef, Queue, Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LateFailureListener, type LateFailure } from "#/rpc/lateFailures.ts";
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

test(
  "a refused clean-up reports a late failure after leaving and keeps confirmed names on the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      const reports = yield* Queue.unbounded<LateFailure>();

      const listener = MutableRef.make({
        page: () => "/containers",
        report: (failure: LateFailure) => Queue.offer(reports, failure).pipe(Effect.asVoid),
      });

      const context = yield* Layer.build(hub);

      for (const leave of [true, false]) {
        const page = yield* Scope.fork(yield* Effect.scope);

        const play = yield* HtmlPlay.make(ContainerCleanup, {
          machine: machine.id,
          name: "Studio",
          available: true,
          items: ["one", "two"].map((name) => ({
            kind: "networks" as const,
            name,
            id: name,
            detail: "bridge",
            size: null,
            createdAt: null,
          })),
        }).pipe(
          Effect.provide(context),
          Effect.provideService(LateFailureListener, listener),
          Scope.provide(page),
        );

        for (const name of [/^one/, /^two/]) {
          yield* play.click(HtmlLocator.role("checkbox", { name }));
        }

        yield* play.click(HtmlLocator.role("button", { name: "Review deletion" }));
        yield* play.click(HtmlLocator.role("button", { name: "Delete 2 items" }));
        const request = yield* takeRequest(sent, "CleanContainers");

        if (leave) {
          yield* Scope.close(page, Exit.void);
        }

        const problem = "The second network is in use.";
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.succeed({ changed: ["one"], problem }),
        });
        yield* TestHost.settle;

        if (leave) {
          assert.deepEqual(yield* Queue.clear(reports), [
            {
              task: "finish cleaning up Docker",
              page: "/containers",
              problem: { _tag: "Refused", reason: problem },
            },
          ]);
        } else {
          yield* play.expect(Locator.text("Deleted one.")).toExist();
          yield* play.expect(Locator.text(problem)).toExist();
          assert.deepEqual(yield* Queue.clear(reports), []);
        }
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
