import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CloudSandboxes } from "./CloudSandboxes.ts";
import { boatReading, compost, greenhouse } from "./testSandboxes.ts";

import type { SandboxReading } from "@fleetfrog/protocol/domain/boat";

const expired = "This Boat key has expired. Create a new one.";

const open = Effect.fnUntraced(function* (
  reading: SandboxReading | null,
  { failure = null, at = "2026-12-28T12:00:00Z" }: { failure?: string | null; at?: string } = {},
) {
  yield* TestClock.setTime(Date.parse(at));

  const play = yield* HtmlPlay.make(CloudSandboxes, {
    status: { reading, failure, before: null },
    awake: reading?.awake ?? [],
    ended: reading?.ended ?? [],
    narrowed: false,
    columns: ["status", "cpu", "memory", "disk", "cost"],
    compact: false,
  });

  yield* TestHost.settle;

  const rows = () => play.root.all(HtmlLocator.role("listitem")).map((row) => Locator.textOf(row));

  const linkTo = (name: string | RegExp) =>
    play.root.get(HtmlLocator.role("link", { name })).attrs?.href;

  return { play, rows, linkTo };
}, Effect.provide(TestHost.layer()));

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
        awake: [{ ...greenhouse, usage: null, disk: null, stopsAt: null, startedWith: null }],
      });

      const [row] = rows();
      contains(row, ["8 vCPUs, 16 GB", "not reported yet", "No auto-stop"]);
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
        "Ran 3 hrs 20 mins",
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
      const { rows } = yield* open({
        ...boatReading,
        awake: [],
        ended: [{ ...compost, endedAt: DateTime.makeUnsafe("2026-11-30T23:59:00Z") }],
      });

      contains(rows()[0], ["compost", "Ended"]);
      assert.notContains(rows()[0] ?? "", "this month");
    }),
  ),
);

test(
  "a long list starts short, but never hides an awake sandbox to show an ended one",
  testEffect(() =>
    Effect.gen(function* () {
      const awake = Array.from({ length: 7 }, (_, index) => ({
        ...greenhouse,
        id: `awake-${index}`,
      }));

      const ended = Array.from({ length: 6 }, (_, index) => ({ ...compost, id: `ended-${index}` }));

      const few = yield* open({ ...boatReading, awake: awake.slice(0, 2), ended });
      assert.equal(few.rows().length, 5);
      yield* few.play.click(HtmlLocator.role("button", { name: "Show all 8 sandboxes" }));
      assert.equal(few.rows().length, 8);

      const busy = yield* open({ ...boatReading, awake, ended });
      assert.equal(busy.rows().filter((row) => row.includes("greenhouse")).length, 7);
      assert.equal(busy.rows().length, 7);
    }),
  ),
);

test(
  "the footer counts both kinds, and the month's cost names its month",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, linkTo } = yield* open({ ...boatReading, ended: [compost] });
      assert(play.root.query(Locator.text("1 awake, 1 ended in the last 24 hours")));
      assert(play.root.query(Locator.text("$25.20 of machine time in December, at list price")));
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

      assert(old.play.root.query(Locator.text("None awake when last read 3 days ago")));
      assert.equal(old.linkTo("Check the connection"), "/settings/boat");

      const stale = yield* open(boatReading, { failure: expired, at: "2026-12-31T12:00:00Z" });
      contains(stale.rows()[0], ["Up 12 min", "Stops in 48 min"]);

      const none = yield* open(null, { failure: expired });
      assert(none.play.root.query(Locator.text("The hub couldn't read them from Boat.")));
      assert.equal(none.linkTo("Check the connection"), "/settings/boat");
    }),
  ),
);
