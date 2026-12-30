import { Effect, Exit, Layer, Queue, Redacted, Stream } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { admin, testDashboard } from "#/rpc/testDashboard.ts";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { maximumPasswordLength } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferenceSettings } from "../preferences/PreferenceSettings.ts";
import { CurrentPreferences, PreferencesService } from "../preferences/PreferencesService.ts";
import { ConnectedDevices } from "./ConnectedDevices.ts";
import { GithubIdentity, SaveUsername } from "./GithubIdentity.ts";
import { LinkedAccounts } from "./LinkedAccounts.ts";
import { PasswordSection } from "./PasswordSection.ts";
import { ProfileSection } from "./ProfileSection.ts";

const profile = { email: "ada@example.test" };

test(
  "disconnecting a device sends its ID and refreshes the profile",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, write, hub } = yield* testDashboard;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ConnectedDevices, { owner: admin.id });
        const id = crypto.randomUUID();
        const first = yield* Queue.take(requests);
        assert.equal(first.tag, "ListConnectedDevices");
        assert.equal(first.headers["x-fleetfrog-owner"], admin.id);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: first.id,
          exit: Exit.succeed([{ id, label: "iPad", connectedAt: "2026-08-10T07:13:00.000Z" }]),
        });
        yield* TestHost.settle;
        yield* play.click(HtmlLocator.role("button", { name: /^Disconnect iPad, Connected/ }));
        const remove = yield* Queue.take(requests);
        assert.equal(remove.tag, "DisconnectDevice");
        assert.deepEqual(remove.payload, { id });
        yield* write({ _tag: "Exit", clientId: 0, requestId: remove.id, exit: Exit.void });
        yield* TestHost.settle;
        const refreshed = yield* Queue.take(requests);
        assert.equal(refreshed.tag, "ListConnectedDevices");
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: refreshed.id,
          exit: Exit.succeed([]),
        });
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Device disconnected.")).toBeFocused();
      }).pipe(Effect.provide(Layer.mock(Hub, { ...hub })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("a password longer than the hub allows is rejected before saving", () => {
  const next = Redacted.make(
    crypto.randomUUID().padEnd(maximumPasswordLength + 1, crypto.randomUUID()),
  );

  const story = Story.start(PasswordSection, profile).send({
    _tag: "Submitted",
    current: Redacted.make(crypto.randomUUID()),
    next,
    confirm: next,
  });

  assert.equal(story.model.invalid, "new");
  story.expectExact(HtmlCommand.Focus);
});

test("submitting the empty password form identifies the new password field", () => {
  const scene = HtmlScene.start(PasswordSection, profile)
    .submit(HtmlLocator.label("Current password"))
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(
    scene.get(Locator.attr("aria-invalid", "true")),
    scene.get(HtmlLocator.label("New password")),
  );
});

test(
  "a failed preference change leaves the saved setting in place and explains how to retry",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PreferenceSettings, {
        title: "Preferences",
        hasLibrary: true,
      });

      const toggle = HtmlLocator.role("switch", { name: "Blur emails and usernames" });
      yield* play.click(toggle);
      assert(play.root.query(Locator.text("Not saved. Offline. Try again.")));
      assert.equal(HtmlLocator.checked(play.root.get(toggle)), false);
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        CurrentPreferences.toLayer(() =>
          Stream.make({ ...defaultPreferences, blurPersonal: false }),
        ),
        Layer.mock(PreferencesService, {
          change: () => Effect.fail(new HubRequestFailed({ message: "Offline. Try again." })),
        }),
      ]),
    ),
  ),
);

test(
  "a refused profile name reverts to the saved name",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ProfileSection, { user: admin });
      const name = HtmlLocator.role("textbox", { name: "Name" });
      yield* play.focus(name);
      yield* play.type(name, "Ada Lovelace");
      yield* play.blur(name);
      assert(play.root.query(Locator.text("Not saved. Try again.")));
      assert.equal(HtmlLocator.value(play.root.get(name)), admin.displayName);
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Layer.mock(SessionService, {}),
        Layer.mock(Hub, {
          watch: () => Stream.never,
          write: () => Effect.fail(new HubRequestFailed({ message: "Try again." })),
        }),
      ]),
    ),
  ),
);

test("a blank name is refused with a reason and the saved name returns", () => {
  const name = HtmlLocator.role("textbox", { name: "Name" });
  const scene = HtmlScene.start(ProfileSection, { user: admin }).type(name, " ").blur(name);
  assert(scene.query(Locator.text("Not saved. Enter a name.")));
  assert.equal(HtmlLocator.value(scene.get(name)), admin.displayName);
  scene.type(name, admin.displayName).blur(name);
  assert(!scene.query(Locator.text("Not saved. Enter a name.")));
});

test("a pending name save keeps the field focusable but prevents a lost correction", () => {
  const name = HtmlLocator.role("textbox", { name: "Name" });
  const scene = HtmlScene.start(ProfileSection, { user: admin }).type(name, "Beth").blur(name);
  assert.equal(scene.get(name).attrs?.disabled, undefined);
  assert.notEqual(scene.get(name).attrs?.readonly, undefined);
});

for (const { hasPassword, passwords, asks } of [
  { hasPassword: true, passwords: true, asks: true },
  { hasPassword: false, passwords: true, asks: false },
  { hasPassword: true, passwords: false, asks: false },
]) {
  test(`linking a provider ${asks ? "asks for" : "doesn't ask for"} a password with passwords ${passwords ? "on" : "off"} and ${hasPassword ? "one" : "none"} set`, () => {
    const scene = HtmlScene.start(LinkedAccounts, {
      user: { ...admin, hasPassword, linkedToProvider: false },
      provider: "Greenhouse",
      tailscale: null,
      passwords,
    }).click(HtmlLocator.role("button", { name: "Link… Greenhouse" }));

    assert.equal(scene.query(HtmlLocator.label("Your FleetFrog password")) !== undefined, asks);
    assert.equal(scene.get(Locator.attr("action", "/auth/oidc/link")).attrs?.method, "post");
  });
}

const theirs = { login: "ada@tailnet.example", isOwn: true };
const another = { login: "bo@tailnet.example", isOwn: false };

for (const { hasPassword, tailscale, visiting, offered } of [
  { hasPassword: true, tailscale: null, visiting: "with Tailscale off", offered: true },
  { hasPassword: false, tailscale: null, visiting: "with Tailscale off", offered: false },
  { hasPassword: false, tailscale: theirs, visiting: "with their Tailscale login", offered: true },
  { hasPassword: false, tailscale: another, visiting: "with another login", offered: false },
]) {
  test(`someone ${hasPassword ? "with" : "without"} a password ${offered ? "can" : "can't"} link the provider again ${visiting}`, () => {
    const scene = HtmlScene.start(LinkedAccounts, {
      user: { ...admin, linkedToProvider: true, hasPassword, linkedToTailscale: true },
      provider: "Greenhouse",
      passwords: true,
      tailscale,
    });

    const again = HtmlLocator.role("button", { name: "Link again… Greenhouse" });
    assert.equal(scene.query(again) !== undefined, offered);
  });
}

test("someone the provider created confirms a Tailscale login there, and only from their tailnet", () => {
  const props = {
    user: { ...admin, hasPassword: false },
    provider: "Greenhouse",
    passwords: true,
  };

  const link = HtmlLocator.role("button", { name: "Link… Tailscale" });

  const scene = HtmlScene.start(LinkedAccounts, {
    ...props,
    tailscale: { login: "ada@tailnet.example", isOwn: false },
  }).click(link);

  assert(scene.query(Locator.text("ada@tailnet.example")));
  assert(scene.query(HtmlLocator.role("button", { name: "Continue to Greenhouse" })));
  assert(!scene.query(HtmlLocator.label("Your FleetFrog password")));
  assert(scene.query(Locator.attr("action", "/auth/tailscale/link")));

  const elsewhere = HtmlScene.start(LinkedAccounts, {
    ...props,
    tailscale: { login: null, isOwn: false },
  });

  assert(!elsewhere.query(link));
});

test("a GitHub username change in another tab leaves keyboard focus alone after saving", () => {
  const saved = Story.start(GithubIdentity, { owner: admin.id })
    .loaded("login", { _tag: "Ready", value: { login: null } })
    .send({ _tag: "Submitted", username: "gardener" })
    .resolve(SaveUsername, { _tag: "Saved" })
    .loaded("login", { _tag: "Ready", value: { login: "gardener" } });

  saved.expectExact(HtmlCommand.Focus);
  assert.deepEqual(
    saved
      .resolve(HtmlCommand.Focus, { found: true })
      .loaded("login", { _tag: "Ready", value: { login: null } }).pending,
    [],
  );
});
