import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CloudSandboxes } from "./CloudSandboxes.ts";
import { boat, boatReading, compost, exeDev, greenhouse, trellis } from "./testSandboxes.ts";

import type { ConnectedSandboxProvider, SandboxReading } from "@fleetfrog/protocol/domain/sandbox";

const expired = "This Boat key has expired. Create a new one.";

const openAll = Effect.fnUntraced(function* (
  connected: ReadonlyArray<ConnectedSandboxProvider>,
  at: string = "2026-12-28T12:00:00Z",
  {
    search = "",
    compact = false,
    narrowed = false,
  }: { search?: string; compact?: boolean; narrowed?: boolean } = {},
) {
  yield* TestClock.setTime(Date.parse(at));

  const play = yield* HtmlPlay.make(CloudSandboxes, {
    status: { connected, before: null },
    search,
    narrowed,
    columns: ["status", "cpu", "memory", "disk", "cost"],
    compact,
  });

  yield* TestHost.settle;

  const rows = () => play.root.all(HtmlLocator.role("listitem")).map((row) => Locator.textOf(row));

  const linkTo = (name: string | RegExp) =>
    play.root.get(HtmlLocator.role("link", { name })).attrs?.href;

  return { play, rows, linkTo };
}, Effect.provide(TestHost.layer()));

const open = (
  reading: SandboxReading | null,
  { failure = null, at }: { failure?: string | null; at?: string } = {},
) => openAll([{ ...boat, reading, failure }], at);

const contains = (text: string | undefined, expected: ReadonlyArray<string>) => {
  for (const part of expected) {
    assert.contains(text ?? "", part);
  }
};

test(
  "an awake sandbox shows how long it has been up, when it stops, its readings and its price",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* open(boatReading);

      contains(rows()[0], [
        "greenhouse",
        "Started with Nightly tests",
        "Up 12 min",
        "Stops in 48 min",
        "83%",
        "8 vCPUs",
        "47%",
        "7.5 of 16 GB",
        "19%",
        "21 of 111 GB",
        "$1.50",
        "$0.072 an hour",
      ]);
    }),
  ),
);

test(
  "a sandbox Boat hasn't measured shows its size, and one that never stops says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* open({
        ...boatReading,
        awake: [
          {
            ...greenhouse,
            usage: null,
            disk: null,
            stops: { _tag: "OnlyWhenAsked" },
            startedWith: null,
          },
        ],
      });

      const [row] = rows();
      contains(row, ["8 vCPUs, 16 GB", "not reported", "No auto-stop"]);
      assert.notContains(row ?? "", "%");
    }),
  ),
);

test(
  "a sandbox that ended says when, how long it ran in total and how hard it worked",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* open({ ...boatReading, awake: [], ended: [compost] });
      contains(rows()[0], [
        "compost",
        "Ended 9 minutes ago",
        "Ran 3 hr",
        "91%, highest while it ran",
        "62%, highest while it ran",
        "24%, full when it ended",
        "$0.25",
      ]);
      assert.notContains(rows()[0] ?? "", "an hour");
    }),
  ),
);

test(
  "a sandbox that ended last month leaves out this month's cost",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({
        ...boatReading,
        awake: [],
        ended: [{ ...compost, endedAt: DateTime.makeUnsafe("2026-11-30T23:59:00Z") }],
      });

      assert.equal(rows().length, 0);
      yield* play.click(HtmlLocator.role("button", { name: "1 inactive" }));
      contains(rows()[0], ["compost", "Ended"]);
      assert.notContains(rows()[0] ?? "", "this month");
    }),
  ),
);

test(
  "all awake sandboxes stay visible and ended ones fold after 15 minutes",
  testEffect(() =>
    Effect.gen(function* () {
      const awake = Array.from({ length: 12 }, (_, index) => ({
        ...greenhouse,
        id: `awake-${index}`,
      }));

      const ended = Array.from({ length: 100 }, (_, index) => ({
        ...compost,
        id: `ended-${index}`,
        endedAt: DateTime.makeUnsafe("2026-12-28T11:45:00Z"),
      }));

      const { play, rows } = yield* open({ ...boatReading, awake, ended: [compost, ...ended] });
      assert.equal(rows().length, 13);
      assert.contains(rows().at(-1) ?? "", "compost");
      assert(play.root.query(Locator.text("12 awake, 101 ended in the last 24 hours")));
      assert(
        play.root.query(Locator.text("$25.20 of Boat machine time in December, at list price")),
      );
      const toggle = HtmlLocator.role("button", { name: "100 inactive" });
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "false");
      yield* play.click(toggle);
      assert.equal(rows().length, 113);
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "true");
      yield* play.click(toggle);
      assert.equal(rows().length, 13);
    }),
  ),
);

test(
  "a recent row stays under the pointer until it leaves the section",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open(
        { ...boatReading, awake: [], ended: [compost] },
        { at: "2026-12-28T12:05:50Z" },
      );

      const body = Locator.className("rounded-b-xl");
      yield* play.fire(body, "pointerenter");
      yield* TestClock.adjust("15 seconds");
      yield* play.expect(HtmlLocator.role("listitem")).toHaveCount(1);
      yield* play.fire(body, "pointerenter", { pointerType: "touch" });
      yield* play.expectIgnored();
      yield* play.fire(body, "pointerleave", { pointerType: "touch" });
      yield* play.expectIgnored();
      assert.equal(rows().length, 1);
      yield* play.fire(body, "pointerleave");
      assert.equal(rows().length, 0);
    }),
  ),
);

test(
  "a delayed stop waits for pointer exit and an estimated end stays visible",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({ ...boatReading, awake: [greenhouse, trellis] });
      const body = Locator.className("rounded-b-xl");
      yield* play.fire(body, "pointerenter");

      const stopped = {
        ...compost,
        id: greenhouse.id,
        name: greenhouse.name,
        endedAt: DateTime.makeUnsafe("2026-12-28T10:00:00Z"),
      };

      const reading = {
        ...boatReading,
        awake: [trellis],
        ended: [
          compost,
          stopped,
          { ...stopped, id: "unknown", name: "seedling", estimatedEnd: true },
        ],
      };

      play.root.setProps({
        status: { connected: [{ ...boat, reading }], before: null },
        search: "",
        narrowed: false,
        compact: false,
        columns: ["status"],
      });
      yield* play.expect(HtmlLocator.role("listitem")).toHaveCount(4);
      contains(rows()[0], ["greenhouse"]);
      yield* TestClock.adjust("6 minutes");
      yield* play.expect(HtmlLocator.role("listitem")).toHaveCount(4);
      yield* play.fire(body, "pointerleave");
      assert.equal(rows().length, 2);
      contains(rows()[1], ["seedling", "Last seen"]);
    }),
  ),
);

test(
  "the footer counts both kinds, and the month's cost names its month",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, linkTo } = yield* open({ ...boatReading, ended: [compost] });
      assert(play.root.query(Locator.text("1 awake, 1 ended in the last 24 hours")));
      assert(
        play.root.query(Locator.text("$25.20 of Boat machine time in December, at list price")),
      );
      assert.equal(linkTo(/Open Boat/), "https://boat.dev/dashboard?tab=sandboxes");
    }),
  ),
);

test(
  "an answer Boat hasn't renewed gives its age and leads to the settings",
  testEffect(() =>
    Effect.gen(function* () {
      const old = yield* open(
        { ...boatReading, awake: [] },
        { failure: expired, at: "2026-12-31T12:00:00Z" },
      );

      assert(old.play.root.query(Locator.text("Boat: none awake when last read 3 days ago.")));
      assert.equal(old.linkTo("Check the connection to Boat"), "/settings/boat");

      const stale = yield* open(boatReading, { failure: expired, at: "2026-12-31T12:00:00Z" });
      contains(stale.rows()[0], ["Up 12 min", "Stops in 48 min"]);

      const none = yield* open(null, { failure: expired });
      assert(none.play.root.query(Locator.text("The hub couldn't read Boat.")));
      assert.equal(none.linkTo("Check the connection to Boat"), "/settings/boat");
    }),
  ),
);

test(
  "an exe.dev VM shows its readings, and leaves out the uptime, stop and cost nobody reported",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows, linkTo } = yield* openAll([exeDev]);
      const [running, paused] = rows();

      contains(running, ["trellis on exe.dev", "Running", "35%", "2 vCPUs", "2 of 4 GB", "30%"]);
      contains(paused, ["orchard on exe.dev", "Paused", "4 vCPUs", "1.5 GB", "not running"]);

      for (const row of rows()) {
        assert.equal(/Up |Stops|auto-stop|Ended|\$|Cost/.test(row), false);
      }

      assert(play.root.query(Locator.text("1 awake, 1 paused")));
      assert.equal(play.root.query(Locator.text("machine time")), undefined);
      assert.equal(linkTo(/Open exe\.dev/), "https://exe.dev/vms");
    }),
  ),
);

test(
  "a VM without a reported size or a state the page knows still says what exe.dev said",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* openAll([
        {
          ...exeDev,
          reading: {
            ...boatReading,
            awake: [{ ...trellis, vcpus: null, memoryBytes: null, usage: null, disk: null }],
            notAwake: [
              {
                id: "vine",
                name: "vine",
                vcpus: null,
                memoryBytes: null,
                startedWith: null,
                dollarsThisMonth: null,
                state: "shutting_down",
              },
            ],
          },
        },
      ]);

      contains(rows()[0], ["trellis", "Running", "not reported"]);
      contains(rows()[1], ["vine", "Shutting down"]);
      assert.equal(/vCPU|GB|null/.test(rows().join()), false);
    }),
  ),
);

test(
  "one provider's failure is named, and the other's sandboxes stay",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows, linkTo } = yield* openAll([
        boat,
        { ...exeDev, reading: null, failure: "exe.dev took too long to answer." },
      ]);

      assert.equal(rows().length, 1);
      contains(rows()[0], ["greenhouse on Boat"]);
      assert(play.root.query(Locator.text("Boat: 1 awake")));
      assert(play.root.query(Locator.text("The hub couldn't read exe.dev.")));
      assert.equal(linkTo("Check the connection to exe.dev"), "/settings/exe-dev");
      assert(linkTo(/Open Boat/));
      assert.equal(play.root.query(HtmlLocator.role("link", { name: /to Boat/ })), undefined);
    }),
  ),
);

test(
  "CI runners use the same fold and search and group selection reveal inactive rows",
  testEffect(() =>
    Effect.gen(function* () {
      const connected = [
        {
          ...boat,
          reading: {
            ...boatReading,
            awake: [{ ...greenhouse, name: "build", ciRunner: true }],
            ended: [
              compost,
              {
                ...compost,
                id: "done",
                name: "build-old",
                ciRunner: true,
                endedAt: DateTime.makeUnsafe("2026-12-28T10:00:00Z"),
              },
            ],
          },
        },
        exeDev,
      ];

      const { rows } = yield* openAll(connected);
      contains(rows().join(), ["build on Boat", "CI runner", "trellis", "orchard", "compost"]);
      assert.equal(rows().length, 4);
      const searched = yield* openAll(connected, undefined, { search: "build" });
      assert.equal(searched.rows().length, 2);
      assert.contains(searched.rows().join(), "build-old");
      const filtered = yield* openAll(connected, undefined, { narrowed: true });
      assert.equal(filtered.rows().length, 5);
    }),
  ),
);

test(
  "compact rows show a Sprite's limits when Fly reports no utilisation",
  testEffect(() =>
    Effect.gen(function* () {
      const sprite = { ...trellis, usage: null, disk: null, diskLimitBytes: 107_374_182_400 };

      const { rows } = yield* openAll(
        [
          {
            provider: "fly",
            reading: { ...boatReading, awake: [sprite], thisMonth: null },
            failure: null,
          },
        ],
        undefined,
        { compact: true },
      );

      contains(rows()[0], ["2 vCPUs max", "4 GB max", "107 GB max"]);
      assert.notContains(rows()[0] ?? "", "%");
    }),
  ),
);

test(
  "compact rows show capacity in place of missing usage samples",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* openAll(
        [
          {
            ...boat,
            reading: {
              ...boatReading,
              awake: [{ ...greenhouse, usage: null }],
              ended: [{ ...compost, startedWith: "Nightly tests", lifetime: null }],
            },
          },
          exeDev,
        ],
        undefined,
        { compact: true },
      );

      contains(rows()[0], ["8 vCPUs", "16 GB"]);
      contains(rows()[1], ["35%", "50%"]);
      contains(rows()[2], ["4 vCPUs", "1.5 GB"]);
      contains(rows()[3], ["compost", "4 vCPUs", "8 GB"]);
      assert.notContains(rows()[3] ?? "", "Peak");
    }),
  ),
);
