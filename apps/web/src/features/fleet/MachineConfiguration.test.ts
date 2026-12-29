import { Effect, Exit, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachinePage } from "./MachinePage.ts";
import { at, cloud, controlledHub, fleet, homelab, live, machine } from "./testFleet.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const page = {
  route: AppRoute.Machine({ params: { machineId: machine.id }, search: { tab: "settings" } }),
  owner: null,
  rescanning: false,
  removing: null,
};

const nameField = HtmlLocator.role("textbox", { name: "Display name" });
const groupField = HtmlLocator.role("combobox", { name: "Group" });
const sshField = HtmlLocator.role("textbox", { name: "SSH name" });
const purposeField = HtmlLocator.role("combobox", { name: "Purpose" });
const diskField = HtmlLocator.role("combobox", { name: "Disk use" });

const settingsOf = Effect.fnUntraced(function* (changes: Partial<Machine>) {
  const { sent, write, hub, state } = yield* controlledHub;
  const machines = [{ ...machine, ...changes }];
  yield* SubscriptionRef.set(state, live({ ...fleet, groups: [cloud, homelab], machines }));
  const play = yield* HtmlPlay.make(MachinePage, page).pipe(Effect.provide(hub));

  const reply = Effect.fnUntraced(function* (exit: Exit.Exit<void, MachineNotFound>) {
    const { id, tag, payload } = yield* Queue.take(sent);
    yield* write({ _tag: "Exit", clientId: 0, requestId: id, exit });
    yield* TestHost.settle;

    return { tag, payload };
  });

  return {
    play,
    sent,
    reply,
    value: (field: Locator.Locator) => play.root.get(field).props?.value,
  };
});

const refused = Exit.fail(new MachineNotFound({ machineId: machine.id }));

test(
  "a machine returns to fleet stats if the hub refuses to exclude it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reply } = yield* settingsOf({});
      const toggle = HtmlLocator.role("switch", { name: "Include in fleet stats" });
      yield* play
        .expect(toggle)
        .toHaveAttribute("aria-describedby", "include-in-fleet-stats-description");
      yield* play.click(toggle);
      yield* play.expect(toggle).toHaveAttribute("aria-checked", "false");
      assert.deepEqual(yield* reply(refused), {
        tag: "SetMachineFleetStats",
        payload: { machineId: machine.id, includeInFleetStats: false },
      });
      yield* play.expect(toggle).toHaveAttribute("aria-checked", "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an SSH destination is checked before saving",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reply, sent } = yield* settingsOf({});
      yield* play.focus(sshField);
      yield* play.type(sshField, "-oProxyCommand=evil");
      yield* play.blur(sshField);
      yield* TestHost.settle;
      assert.equal(yield* Queue.size(sent), 0);
      assert(
        play.root.query(
          Locator.text(
            "Use a hostname, SSH alias, IP address or user@host without spaces, ports or options.",
          ),
        ),
      );

      yield* play.focus(sshField);
      yield* play.type(sshField, "worker@workshop");
      yield* play.blur(sshField);
      assert.deepEqual(yield* reply(Exit.void), {
        tag: "SetMachineSshName",
        payload: { machineId: machine.id, sshName: "worker@workshop" },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a chosen group shows while it saves and goes back when the hub refuses it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reply, value } = yield* settingsOf({ groupId: homelab.id });
      yield* play.change(groupField, { value: cloud.id });
      assert.equal(value(groupField), cloud.id);
      yield* reply(refused);
      assert.equal(value(groupField), homelab.id);
      assert(play.root.query(Locator.text("Not saved.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a second setting is sent before the first is saved, so leaving the page keeps both",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, sent } = yield* settingsOf({ groupId: homelab.id });
      yield* play.change(groupField, { value: cloud.id });
      yield* play.change(purposeField, { value: "server" });
      yield* TestHost.settle;
      const requests = yield* Queue.takeAll(sent);
      assert.deepEqual(
        requests.map(({ tag }) => tag),
        ["SetMachineGroup", "SetMachinePurpose"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused name stays in the field to try again, and a saved one names the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reply, value } = yield* settingsOf({});

      const leave = Effect.gen(function* () {
        yield* play.focus(nameField);
        yield* play.type(nameField, " Workshop ");
        yield* play.blur(nameField);
      });

      yield* leave;
      yield* reply(refused);
      assert.equal(value(nameField), "Workshop");
      yield* leave;
      assert.deepEqual(yield* reply(Exit.void), {
        tag: "RenameMachine",
        payload: { machineId: machine.id, customName: "Workshop" },
      });
      assert.equal(value(nameField), "Workshop");
      yield* play.expect(HtmlLocator.role("heading", { name: "Workshop" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a disk the machine no longer reports shows as all disks until another choice is made",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reply, value } = yield* settingsOf({
        diskFigure: { _tag: "OneDisk", name: "unplugged" },
        usage: {
          cpuUsedShare: null,
          memoryUsedBytes: null,
          loadAverage: [1, 2, 3],
          sampledAt: at,
          disks: ["/", "crates"].map((name) => ({
            name,
            holdsHome: name === "/",
            totalBytes: 100,
            freeBytes: 50,
            purgeableBytes: 0,
          })),
        },
      });

      assert.equal(value(diskField), "all");
      yield* play.change(diskField, { value: "disk:crates" });
      assert.deepEqual(yield* reply(Exit.void), {
        tag: "SetMachineDiskFigure",
        payload: { machineId: machine.id, figure: { _tag: "OneDisk", name: "crates" } },
      });
      assert.equal(value(diskField), "disk:crates");
      yield* play.change(diskField, { value: "fullest" });
      assert.deepEqual(yield* reply(Exit.void), {
        tag: "SetMachineDiskFigure",
        payload: { machineId: machine.id, figure: { _tag: "FullestDisk" } },
      });
      assert.equal(value(diskField), "fullest");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
