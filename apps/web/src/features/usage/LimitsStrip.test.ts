import { DateTime, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LiveFleet } from "#/rpc/Hub.ts";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LiveProjects } from "../projects/projectCommands.ts";
import { snapshot } from "../projects/testProjects.ts";
import { LimitsStrip } from "./LimitsStrip.ts";
import { ReadLimits } from "./readLimits.ts";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";

const account: AccountLimits = {
  tool: "claude-code",
  plan: "max",
  readAt: DateTime.makeUnsafe(0),
  homes: [
    { machine: MachineId.make("00000000-0000-4000-8000-000000000001"), home: "/pond/.claude" },
  ],
  windows: [
    { minutes: 300, name: null, usedPercent: 42, resetsAt: DateTime.makeUnsafe(3_600_000) },
    { minutes: 10_080, name: null, usedPercent: 8, resetsAt: null },
  ],
};

test(
  "a window shows what is used until it resets and when it was checked, even if later checks fail",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const context = yield* Layer.build(
        Layer.mergeAll(
          ReadLimits.toLayer(() =>
            Effect.suspend(() =>
              reads++ === 0 ? Effect.succeed([account]) : Effect.fail(new ProjectsUnavailable()),
            ),
          ),
          LiveProjects.toLayer(() => Stream.make(snapshot).pipe(Stream.concat(Stream.never))),
          LiveFleet.toLayer(() => Stream.never),
        ),
      );

      const play = yield* HtmlPlay.make(LimitsStrip, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("42% used")).toExist();
      yield* play.expect(Locator.text("Resets in 1 hr")).toExist();
      yield* play.expect(Locator.text("Max · checked just now")).toExist();

      yield* TestClock.adjust("2 hours");
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("42% used")).toBeAbsent();
      yield* play.expect(Locator.text("8% used")).toExist();
      assert(play.root.query(Locator.text("Max · checked 2 hours ago")));
      assert(reads > 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
