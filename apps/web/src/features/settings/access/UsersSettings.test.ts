import { Effect, Exit, Layer, Queue, Scope, SubscriptionRef, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestUnconfirmed, LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession, SessionService } from "#/rpc/SessionService.ts";
import { testDashboard, admin } from "#/rpc/testDashboard.ts";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { defaultAuthSettings } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { UserDialog, SaveUser } from "./UserDialog.ts";
import { UsersSettings } from "./UsersSettings.ts";

test("a refused user change keeps the dialog open and ready for correction", () => {
  const story = Story.start(UserDialog, { action: { _tag: "Delete", user: admin } })
    .send({ _tag: "Submitted", change: { _tag: "Delete", userId: admin.id } })
    .expectExact(SaveUser)
    .resolve(SaveUser, { _tag: "Failed", message: "Last administrator" });

  assert.equal(story.model.failure, "Last administrator");
  assert.equal(story.model.pending, false);
});

test("unlinking Tailscale warns when it would leave someone with no way to sign in", () => {
  const warning = Locator.text("They'd have no other way to sign in");

  const unlink = (hasPassword: boolean) =>
    HtmlScene.start(UserDialog, {
      action: {
        _tag: "UnlinkTailscale",
        isMe: false,
        user: { ...admin, hasPassword, linkedToProvider: false, linkedToTailscale: true },
      },
    });

  assert(unlink(false).query(warning));
  assert(!unlink(true).query(warning));
});

test("a user stream failure is distinct from an empty user list", () => {
  const scene = HtmlScene.start(UsersSettings, { route: AppRoute.Users() });
  scene.loaded("fleet", { status: "Reconnecting", snapshot: null });
  assert(scene.query(Locator.text("Can't reach the hub")));
  scene.loaded("users", { _tag: "Failed", retrying: true, message: "Unavailable" });

  assert(scene.query(HtmlLocator.role("alert")));
  scene.loaded("users", { _tag: "Ready", value: [] });
  assert.equal(scene.query(HtmlLocator.role("alert")), undefined);
  assert(scene.query(HtmlLocator.role("heading", { name: "0 users" })));
});

test(
  "Add user follows password requirements while the dialog is open",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(UsersSettings, { route: AppRoute.Users() }).pipe(
        Effect.provide([
          TestHost.layer(),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
          Layer.mock(SessionService, {}),
          CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
        ]),
      );

      const first = yield* Queue.take(requests);
      const auth = first.tag === "WatchAuthSettings" ? first : yield* Queue.take(requests);

      const update = (settings: { passwords: boolean }) =>
        write({
          _tag: "Chunk",
          clientId: 0,
          requestId: auth.id,
          values: [
            {
              ...defaultAuthSettings,
              ...settings,
              tailscaleAvailable: false,
              icon: null,
            },
          ],
        });

      yield* update({ passwords: false });
      yield* play.click(HtmlLocator.role("button", { name: "Add user" }));
      yield* play.expect(Locator.text("Password (optional)")).toHaveCount(1);
      yield* update({ passwords: true });
      yield* play.expect(Locator.text("Password (optional)")).toBeAbsent();
      assert(play.root.query(HtmlLocator.label("Password")));
      yield* update({ passwords: false });
      yield* play.expect(Locator.text("Password (optional)")).toHaveCount(1);
    }),
  ),
);

test(
  "Users retries a storage error and still receives sign-in settings on the original subscription",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const services = Layer.mergeAll(
        TestHost.layer(),
        Layer.mock(Hub, hub),
        LiveFleet.toLayer(() => Stream.never),
        Layer.mock(SessionService, {}),
        CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
      );

      const play = yield* HtmlPlay.make(UsersSettings, { route: AppRoute.Users() }).pipe(
        Effect.provide(services),
      );

      const first = yield* Queue.take(requests);
      const second = yield* Queue.take(requests);
      const [users, auth] = first.tag === "WatchUsers" ? [first, second] : [second, first];
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: users.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The hub couldn't access its data. Try again.");
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: auth.id,
        values: [
          {
            ...defaultAuthSettings,
            provider: true,
            oidc: {
              providerName: "SSO",
              issuerUrl: "https://issuer.example.test",
              clientId: "dashboard",
              adminGroup: "operators",
              requiredGroup: null,
            },
            tailscaleAvailable: false,

            icon: null,
          },
        ],
      });
      yield* TestClock.adjust("2 seconds");
      const retry = yield* Queue.poll(requests);
      assert(retry._tag === "Some" && retry.value.tag === "WatchUsers");
      yield* write({ _tag: "Chunk", clientId: 0, requestId: retry.value.id, values: [[admin]] });
      yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      const trigger = HtmlLocator.role("button", { name: "Actions for Ada" });
      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Edit…" }));
      assert(play.root.query(Locator.text("Members of the operators group")));
      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: auth.id,
        values: [{ ...defaultAuthSettings, tailscaleAvailable: false, icon: null }],
      });
      yield* play.expect(Locator.text("Members of the operators group")).toBeAbsent();
      const changed = { ...admin, role: "user" as const };
      yield* write({ _tag: "Chunk", clientId: 0, requestId: retry.value.id, values: [[changed]] });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.value.id,
        exit: Exit.fail(new StorageUnavailable()),
      });
      const save = HtmlLocator.role("button", { name: "Save" });
      yield* play.expect(save).toBeDisabled();
      yield* TestClock.adjust("2 seconds");
      const resumed = yield* Queue.take(requests);
      yield* write({ _tag: "Chunk", clientId: 0, requestId: resumed.id, values: [[changed]] });
      yield* play.expect(trigger).toHaveCount(1);
      assert.equal(play.root.get(save).attrs?.disabled, undefined);
      yield* play.click(HtmlLocator.role("button", { name: "Cancel" }));
      yield* play.expect(trigger).toBeFocused();
      yield* play.click(trigger);
      yield* play.click(HtmlLocator.role("button", { name: "Delete…" }));
      yield* play.submit(HtmlLocator.role("button", { name: "Delete user" }));
      const deletion = yield* Queue.take(requests);
      assert.equal(deletion.tag, "DeleteUser");
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: deletion.id,
        exit: Exit.succeed(undefined),
      });
      yield* write({ _tag: "Chunk", clientId: 0, requestId: resumed.id, values: [[]] });
      yield* play.expect(HtmlLocator.role("button", { name: "Add user" })).toBeFocused();
    }),
  ),
);

test(
  "Users subscribes again when the old RPC client closes before its replacement arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const first = yield* testDashboard;
      const second = yield* testDashboard;

      const services = Layer.mergeAll(
        TestHost.layer(),
        Layer.mock(Hub, first.hub),
        LiveFleet.toLayer(() => Stream.never),
        Layer.mock(SessionService, {}),
        CurrentSession.toLayer(() => Stream.make({ _tag: "Loading" })),
      );

      const play = yield* HtmlPlay.make(UsersSettings, { route: AppRoute.Users() }).pipe(
        Effect.provide(yield* Layer.build(services)),
      );

      const users = yield* Queue.take(first.requests);
      const auth = yield* Queue.take(first.requests);
      yield* first.write({
        _tag: "Chunk",
        clientId: 0,
        requestId: users.tag === "WatchUsers" ? users.id : auth.id,
        values: [[admin]],
      });
      yield* play.expect(HtmlLocator.role("heading", { name: "1 user" })).toHaveCount(1);
      yield* Scope.close(first.connection, Exit.void);
      yield* SubscriptionRef.set(first.current, null);
      yield* SubscriptionRef.set(first.current, second.client);
      yield* TestClock.adjust("2 seconds");
      yield* play.expect(HtmlLocator.role("heading", { name: "1 user" })).toHaveCount(1);
      const subscriptions = yield* Queue.clear(second.requests);
      const resumed = subscriptions.find((request) => request.tag === "WatchUsers");
      assert(resumed);
      yield* second.write({ _tag: "Chunk", clientId: 0, requestId: resumed.id, values: [[admin]] });
      yield* play.expect(HtmlLocator.role("button", { name: "Actions for Ada" })).toHaveCount(1);
    }),
  ),
);

test(
  "losing the hub reply during deletion leaves the dialog open and cancellable",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, connection } = yield* testDashboard;

      const play = yield* HtmlPlay.make(UserDialog, {
        action: { _tag: "Delete", user: admin },
      }).pipe(
        Effect.provide([TestHost.layer(), Layer.mock(SessionService, {}), Layer.mock(Hub, hub)]),
      );

      const remove = HtmlLocator.role("button", { name: "Delete user" });
      yield* play.submit(remove);
      yield* Queue.take(requests);
      yield* Scope.close(connection, Exit.void);
      yield* play.expect(remove).toHaveCount(1);
      assert.equal(
        Locator.textOf(play.root.get(HtmlLocator.role("status"))),
        new HubRequestUnconfirmed().message,
      );
      assert.equal(
        play.root.get(HtmlLocator.role("button", { name: "Cancel" })).attrs?.disabled,
        undefined,
      );
    }),
  ),
);
