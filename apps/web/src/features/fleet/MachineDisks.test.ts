import { DateTime, Effect, Exit, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineDisks } from "./MachineDisks.ts";
import { controlledHub, machine, statsOnly } from "./testFleet.ts";

const gigabyte = 1e9;
const daysAgo = (days: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 8 - days, 10));

const disk = {
  name: "Data",
  holdsHome: true,
  totalBytes: 1000 * gigabyte,
  freeBytes: 140 * gigabyte,
  purgeableBytes: 0,
};

const growing = {
  name: "Data",
  readings: [7, 6, 5, 4, 3, 2, 1, 0].map((days) => ({
    at: daysAgo(days),
    usedBytes: (860 - days * 10) * gigabyte,
  })),
};

const measured = {
  ...machine,
  usage: {
    cpuUsedShare: null,
    memoryUsedBytes: null,
    disks: [disk, { ...disk, name: "New", holdsHome: false, freeBytes: 500 * gigabyte }],
    loadAverage: [1, 2, 3] as const,
    sampledAt: daysAgo(0),
  },
};

test(
  "each disk shows its free space at once, then its change and forecast, and a failed read can be retried",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDisks, { machine: measured });
        yield* play.expect(HtmlLocator.role("heading", { name: "Disks" })).toExist();
        yield* play.expect(Locator.text("1.4 of 2 TB used")).toExist();
        yield* play.expect(Locator.text("140 GB free")).toExist();
        yield* play.expect(Locator.text("500 GB free")).toExist();

        const failed = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: failed.id,
          exit: Exit.die("no answer"),
        });
        yield* TestHost.settle;
        yield* play.click(HtmlLocator.role("button", { name: "Try again" }));

        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { machineId: machine.id });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.succeed([growing]),
        });
        yield* TestHost.settle;

        yield* play.expect(Locator.text("70 GB added in 7 days")).toExist();
        yield* play.expect(Locator.text("Full in about 14 days at its usual rate")).toExist();
        yield* play.expect(Locator.text("No real change in 7 days")).toBeAbsent();
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the root disk is called Root, and a disk mounted in a folder shows its name above where it is",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(MachineDisks, {
        machine: {
          ...measured,
          usage: {
            ...measured.usage,
            disks: ["/", "/mnt/harvest", "tank"].map((name) => ({ ...disk, name })),
          },
        },
      }).pipe(Effect.provide(hub));

      const names = play.root
        .all(Locator.attr("title"))
        .filter(({ attrs }) => attrs?.title !== undefined)
        .map(Locator.textOf);

      assert.deepEqual(names, ["Root", "/", "harvest", "/mnt/harvest", "tank"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an offline machine keeps its last free space, without a change or a forecast that would be out of date",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineDisks, { machine: measured });
        const request = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.succeed([growing]),
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Full in about 14 days at its usual rate")).toExist();

        play.root.setProps({
          machine: { ...measured, connection: { _tag: "Offline", lastSeenAt: daysAgo(0) } },
        });
        yield* TestHost.settle;

        yield* play.expect(Locator.text("140 GB free")).toExist();
        yield* play.expect(Locator.text("70 GB added in 7 days")).toBeAbsent();
        yield* play.expect(Locator.text("Full in about 14 days at its usual rate")).toBeAbsent();
        assert.equal(yield* Queue.size(sent), 0);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a nearly full disk leads to Trash only when Trash is on it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;
      const trash = HtmlLocator.role("link", { name: "Open Trash" });

      const showing = (holdsHome: boolean, freeBytes: number) =>
        HtmlPlay.make(MachineDisks, {
          machine: {
            ...measured,
            usage: { ...measured.usage, disks: [{ ...disk, holdsHome, freeBytes }] },
          },
        });

      yield* Effect.gen(function* () {
        assert((yield* showing(true, 40 * gigabyte)).root.query(trash));
        assert.equal((yield* showing(false, 40 * gigabyte)).root.query(trash), undefined);
        assert.equal((yield* showing(true, 500 * gigabyte)).root.query(trash), undefined);

        const withoutTrash = yield* HtmlPlay.make(MachineDisks, {
          machine: {
            ...statsOnly,
            usage: { ...measured.usage, disks: [{ ...disk, freeBytes: 40 * gigabyte }] },
          },
        });

        assert(withoutTrash.root.query(Locator.text("nearly full")));
        assert.equal(withoutTrash.root.query(trash), undefined);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
