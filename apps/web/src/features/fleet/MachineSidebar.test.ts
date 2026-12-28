import { DateTime, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { checkoutWith, mainGit, repository } from "../actions/testActionTargets.ts";
import { testAlert } from "../alerts/testAlerts.ts";
import { MachineSidebar } from "./MachineSidebar.ts";
import {
  controlledHub,
  fleet,
  homelab,
  live,
  machine,
  offline,
  unconfirmedHub,
} from "./testFleet.ts";
import { onlyBoat } from "./testSandboxes.ts";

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

const dns: Machine = {
  ...machine,
  id: MachineId.make("dddddddd-0000-4000-8000-000000000000"),
  customName: "dns",
  features: { repositories: false, sessions: false },
};

const conflicted = checkoutWith({ ...mainGit, operation: "merge" });

const value: Fleet = {
  ...fleet,
  groups: [homelab],
  machines: [{ ...machine, usage: withDisk(60) }, nas],
  repositories: [{ ...repository, checkouts: [{ machineId: machine.id, checkout: conflicted }] }],
};

const warning = Locator.text("Disk nearly full");
const overviewUrl = AppRoute.Fleet.href();

const openMachine = (
  { id }: Machine,
  search: Parameters<typeof AppRoute.Machine>[0]["search"] = {},
) => AppRoute.Machine({ params: { machineId: id }, search });

const link = (name: string) => HtmlLocator.role("link", { name });

test(
  "the sidebar warns about a nearly full disk, even in a folded group, but not about a repo",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        open: openMachine(machine, { tab: "repos", metric: "memory", range: "week" }),
        owner: null,
        overviewUrl,
      });

      assert.equal(play.root.get(link("studio")).attrs?.["aria-current"], "page");
      yield* play.expect(Locator.inside(link("nas"), warning)).toExist();
      yield* play.expect(Locator.inside(link("studio"), warning)).toBeAbsent();

      yield* play.click(HtmlLocator.role("button", { name: /Homelab/ }));
      yield* play.expect(link("nas")).toBeAbsent();
      yield* play.expect(Locator.text("Has a disk that is nearly full")).toExist();
    }).pipe(
      Effect.provide(
        unconfirmedHub(Stream.make(live(value)), undefined, [
          testAlert(1, { machineId: nas.id }),
          testAlert(2, { machineId: machine.id, condition: "checkout-unreadable" }),
        ]),
      ),
    ),
  ),
);

test(
  "opening another machine keeps the tab and chart, but not a Repos tab the machine doesn't have",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        open: openMachine(machine, { tab: "repos", metric: "memory", range: "week" }),
        owner: null,
        overviewUrl,
      });

      const hrefOf = (name: string) => play.root.get(link(name)).attrs?.href;

      assert.equal(hrefOf("nas"), `/fleet/${nas.id}?tab=repos&metric=memory&range=week`);
      assert.equal(hrefOf("dns"), `/fleet/${dns.id}?metric=memory&range=week`);
    }).pipe(
      Effect.provide(
        unconfirmedHub(Stream.make(live({ ...value, machines: [...value.machines, dns] }))),
      ),
    ),
  ),
);

test(
  "the open machine's group folds, and opening one of its machines unfolds it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        open: openMachine(nas),
        owner: null,
        overviewUrl,
      });

      const group = HtmlLocator.role("button", { name: /Homelab/ });

      yield* play.click(group);
      assert.equal(play.root.query(link("nas")), undefined);

      play.root.setProps({
        open: openMachine(machine),
        owner: null,
        overviewUrl,
      });
      yield* TestHost.settle;
      yield* play.expect(link("nas")).toBeAbsent();

      play.root.setProps({ open: openMachine(nas), owner: null, overviewUrl });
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
        open: openMachine(machine),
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
        open: null,
        owner: null,
        overviewUrl,
      });

      const described = String(play.root.get(link("nas")).attrs?.["aria-describedby"]).split(" ");

      assert(
        described.some((id) =>
          Locator.textOf(play.root.get(Locator.attr("id", id))).startsWith("Offline"),
        ),
      );
    }).pipe(
      Effect.provide(
        unconfirmedHub(
          Stream.make(
            live({
              ...value,
              machines: [{ ...nas, connection: { _tag: "Offline", lastSeenAt: nas.pairedAt } }],
            }),
          ),
        ),
      ),
    ),
  ),
);

test(
  "the sidebar still identifies an offline agent missing after an update",
  testEffect(() => {
    const missing: Machine = {
      ...offline,
      update: { _tag: "Missing", version: "1.1.0", failures: 0 },
    };

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSidebar, {
        open: openMachine(missing),
        owner: null,
        overviewUrl,
      });

      assert(play.root.query(Locator.text("Agent hasn't come back")));
    }).pipe(Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines: [missing] })))));
  }),
);

test(
  "managing groups from the sidebar includes sandboxes when their first answer arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const dashboard = yield* controlledHub;
      yield* SubscriptionRef.set(dashboard.state, live(value));

      const play = yield* HtmlPlay.make(MachineSidebar, {
        open: openMachine(machine),
        owner: "tester",
        overviewUrl,
      }).pipe(Effect.provide(yield* Layer.build(dashboard.hub)));

      play.root.send({ _tag: "OpenedDialog", dialog: { _tag: "Manage" } });
      yield* TestHost.settle;
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.type(name, "Workshop");
      assert.equal(yield* Queue.size(dashboard.sent), 1);
      const request = yield* Queue.take(dashboard.sent);
      assert.equal(request.tag, "WatchSandboxes");
      yield* dashboard.write({
        clientId: 0,
        requestId: request.id,
        _tag: "Chunk",
        values: [onlyBoat],
      });
      yield* TestHost.settle;
      assert(play.root.query(HtmlLocator.role("button", { name: "Move Cloud sandboxes" })));
      assert(play.root.query(HtmlLocator.role("button", { name: "Edit Workshop" })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
