import { DateTime, Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TrashId, type RecordedTrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live, machine } from "../../fleet/testFleet.ts";
import { AutomationSettings } from "./AutomationSettings.ts";

const now = DateTime.makeUnsafe("2026-12-01T00:00:00Z");
const updateAgents = HtmlLocator.role("switch", { name: "Update agents" });

test(
  "agent updates are off at first, and a switch the hub couldn't save goes back",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(AutomationSettings, {
        route: AppRoute.AutomationSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const isOn = () => play.root.get(updateAgents).attrs?.["aria-checked"];

      const reply = Effect.fnUntraced(function* (exit: Exit.Exit<void, StorageUnavailable>) {
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { patch: { updateAgents: true } });
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
        yield* TestHost.settle;
      });

      assert.equal(isOn(), "false");

      yield* play.click(updateAgents);
      assert.equal(isOn(), "true");
      yield* reply(Exit.fail(new StorageUnavailable()));
      assert.equal(isOn(), "false");

      yield* play.click(updateAgents);
      yield* reply(Exit.void);
      yield* SubscriptionRef.set(
        state,
        live({ ...fleet, automation: { ...fleet.automation, updateAgents: true } }),
      );
      yield* TestHost.settle;
      assert.equal(isOn(), "true");
      assert(play.root.query(Locator.text("Saved")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "emptying the trash asks first, says what is already old enough, and is saved only once confirmed",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, state, sent, write } = yield* controlledHub;

      const trashed = (
        days: number,
        id: string,
        firstSeenDays = days,
      ): RecordedTrashedCheckout => ({
        id: TrashId.make(`aaaaaaaa-0000-4000-8000-0000000000${id}`),
        originalPath: "/work/shop",
        identity: { _tag: "RootCommit", sha: "0123456789abcdef" },
        directoryName: "shop",
        branch: "main",
        lastCommit: null,
        trashedAt: DateTime.subtract(now, { days }),
        firstSeenAt: DateTime.subtract(now, { days: firstSeenDays }),
        sizeBytes: 2_000_000_000,
        worktrees: [],
      });

      yield* TestClock.setTime(now.epochMilliseconds);
      yield* SubscriptionRef.set(
        state,
        live({
          ...fleet,
          machines: [
            {
              ...machine,
              connection: { _tag: "Offline", lastSeenAt: null },
              trash: [trashed(31, "11"), trashed(29, "12"), trashed(31, "13", 29)],
            },
            {
              ...machine,
              id: MachineId.make("bbbbbbbb-0000-4000-8000-000000000001"),
              features: { repositories: false, sessions: true },
              trash: [trashed(31, "14")],
            },
          ],
        }),
      );

      const play = yield* HtmlPlay.make(AutomationSettings, {
        route: AppRoute.AutomationSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const choice = HtmlLocator.role("combobox", { name: "Empty the repos trash" });
      const button = (name: string) => HtmlLocator.role("button", { name });

      yield* play.change(choice, "30");
      yield* play
        .expect(HtmlLocator.role("dialog", { name: "Empty the repos trash after 30 days?" }))
        .toHaveText(/exist nowhere else.*1 checkout is already that old.*2 GB/su);
      const warning = play.root.get(HtmlLocator.role("dialog")).attrs?.["aria-describedby"];
      assert.match(
        Locator.textOf(play.root.get(Locator.attr("id", String(warning)))),
        /exist nowhere else/u,
      );

      yield* play.click(button("Cancel"));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      assert.equal(yield* Queue.size(sent), 0);

      yield* play.change(choice, "30");
      yield* play.click(button("Delete after 30 days"));
      const first = yield* Queue.take(sent);
      assert.deepEqual(first.payload, { patch: { emptyTrashDays: 30 } });
      assert.equal(play.root.get(choice).props?.value, "30");
      yield* write({ _tag: "Exit", clientId: 0, requestId: first.id, exit: Exit.void });
      yield* TestHost.settle;

      yield* play.change(choice, "90");
      yield* play.expect(HtmlLocator.role("dialog")).toHaveText(/after 90 days/u);
      yield* play.click(button("Cancel"));
      yield* play.change(choice, "");
      assert.deepEqual((yield* Queue.take(sent)).payload, { patch: { emptyTrashDays: null } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sends one choice at a time, so an earlier one can't hide that the last wasn't saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      const play = yield* HtmlPlay.make(AutomationSettings, {
        route: AppRoute.AutomationSettings(),
      }).pipe(Effect.provide(yield* Layer.build(hub)));

      const reply = Effect.fnUntraced(function* (
        chosen: boolean,
        exit: Exit.Exit<void, StorageUnavailable>,
      ) {
        const request = yield* Queue.take(sent);
        assert.deepEqual(request.payload, { patch: { updateAgents: chosen } });
        yield* write({ _tag: "Exit", clientId: 0, requestId: request.id, exit });
        yield* TestHost.settle;
      });

      yield* play.click(updateAgents);
      yield* play.click(updateAgents);
      assert.equal(yield* Queue.size(sent), 1);
      yield* reply(true, Exit.void);
      assert.equal(play.root.query(Locator.text("Saved")), undefined);
      yield* reply(false, Exit.fail(new StorageUnavailable()));
      assert.equal(play.root.query(Locator.text("Saved")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "both choices reach the hub after somebody leaves the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      const connected = yield* Layer.build(hub);

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AutomationSettings, {
          route: AppRoute.AutomationSettings(),
        });

        yield* play.click(updateAgents);
        yield* play.click(updateAgents);
      }).pipe(Effect.provide(connected), Effect.scoped);

      const first = yield* Queue.take(sent);
      assert.deepEqual(first.payload, { patch: { updateAgents: true } });
      yield* write({ _tag: "Exit", clientId: 0, requestId: first.id, exit: Exit.void });
      yield* TestHost.settle;
      assert.equal(yield* Queue.size(sent), 1);
      assert.deepEqual((yield* Queue.take(sent)).payload, { patch: { updateAgents: false } });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
