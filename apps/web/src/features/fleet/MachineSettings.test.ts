import { Effect, Queue, Exit, SubscriptionRef } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineSettings } from "./MachineSettings.ts";
import {
  machine,
  offline,
  live,
  fleet,
  controlledHub,
  unconfirmedHub,
  unconfirmed,
} from "./testFleet.ts";

test(
  "an unconfirmed archive change keeps the draft and warns before retrying",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineSettings, {
        route: AppRoute.Machine({ params: { machineId: machine.id } }),
      });

      const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
      yield* play.focus(folder);
      yield* play.type(folder, "~/Archive");
      yield* play.blur(folder);
      assert(play.root.query(Locator.text(unconfirmed)));
      assert.equal(play.root.query(Locator.text("Not saved.")), undefined);
      assert.equal(play.root.query(folder)?.props?.value, "~/Archive");
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test(
  "opening another machine during an archive save still creates the folder on the original machine",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* SubscriptionRef.set(state, live({ ...fleet, machines: [machine, offline] }));
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineSettings, {
          route: AppRoute.Machine({ params: { machineId: machine.id } }),
        });

        const folder = HtmlLocator.role("textbox", { name: "Archive folder" });
        yield* play.focus(folder);
        yield* play.type(folder, "~/Archive");
        yield* play.blur(folder);
        const save = yield* Queue.take(sent);
        assert.equal(save.tag, "SetArchiveFolder");
        play.root.setProps({ route: AppRoute.Machine({ params: { machineId: offline.id } }) });
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: save.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(yield* Queue.size(sent), 1);
        const create = yield* Queue.take(sent);
        assert.equal(create.tag, "CreateRepositoryFolder");
        assert.deepEqual(create.payload, { machineId: machine.id, path: "~/Archive" });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: create.id,
          exit: Exit.succeed({ _tag: "Created" as const }),
        });
        yield* TestHost.settle;
        assert.equal(play.root.query(folder)?.props?.value, "");
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "removal returns to Fleet when the machine disappears before the reply",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub, state } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;

        const play = yield* HtmlPlay.make(MachineSettings, {
          route: AppRoute.Machine({ params: { machineId: machine.id } }),
        });

        yield* play.click(HtmlLocator.role("button", { name: "Remove machine…" }));
        yield* play.click(HtmlLocator.role("button", { name: "Remove machine" }));
        const remove = yield* Queue.take(sent);
        assert.equal(remove.tag, "RemoveMachine");
        yield* SubscriptionRef.set(state, live({ ...fleet, machines: [] }));
        yield* TestHost.settle;
        yield* write({ _tag: "Exit", clientId: 0, requestId: remove.id, exit: Exit.void });
        yield* TestHost.settle;
        assert.equal(router.location().url, AppRoute.Fleet.href());
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
