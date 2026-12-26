import { Effect, Layer, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet, type HubState } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { repository as shop } from "../actions/testActionTargets.ts";
import { fleet, live, machine, testPreferences } from "../fleet/testFleet.ts";
import { lidSession, pumpSession, testSessionHub } from "../sessions/testSessions.ts";
import { PaletteSearch } from "./PaletteSearch.ts";
import { placeKey } from "./placeKey.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const repository = { ...shop, name: "quince-press" };
const orchardist = { ...machine, customName: "Orchard shed" };
const input = HtmlLocator.role("combobox", { name: "Search everything" });
const pump = "Which pump suits the orchard?";

const visitTo = (session: typeof pumpSession) =>
  placeKey(AppRoute.Session({ params: { session } }));

const openPalette = Effect.fnUntraced(function* (visits: ReadonlyArray<string> = []) {
  const hub = yield* testSessionHub;
  const names = yield* hub.hold("FindNames");
  const visited = yield* hub.hold("ReadNames");
  const preferences = yield* testPreferences;
  const states = yield* Queue.unbounded<HubState>();
  const details = yield* Queue.unbounded<HubState>();

  const context = yield* Layer.build(
    Layer.mergeAll(
      hub.layer,
      preferences.layer,
      LiveFleet.toLayer(({ repositories }) => Stream.fromQueue(repositories ? details : states)),
      Router.memory(routing),
    ),
  );

  const play = yield* HtmlPlay.make(PaletteSearch, {
    access: "admin",
    owner: "tester",
    here: "/",
    visits,
    dark: false,
  }).pipe(Effect.provide(context));

  const rows = () =>
    play.root.all(HtmlLocator.role("option")).map((row) => ({
      text: Locator.textOf(row),
      id: row.attrs?.id,
    }));

  const texts = () => rows().map(({ text }) => text);

  const active = () => {
    const id = play.root.get(input).attrs?.["aria-activedescendant"];

    return rows().find((row) => row.id === id)?.text;
  };

  const type = (text: string) =>
    play
      .type(input, text)
      .pipe(Effect.andThen(TestClock.adjust("1 second")), Effect.andThen(TestHost.settle));

  const answered = (held: typeof names) => Effect.andThen(held.release, TestHost.settle);

  const connect = (known: Partial<Fleet> = {}) =>
    Queue.offer(
      states,
      live({ ...fleet, repositories: [], machines: [orchardist], ...known }),
    ).pipe(Effect.andThen(TestHost.settle));

  const describeRepositories = Queue.offer(
    details,
    live({ ...fleet, repositories: [repository] }),
  ).pipe(Effect.andThen(TestHost.settle));

  return {
    hub,
    play,
    texts,
    active,
    type,
    names,
    visited,
    answered,
    connect,
    describeRepositories,
  };
});

test(
  "names the browser holds are listed at once, and names from the hub join below without moving the choice",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();
      yield* palette.connect();
      yield* palette.type("orchard");
      const before = palette.texts();
      assert(before.some((text) => text.startsWith("Orchard shed")));
      assert(!before.some((text) => text.startsWith(pump)));

      yield* palette.play.keydown(input, "ArrowDown");
      const chosen = palette.active();
      assert.equal(chosen, before.at(1));

      yield* palette.answered(palette.names);
      const after = palette.texts();
      assert.deepEqual(after.slice(0, before.length - 1), before.slice(0, -1));
      assert(after.at(before.length - 1)?.startsWith(pump));
      assert.equal(palette.active(), chosen);

      yield* palette.play.keydown(input, "Enter");
      assert.equal(palette.play.root.emitted.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the last row asks Sessions to search for what was typed",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();
      yield* palette.type("zinc hinge");
      assert.equal(palette.texts().length, 1);
      yield* palette.play.keydown(input, "Enter");

      assert.deepEqual(
        palette.play.root.emitted.map((event) =>
          event._tag === "AskedSessions" ? Redacted.value(event.text) : event,
        ),
        ["zinc hinge"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the version comparison opens over Fleet, not plain Fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();
      yield* palette.type("compare coding");
      yield* palette.play.keydown(input, "Enter");

      assert.deepEqual(
        palette.play.root.emitted.map((event) =>
          event._tag === "Went" ? AppRoute.print(event.route) : event,
        ),
        ["/fleet?compare=true"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a recent session holds its place until the hub names it",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette([visitTo(pumpSession), "/trash", visitTo(lidSession)]);
      const before = palette.texts();
      yield* palette.answered(palette.visited);
      const after = palette.texts();
      assert.equal(after.length, before.length);
      assert(after.at(0)?.startsWith(pump));
      assert.equal(after.at(1), before.at(1));
      assert(after.at(2)?.startsWith("Print a lid"));

      yield* palette.play.keydown(input, "Enter");

      assert.deepEqual(palette.play.root.emitted, [
        { _tag: "Went", route: AppRoute.Session({ params: { session: pumpSession } }) },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "machines join the results when the fleet arrives after typing",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();
      yield* palette.type("shed");
      assert(!palette.texts().some((text) => text.startsWith("Orchard shed")));
      yield* palette.connect();
      assert(palette.texts().some((text) => text.startsWith("Orchard shed")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a name from the hub still has room after the fleet updates a list full of machines",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();

      const machines = Array.from({ length: 40 }, (_, index) => ({
        ...machine,
        id: MachineId.make(`aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`),
        customName: `Orchard ${index}`,
      }));

      yield* palette.connect({ machines });
      yield* palette.type("orchard");
      yield* palette.connect({ machines: [...machines] });
      yield* palette.answered(palette.names);
      assert(palette.texts().some((text) => text.startsWith(pump)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine still joins the results when names from the hub arrived first",
  testEffect(() =>
    Effect.gen(function* () {
      const palette = yield* openPalette();
      yield* palette.hub.addLidHelpers(25);
      yield* palette.type("lid");
      yield* palette.answered(palette.names);
      const before = palette.texts().slice(0, -1);
      assert(before.length >= 20);
      yield* palette.connect({ machines: [{ ...machine, customName: "Workshop lid press" }] });
      assert.deepEqual(palette.texts().slice(0, before.length), before);
      assert(palette.texts().some((text) => text.startsWith("Workshop lid press")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository is found without opening Repos first, and a recent one keeps its place until it's named",
  testEffect(() =>
    Effect.gen(function* () {
      const visit = placeKey(AppRoute.Repositories({ search: { repo: repository.key } }));
      const palette = yield* openPalette(["/trash", visit]);
      yield* palette.connect();
      const before = palette.texts();
      yield* palette.describeRepositories;
      const after = palette.texts();
      assert.equal(after.length, before.length);
      assert(after.at(1)?.startsWith(repository.name));

      const fresh = yield* openPalette();
      yield* fresh.connect();
      yield* fresh.type(repository.name);
      yield* fresh.answered(fresh.names);
      assert(!fresh.texts().some((text) => text.startsWith(repository.name)));
      assert(fresh.play.root.query(Locator.text("Searching…")));
      yield* fresh.describeRepositories;
      assert(fresh.texts().some((text) => text.startsWith(repository.name)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
