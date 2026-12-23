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
import { describeSpending } from "./limitsView.ts";
import { ReadLimits } from "./readLimits.ts";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";

const account: AccountLimits = {
  tool: "claude-code",
  plan: "Ultra",
  readAt: DateTime.makeUnsafe(0),
  homes: [
    { machine: MachineId.make("00000000-0000-4000-8000-000000000001"), home: "/pond/.claude" },
  ],
  windows: [
    { minutes: 300, name: null, usedPercent: 42, resetsAt: DateTime.makeUnsafe(3_600_000) },
    { minutes: 10_080, name: null, usedPercent: 8, resetsAt: null },
  ],
};

const showing = (limits: Effect.Effect<readonly AccountLimits[], ProjectsUnavailable>) =>
  Layer.build(
    Layer.mergeAll(
      ReadLimits.toLayer(() => limits),
      LiveProjects.toLayer(() => Stream.make(snapshot).pipe(Stream.concat(Stream.never))),
      LiveFleet.toLayer(() => Stream.never),
    ),
  );

test(
  "a window shows what is used until it resets and when it was checked, even if later checks fail",
  testEffect(() =>
    Effect.gen(function* () {
      let reads = 0;

      const context = yield* showing(
        Effect.suspend(() =>
          reads++ === 0 ? Effect.succeed([account]) : Effect.fail(new ProjectsUnavailable()),
        ),
      );

      const play = yield* HtmlPlay.make(LimitsStrip, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("42% used")).toExist();
      yield* play.expect(Locator.text("Resets in 1 hr")).toExist();
      yield* play.expect(Locator.text("Ultra")).toExist();
      yield* play.expect(Locator.text("just now")).toExist();

      yield* TestClock.adjust("2 hours");
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("42% used")).toBeAbsent();
      yield* play.expect(Locator.text("8% used")).toExist();
      assert(play.root.query(Locator.text("2 hours ago")));
      assert(reads > 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "credits say when they are paying, and a reset goes away as it expires",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(
        Effect.succeed([
          {
            ...account,
            tool: "codex",
            windows: [
              {
                minutes: 10_080,
                name: null,
                usedPercent: 100,
                resetsAt: DateTime.makeUnsafe(7_200_000),
              },
              {
                minutes: 43_200,
                name: null,
                usedPercent: 60,
                resetsAt: DateTime.makeUnsafe(86_400_000),
              },
            ],
            credits: { balance: 1240, unlimited: false, paying: true },
            resets: [{ count: 1, name: "Full reset", expiresAt: DateTime.makeUnsafe(3_600_000) }],
          },
        ]),
      );

      const play = yield* HtmlPlay.make(LimitsStrip, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("1,240")).toExist();
      yield* play
        .expect(Locator.text("Using credits because you've reached your plan limit."))
        .toExist();
      yield* play.expect(Locator.text("1 available")).toExist();
      yield* play.expect(Locator.text("Full reset, expires ")).toExist();

      yield* TestClock.adjust("61 minutes");
      yield* play.expect(Locator.text("1 available")).toBeAbsent();
      yield* play
        .expect(Locator.text("Using credits because you've reached your plan limit."))
        .toExist();

      yield* TestClock.adjust("1 hour");
      yield* play
        .expect(Locator.text("Using credits because you've reached your plan limit."))
        .toBeAbsent();
      assert(play.root.query(Locator.text("1,240")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an account that pays as it goes shows what it has spent",
  testEffect(() =>
    Effect.gen(function* () {
      const payAsYouGo = { used: 3.4, limit: 25, currency: "USD" };
      const { spent, note } = describeSpending(payAsYouGo);

      const context = yield* showing(
        Effect.succeed([
          { ...account, payAsYouGo },
          { ...account, tool: "grok-build", plan: "Heron" },
        ]),
      );

      const play = yield* HtmlPlay.make(LimitsStrip, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Spent")).toExist();
      assert(play.root.query(Locator.text(spent)));
      assert(play.root.query(Locator.text(note)));
      assert(play.root.query(Locator.text("Grok Build")));
      assert(play.root.query(Locator.text("Heron")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an account without credits or resets mentions neither",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(Effect.succeed([account]));

      const play = yield* HtmlPlay.make(LimitsStrip, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("42% used")).toExist();
      assert(!play.root.query(Locator.text("Credits")));
      assert(!play.root.query(Locator.text("available")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
