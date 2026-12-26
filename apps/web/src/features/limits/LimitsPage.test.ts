import { DateTime, Effect, Layer, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LiveFleet } from "#/rpc/Hub.ts";
import { ProjectsUnavailable } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LiveProjects } from "../projects/projectCommands.ts";
import { snapshot } from "../projects/testProjects.ts";
import { LimitsView } from "./LimitsPage.ts";
import { describeSpending } from "./limitsView.ts";
import { ReadLimits, RefreshLimits } from "./readLimits.ts";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";

const account: AccountLimits = {
  tool: "claude-code",
  plan: "Ultra",
  readAt: DateTime.makeUnsafe(0),
  check: "ready",
  homes: [
    { machine: MachineId.make("00000000-0000-4000-8000-000000000001"), home: "/pond/.claude" },
  ],
  windows: [
    { minutes: 300, name: null, usedPercent: 42, resetsAt: DateTime.makeUnsafe(60_000) },
    { minutes: 10_080, name: null, usedPercent: 8, resetsAt: null },
  ],
};

const showing = (
  limits: Effect.Effect<readonly AccountLimits[], ProjectsUnavailable>,
  refresh: Effect.Effect<{ readonly asked: boolean }> = Effect.succeed({ asked: true }),
) =>
  Layer.build(
    Layer.mergeAll(
      ReadLimits.toLayer(() => limits),
      RefreshLimits.toLayer(() => refresh),
      LiveProjects.toLayer(() => Stream.make(snapshot).pipe(Stream.concat(Stream.never))),
      LiveFleet.toLayer(() => Stream.never),
      Reactivity.layer,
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

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("42% used")).toExist();
      yield* play.expect(Locator.text("Resets in 1 min")).toExist();
      yield* play.expect(Locator.text("Ultra")).toExist();
      yield* play.expect(Locator.text("just now")).toExist();

      yield* TestClock.adjust("2 minutes");
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("42% used")).toBeAbsent();
      yield* play.expect(Locator.text("8% used")).toExist();
      assert(play.root.query(Locator.text("2 minutes ago")));
      assert(reads > 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a limit ahead of pace keeps the pace it had when it was read, until it resets",
  testEffect(() =>
    Effect.gen(function* () {
      const ahead: AccountLimits = {
        ...account,
        windows: [
          { minutes: 25, name: null, usedPercent: 50, resetsAt: DateTime.makeUnsafe(900_000) },
        ],
      };

      const context = yield* showing(Effect.succeed([ahead]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Runs out in about 10 min")).toExist();
      assert(play.root.query(Locator.text("40% of the time passed")));

      yield* TestClock.adjust("11 minutes");
      yield* play.expect(Locator.text("May have run out")).toExist();
      assert(play.root.query(Locator.text("40% of the time passed")));

      yield* TestClock.adjust("4 minutes");
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("May have run out")).toBeAbsent();
      yield* play.expect(Locator.text("40% of the time passed")).toBeAbsent();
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
                resetsAt: DateTime.makeUnsafe(120_000),
              },
              {
                minutes: 43_200,
                name: null,
                usedPercent: 60,
                resetsAt: DateTime.makeUnsafe(86_400_000),
              },
            ],
            credits: { balance: 1240, unlimited: false, paying: true },
            resets: [{ count: 1, name: "Full reset", expiresAt: DateTime.makeUnsafe(60_000) }],
          },
        ]),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("1,240")).toExist();
      yield* play.expect(Locator.text("Plan limit reached, using credits")).toExist();
      yield* play.expect(Locator.text("1 available")).toExist();
      yield* play.expect(Locator.text("Full reset, expires ")).toExist();

      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("1 available")).toBeAbsent();
      yield* play.expect(Locator.text("Plan limit reached, using credits")).toExist();

      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Plan limit reached, using credits")).toBeAbsent();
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

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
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

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("42% used")).toExist();
      assert(!play.root.query(Locator.text("Credits")));
      assert(!play.root.query(Locator.text("available")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const refreshButton = HtmlLocator.role("button", { name: "Refresh" });

test(
  "a refresh shows each new reading as it arrives, and says why an account couldn't be read",
  testEffect(() =>
    Effect.gen(function* () {
      const grok: AccountLimits = { ...account, tool: "grok-build", plan: "Heron" };
      const codex: AccountLimits = { ...account, tool: "codex", plan: "Pro" };

      let limits: readonly AccountLimits[] = [
        account,
        codex,
        { ...grok, check: "machine-offline" },
      ];

      const context = yield* showing(
        Effect.sync(() => limits),
        Effect.sync(() => {
          limits = [
            { ...account, check: "reading" },
            { ...codex, check: "reading" },
            { ...grok, check: "machine-offline" },
          ];

          return { asked: true };
        }),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Grok Build")).toExist();
      yield* play.expect(Locator.text("Machine offline")).toBeAbsent();

      yield* play.click(refreshButton);
      yield* play.expect(Locator.text("Machine offline")).toExist();
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", "true");

      limits = [
        { ...account, windows: [{ minutes: 300, name: null, usedPercent: 88, resetsAt: null }] },
        { ...codex, check: "failed" },
        { ...grok, check: "machine-offline" },
      ];
      yield* TestClock.adjust("2 seconds");

      yield* play.expect(Locator.text("88% used")).toExist();
      yield* play.expect(Locator.text("Couldn’t check", { exact: true })).toExist();
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", false);
      assert(
        play.root.query(
          Locator.text(
            "Couldn’t check Codex. Couldn’t check Grok Build because its machine is offline.",
          ),
        ),
      );

      limits = [
        { ...account, check: "reading" },
        { ...codex, readAt: DateTime.makeUnsafe(60_000), check: "machine-offline" },
        grok,
      ];
      yield* TestClock.adjust("1 minute");
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", false);
      yield* play.expect(Locator.text("Couldn’t check", { exact: true })).toBeAbsent();
      yield* play.expect(Locator.text("Machine offline")).toExist();
      yield* play.expect(Locator.text("Checking…")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refresh the hub never received says so and keeps the last reading",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(Effect.succeed([account]), Effect.succeed({ asked: false }));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.click(refreshButton);
      yield* play.expect(Locator.text("Couldn’t refresh")).toExist();
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", false);
      assert(play.root.query(Locator.text("42% used")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refresh soon after the last check finishes at once",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(Effect.succeed([account]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.click(refreshButton);
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", false);
      assert(play.root.query(Locator.text("Finished checking plan limits.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an account that falls back to another computer's older reading says it couldn't be checked",
  testEffect(() =>
    Effect.gen(function* () {
      const [{ machine }] = account.homes;
      const older = { machine, home: "/pond/.claude-old" };

      let limits: readonly AccountLimits[] = [
        { ...account, readAt: DateTime.makeUnsafe(0), homes: [...account.homes, older] },
      ];

      const context = yield* showing(
        Effect.sync(() => limits),
        Effect.sync(() => {
          limits = [{ ...account, readAt: DateTime.makeUnsafe(-3_600_000), homes: [older] }];

          return { asked: true };
        }),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.click(refreshButton);
      yield* play.expect(Locator.text("1 hour ago")).toExist();
      yield* play.expect(Locator.text("Couldn’t check", { exact: true })).toExist();
      assert(play.root.query(Locator.text("Couldn’t check Claude Code.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a hub without plans says which plans appear and how to find a missing one",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(Effect.succeed([]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(HtmlLocator.role("heading", { name: "No plan limits found" })).toExist();
      assert(play.root.query(HtmlLocator.role("link", { name: /^Find a missing plan/ })));
      assert(!play.root.query(refreshButton));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "limits that can't be loaded say so, not that there are none, and can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      let working = false;

      const context = yield* showing(
        Effect.suspend(() =>
          working ? Effect.succeed([account]) : Effect.fail(new ProjectsUnavailable()),
        ),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Unable to load plan limits.")).toExist();
      assert(!play.root.query(Locator.text("No plan limits found")));

      working = true;
      yield* play.click(HtmlLocator.role("button", { name: "Try again" }));
      yield* play.expect(Locator.text("42% used")).toExist();
      assert(!play.root.query(Locator.text("Unable to load plan limits.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
