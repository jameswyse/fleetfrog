import { DateTime, Effect, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, mainGit, repository } from "../actions/testActionTargets.ts";
import { MachineSidebar } from "./MachineSidebar.ts";
import { fleet, homelab, live, machine, unconfirmedHub } from "./testFleet.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const withDisk = (freeBytes: number): Machine["usage"] => ({
  cpuUsedShare: 0.2,
  memoryUsedBytes: null,
  disks: [
    { name: "/", holdsHome: true, totalBytes: 100, freeBytes, purgeableBytes: 0 },
    { name: "crates", holdsHome: false, totalBytes: 9000, freeBytes: 9000, purgeableBytes: 0 },
  ],
  loadAverage: [0, 0, 0],
  sampledAt: DateTime.makeUnsafe("2026-09-01T00:00:00Z"),
});

const nas: Machine = {
  ...machine,
  id: MachineId.make("eeeeeeee-0000-4000-8000-000000000000"),
  customName: "nas",
  groupId: homelab.id,
  usage: withDisk(5),
};

const conflicted = checkoutWith({ ...mainGit, operation: "merge" });

const value: Fleet = {
  ...fleet,
  groups: [homelab],
  machines: [{ ...machine, usage: withDisk(60) }, nas],
  repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: conflicted }] }],
};

const warning = Locator.text("disk nearly full, ");
const overviewUrl = AppRoute.Fleet.href();
const link = (name: string) => HtmlLocator.role("link", { name });

test(
  "the sidebar warns about a nearly full disk, even in a folded group, but not about a repo",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        machineId: machine.id,
        tab: "repos",
        owner: null,
        overviewUrl,
      });

      assert.equal(play.root.get(link("studio")).attrs?.href, `/fleet/${machine.id}?tab=repos`);
      assert.equal(play.root.get(link("studio")).attrs?.["aria-current"], "page");
      yield* play.expect(Locator.inside(link("nas"), warning)).toExist();
      yield* play.expect(Locator.inside(link("studio"), warning)).toBeAbsent();

      yield* play.click(HtmlLocator.role("button", { name: /Homelab/ }));
      yield* play.expect(link("nas")).toBeAbsent();
      yield* play.expect(Locator.text("Has a disk that is nearly full")).toExist();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(value))))),
  ),
);

test(
  "the open machine's group folds, and opening one of its machines unfolds it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        machineId: nas.id,
        tab: undefined,
        owner: null,
        overviewUrl,
      });

      const group = HtmlLocator.role("button", { name: /Homelab/ });

      yield* play.click(group);
      assert.equal(play.root.query(link("nas")), undefined);

      play.root.setProps({ machineId: machine.id, tab: undefined, owner: null, overviewUrl });
      yield* TestHost.settle;
      yield* play.expect(link("nas")).toBeAbsent();

      play.root.setProps({ machineId: nas.id, tab: undefined, owner: null, overviewUrl });
      yield* TestHost.settle;
      yield* play.expect(link("nas")).toExist();
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(value))))),
  ),
);

test(
  "choosing the machine that is already open closes the list",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        machineId: machine.id,
        tab: undefined,
        owner: null,
        overviewUrl,
      });

      const toggle = HtmlLocator.role("button", { name: "Machine list" });

      yield* play.click(toggle);
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "true");
      yield* play.click(link("studio"));
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "false");
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live(value))))),
  ),
);

test(
  "a machine that is offline says so to a screen reader",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        machineId: null,
        tab: undefined,
        owner: null,
        overviewUrl,
      });

      const description = play.root.get(link("nas")).attrs?.["aria-describedby"] ?? "";

      assert(
        play.root.query(Locator.inside(Locator.attr("id", description), Locator.text("Offline"))),
      );
    }).pipe(
      Effect.provide(
        unconfirmedHub(
          Stream.make(
            live({
              ...value,
              machines: [{ ...nas, connection: { _tag: "Offline", lastSeenAt: null } }],
            }),
          ),
        ),
      ),
    ),
  ),
);
