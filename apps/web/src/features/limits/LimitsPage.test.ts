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

import type { AccountLimits, PastReset } from "@fleetfrog/protocol/domain/limits";

const account: AccountLimits = {
  key: "alpha",
  tool: "claude-code",
  plan: "Ultra",
  readAt: DateTime.makeUnsafe(0),
  pastResets: [],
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
  "a window shows what is left until it resets and when it was checked, even if later checks fail",
  testEffect(() =>
    Effect.gen(function* () {
      const ahead = {
        minutes: 300,
        name: null,
        usedPercent: 93,
        resetsAt: DateTime.makeUnsafe(9_000_000),
      };

      const current = { ...account, windows: [...account.windows, ahead] };
      let reads = 0;

      const context = yield* showing(
        Effect.suspend(() =>
          reads++ === 0 ? Effect.succeed([current]) : Effect.fail(new ProjectsUnavailable()),
        ),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("58% left")).toExist();
      yield* play.expect(Locator.text("Resets in 1 min")).toExist();
      yield* play.expect(Locator.text("Ultra")).toExist();
      yield* play.expect(Locator.text("just now")).toExist();

      yield* TestClock.adjust("15 seconds");
      yield* play.expect(Locator.text("Resets now")).toExist();
      yield* play.expect(Locator.text("Runs out in about")).toExist();
      yield* TestClock.adjust("105 seconds");
      yield* play.expect(Locator.text("Hub unavailable")).toExist();
      yield* play.expect(Locator.text("7% left")).toExist();
      yield* play.expect(Locator.text("Runs out in about")).toBeAbsent();
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("58% left")).toBeAbsent();
      yield* play.expect(Locator.text("92% left")).toExist();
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
        tool: "grok-build",
        windows: [
          { minutes: 25, name: null, usedPercent: 50, resetsAt: DateTime.makeUnsafe(900_000) },
        ],
      };

      const context = yield* showing(Effect.succeed([ahead]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Runs out in about 10 min")).toExist();
      yield* play.expect(Locator.text("10% ahead of pace")).toExist();
      assert(play.root.query(Locator.text("60% of the time left")));

      yield* TestClock.adjust("11 minutes");
      yield* play.expect(Locator.text("May have run out")).toExist();
      assert(play.root.query(Locator.text("60% of the time left")));

      yield* TestClock.adjust("4 minutes");
      yield* play.expect(Locator.text("Has reset")).toExist();
      yield* play.expect(Locator.text("May have run out")).toBeAbsent();
      yield* play.expect(Locator.text("60% of the time left")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a scheduled check keeps warnings and forecasts until the reading gets old or the check fails",
  testEffect(() =>
    Effect.gen(function* () {
      const recent: AccountLimits = {
        ...account,
        tool: "codex",
        windows: [
          { minutes: 300, name: null, usedPercent: 93, resetsAt: DateTime.makeUnsafe(9_000_000) },
          { minutes: 10_080, name: null, usedPercent: 100, resetsAt: null },
        ],
        credits: { balance: 1240, unlimited: false, paying: true },
      };

      let reading = recent;
      const context = yield* showing(Effect.sync(() => [reading]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Runs out in about")).toExist();
      const usingCredits = Locator.text("Using credits");
      yield* play.expect(usingCredits).toExist();
      reading = { ...recent, check: "reading" };
      yield* TestClock.adjust("11 minutes");
      yield* play.expect(Locator.text("Checking…")).toExist();
      yield* play.expect(Locator.text("Runs out soon")).toExist();
      yield* play.expect(Locator.text("Near limit")).toExist();
      reading = recent;
      yield* TestClock.adjust("9 minutes");
      yield* play.expect(Locator.text("Old reading")).toExist();

      const lastKnown = () => {
        assert(play.root.query(Locator.text("7% left")));
        assert(play.root.query(Locator.text("0% left")));
        assert(play.root.query(Locator.text("1,240")));
        assert(!play.root.query(Locator.text("Runs out")));
        assert(!play.root.query(Locator.text("May have run out")));
        assert(!play.root.query(usingCredits));
        assert(!play.root.query(Locator.text("Limit reached")));
        assert(!play.root.query(Locator.text("Near limit")));
      };

      lastKnown();
      reading = { ...recent, check: "failed", readAt: DateTime.makeUnsafe(1_200_000) };
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Couldn’t check")).toExist();
      lastKnown();

      const failedReading = reading;

      reading = { ...recent, readAt: DateTime.makeUnsafe(1_080_000) };
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Older reading")).toExist();
      lastKnown();

      reading = { ...failedReading, check: "reading" };
      yield* TestClock.adjust("1 minute");
      lastKnown();
      yield* play.expect(Locator.text("Couldn’t check")).toExist();

      reading = { ...reading, check: "machine-offline" };
      yield* TestClock.adjust("2 seconds");
      yield* play.expect(Locator.text("Machine offline")).toExist();
      reading = { ...reading, check: "reading" };
      yield* TestClock.adjust("1 minute");
      lastKnown();

      reading = { ...reading, check: "ready", readAt: DateTime.makeUnsafe(1_380_000) };
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Runs out in about")).toExist();
      yield* play.expect(usingCredits).toExist();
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
      yield* play.expect(Locator.text("Using credits")).toExist();
      yield* play.expect(Locator.text("1 reset available")).toExist();
      const details = HtmlLocator.role("button", { name: /Codex/ });
      yield* play.click(details);
      yield* play.expect(Locator.text("Full reset, expires ")).toExist();
      yield* play.expect(Locator.text("/pond/.claude")).toExist();

      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("1 reset available")).toBeAbsent();
      yield* play.expect(Locator.text("Full reset, expires ")).toBeAbsent();
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(Locator.text("Using credits")).toExist();

      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Using credits")).toBeAbsent();
      assert(play.root.query(Locator.text("1,240")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an account that pays as it goes shows what it has spent",
  testEffect(() =>
    Effect.gen(function* () {
      const payAsYouGo = { used: 3.4, limit: 25, currency: "USD" };
      const { spent, cap, left } = describeSpending(payAsYouGo);

      const context = yield* showing(
        Effect.succeed([
          { ...account, payAsYouGo },
          { ...account, key: "heron", tool: "grok-build", plan: "Heron" },
        ]),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Extra usage")).toExist();
      assert(play.root.query(Locator.text(spent)));
      assert(play.root.query(Locator.text(`${cap} monthly cap`)));
      assert(left && play.root.query(Locator.text(left)));
      assert(play.root.query(Locator.text("left under cap")));
      assert(play.root.query(Locator.text("Grok Build")));
      assert(play.root.query(Locator.text("Heron")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "zero credits, weekly pace and model limits stay distinct on one plan",
  testEffect(() =>
    Effect.gen(function* () {
      const weekly = { minutes: 10_080, resetsAt: DateTime.makeUnsafe(5_040 * 60_000) };

      const plan: AccountLimits = {
        ...account,
        tool: "codex",
        credits: { balance: 0, unlimited: false, paying: false },
        windows: [
          { ...weekly, name: null, usedPercent: 50 },
          { ...weekly, name: "Code review", usedPercent: 24 },
          {
            ...weekly,
            name: "New model",
            usedPercent: 35,
            resetsAt: DateTime.makeUnsafe(10_020 * 60_000),
          },
        ],
      };

      const context = yield* showing(Effect.succeed([plan]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.expect(Locator.text("Credits")).toExist();
      assert(play.root.query(Locator.text("0", { exact: true })));
      yield* play.expect(Locator.text("Using credits")).toBeAbsent();
      yield* play.expect(Locator.text("On pace")).toExist();
      yield* play.expect(Locator.text("26% to spare")).toExist();
      assert(play.root.query(Locator.text("65% left")));
      yield* play.expect(Locator.text("ahead of pace")).toBeAbsent();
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

      yield* play.expect(Locator.text("58% left")).toExist();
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
      const grok: AccountLimits = { ...account, key: "heron", tool: "grok-build", plan: "Heron" };

      const codex: AccountLimits = {
        ...account,
        tool: "codex",
        key: "orbit",
        plan: "Pro",
        windows: [
          { minutes: 300, name: null, usedPercent: 90, resetsAt: DateTime.makeUnsafe(9_000_000) },
        ],
      };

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
      yield* play.expect(Locator.text("Machine offline")).toExist();

      yield* play.click(refreshButton);
      yield* play.expect(Locator.text("Machine offline")).toExist();
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", "true");
      yield* play.expect(Locator.text("Runs out in about")).toExist();

      limits = [
        { ...account, windows: [{ minutes: 300, name: null, usedPercent: 88, resetsAt: null }] },
        { ...codex, check: "failed" },
        { ...grok, check: "machine-offline" },
      ];
      yield* TestClock.adjust("2 seconds");

      yield* play.expect(Locator.text("12% left")).toExist();
      yield* play.expect(Locator.text("Runs out in about")).toBeAbsent();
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
        account,
        { ...codex, readAt: DateTime.makeUnsafe(60_000), check: "machine-offline" },
        { ...grok, check: "reading" },
      ];
      yield* TestClock.adjust("1 minute");
      yield* play.expect(refreshButton).toHaveAttribute("aria-disabled", false);
      yield* play.expect(Locator.text("Couldn’t check", { exact: true })).toBeAbsent();
      yield* play.expect(Locator.text("Machine offline")).toExist();
      yield* play.expect(Locator.text("Checking…")).toExist();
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
      assert(play.root.query(Locator.text("58% left")));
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
  "an older reading from another home stays muted without reporting a failed check",
  testEffect(() =>
    Effect.gen(function* () {
      const [{ machine }] = account.homes;
      const older = { machine, home: "/pond/.claude-old" };
      const pending: AccountLimits = { ...account, key: "other", tool: "codex", check: "reading" };

      const fallback: AccountLimits = {
        ...account,
        readAt: DateTime.makeUnsafe(-120_000),
        homes: [older],
        windows: [
          { minutes: 300, name: null, usedPercent: 93, resetsAt: DateTime.makeUnsafe(9_000_000) },
        ],
      };

      let limits: readonly AccountLimits[] = [
        { ...account, readAt: DateTime.makeUnsafe(0), homes: [...account.homes, older] },
      ];

      const context = yield* showing(
        Effect.sync(() => limits),
        Effect.sync(() => {
          limits = [fallback, pending];

          return { asked: true };
        }),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.click(refreshButton);
      yield* play.expect(Locator.text("2 minutes ago")).toExist();
      yield* play.expect(Locator.text("Checking…")).toExist();
      yield* play.expect(Locator.text("Runs out")).toBeAbsent();
      limits = [fallback, { ...pending, check: "ready" }];
      yield* TestClock.adjust("2 seconds");
      yield* play.expect(Locator.text("Older reading", { exact: true })).toExist();
      assert(play.root.query(Locator.text("Showing an older reading for Claude Code.")));
      yield* play.expect(Locator.text("Couldn’t check")).toBeAbsent();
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
      yield* play.expect(Locator.text("58% left")).toExist();
      assert(!play.root.query(Locator.text("Unable to load plan limits.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a check that reorders homes keeps accounts in place and details open",
  testEffect(() =>
    Effect.gen(function* () {
      const [first] = account.homes;
      const second = { ...first, home: "/pond/.claude-work" };

      const other = {
        ...account,
        key: "beta",
        plan: "Nest",
        homes: [{ ...first, home: "/pond/.claude-lab" }],
      } satisfies AccountLimits;

      let limits: readonly AccountLimits[] = [{ ...account, homes: [first, second] }, other];
      const context = yield* showing(Effect.sync(() => limits));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      const accounts = HtmlLocator.role("heading", { name: /^Claude Code/ });
      const details = HtmlLocator.role("button", { name: /Ultra/ });
      yield* play.click(details);
      const before = play.root.all(accounts).map(Locator.textOf);
      limits = [other, { ...account, homes: [second, first], check: "reading" }];
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Checking…")).toExist();
      assert.deepEqual(play.root.all(accounts).map(Locator.textOf), before);
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");

      const fallback: AccountLimits = {
        ...account,
        homes: [second],
        readAt: DateTime.makeUnsafe(-60_000),
        windows: [
          { minutes: 300, name: null, usedPercent: 93, resetsAt: DateTime.makeUnsafe(9_000_000) },
        ],
      };

      limits = [{ ...other, homes: [first, ...other.homes] }, fallback];
      yield* TestClock.adjust("2 seconds");
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(Locator.text("Runs out")).toBeAbsent();
      assert.match(play.root.all(accounts).map(Locator.textOf).join(" "), /Ultra.*Nest/);

      limits = [{ ...account, key: "delta", plan: "New" }, other, fallback];
      yield* TestClock.adjust("1 minute");
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");
      assert.match(play.root.all(accounts).map(Locator.textOf).join(" "), /Ultra.*Nest.*New/);

      limits = [other, { ...account, homes: [second] }];
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Checking…")).toBeAbsent();
      assert.match(play.root.all(accounts).map(Locator.textOf).join(" "), /Ultra.*Nest/);
      yield* play.expect(details).toHaveAttribute("aria-expanded", "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a successful Antigravity check can return the same T3 Code reading after a failure",
  testEffect(() =>
    Effect.gen(function* () {
      const current: AccountLimits = { ...account, tool: "antigravity" };
      let reading = current;

      const context = yield* showing(
        Effect.sync(() => [reading]),
        Effect.sync(() => {
          reading = { ...current, check: "failed" };

          return { asked: true };
        }),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      yield* play.click(refreshButton);
      const failed = Locator.text("Couldn’t check", { exact: true });
      yield* play.expect(failed).toExist();
      reading = current;
      yield* TestClock.adjust("1 minute");
      yield* play.expect(failed).toBeAbsent();
      assert(play.root.query(Locator.text("Checked 1 minute ago")));

      reading = { ...current, check: "reading" };
      yield* TestClock.adjust("1 minute");
      yield* play.expect(Locator.text("Checking…")).toExist();
      yield* play.expect(failed).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a nearly spent plan warns without saying it has reached its limit",
  testEffect(() =>
    Effect.gen(function* () {
      const current = {
        ...account,
        windows: [{ minutes: 300, name: null, usedPercent: 99.9, resetsAt: null }],
      };

      const context = yield* showing(Effect.succeed([current]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      assert(!play.root.query(Locator.text("Limit reached")));
      assert(play.root.query(Locator.text("<1% left")));
      assert(play.root.query(Locator.text("Near limit")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "past resets from every account are listed newest first, five until you ask for the rest",
  testEffect(() =>
    Effect.gen(function* () {
      const resetOn = (day: number, usedPercent: number): PastReset => ({
        kind: "early",
        dueAt: DateTime.makeUnsafe({ year: 2026, month: 6, day: day + 1 }),
        lastReadAt: DateTime.makeUnsafe({ year: 2026, month: 6, day }),
        noticedAt: DateTime.makeUnsafe({ year: 2026, month: 6, day }),
        limits: [{ name: null, minutes: 10_080, usedPercent }],
      });

      const context = yield* showing(
        Effect.succeed([
          { ...account, pastResets: [resetOn(20, 90), resetOn(16, 50), resetOn(12, 10)] },
          {
            ...account,
            key: "beta",
            tool: "codex" as const,
            pastResets: [resetOn(18, 70), resetOn(14, 30), resetOn(10, 1)],
          },
        ]),
      );

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      const rows = HtmlLocator.role("listitem").pipe(
        Locator.inside(HtmlLocator.role("region", { name: "Recent resets" })),
      );

      yield* play.expect(rows).toHaveCount(5);

      const shown = play.root.all(rows).map((row) => /(\d+)% left/.exec(Locator.textOf(row))?.[1]);
      assert.deepEqual(shown, ["10", "30", "50", "70", "90"]);

      yield* play.click(HtmlLocator.role("button", { name: "Show all 6 resets" }));
      yield* play.expect(rows).toHaveCount(6);
      yield* play.click(HtmlLocator.role("button", { name: "Show fewer" }));
      yield* play.expect(rows).toHaveCount(5);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "accounts that haven't reset show no list of resets",
  testEffect(() =>
    Effect.gen(function* () {
      const context = yield* showing(Effect.succeed([account]));

      const play = yield* HtmlPlay.make(LimitsView, { owner: "tester" }).pipe(
        Effect.provide(context),
      );

      assert(play.root.query(HtmlLocator.role("heading", { name: /^Claude Code/ })));
      assert.equal(play.root.query(Locator.text("Recent resets")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
