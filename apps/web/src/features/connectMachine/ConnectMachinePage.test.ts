import { DateTime, Effect, Queue, Redacted } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { controlledHub, fleet, live, machine } from "#/features/fleet/testFleet.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  AnswerMachine,
  ApproveMachine,
  ConnectMachinePage,
  ConnectMessage,
  focusHeading,
} from "./ConnectMachinePage.ts";

const challenge = "c".repeat(43);
const expires = Date.parse("2026-09-01T00:10:00Z");
const search = { name: "laptop", port: 49_152, challenge, state: "s".repeat(43), expires };
const heading = Locator.tag("h1");
const replaced = HtmlLocator.role("combobox", { name: "Machine" });
const button = (name: string) => HtmlLocator.role("button", { name });
const radio = (name: string) => HtmlLocator.role("radio", { name });
const reconnect = radio("Reconnect a machine that's already in Fleet");
const laptop = { ...machine, id: MachineId.make(crypto.randomUUID()), customName: "laptop" };

function open({
  answer,
  mayAdd = true,
  now = expires - 60_000,
}: {
  answer?: "approved" | "declined";
  mayAdd?: boolean;
  now?: number;
} = {}) {
  const route = AppRoute.ConnectMachine({ search: { ...search, ...(answer && { answer }) } });

  return HtmlScene.start(ConnectMachinePage, { route, mayAdd })
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("now", now)
    .loaded("fleet", live(fleet));
}

const title = (scene: ReturnType<typeof open>) => Locator.textOf(scene.get(heading));

test("an approval goes back with its code only after the hub accepts it", () => {
  const scene = open();

  assert.equal(title(scene), "Add laptop to your fleet?");
  scene.change(radio("Yes"), { checked: true }).submit(Locator.tag("form"));

  const code = Redacted.make("code");

  scene
    .expectExact(
      ApproveMachine.make({
        challenge,
        target: { purpose: null, features: { repositories: true, sessions: true } },
      }),
    )
    .resolve(ApproveMachine, ConnectMessage.Approved({ code }))
    .expectExact(AnswerMachine.make({ request: search, code }), focusHeading);
});

test("a refused approval stays on the page and says why, without answering the machine", () => {
  const scene = open()
    .change(radio("No"), { checked: true })
    .submit(Locator.tag("form"))
    .resolve(ApproveMachine, ConnectMessage.Failed({ message: "Already approved" }));

  assert.equal(Locator.textOf(scene.get(HtmlLocator.role("alert"))), "Already approved");
  scene.expectNone();
});

test("a machine that shares a name with one in Fleet is new until a person picks which it replaces", () => {
  const scene = open().loaded("fleet", live({ ...fleet, machines: [machine, laptop] }));

  assert(!scene.query(replaced));
  scene.change(reconnect, { checked: true }).submit(Locator.tag("form")).expectNone();
  scene
    .change(replaced, { value: machine.id })
    .submit(Locator.tag("form"))
    .expectExact(ApproveMachine.make({ challenge, target: machine.id }));
});

test("declining tells the machine without a code", () => {
  const scene = open().click(button("Decline"));

  scene.expectExact(AnswerMachine.make({ request: search, code: null }), focusHeading);
  assert.equal(title(scene), "Add laptop to your fleet?");
});

test("someone who isn't an admin can decline the request but not approve it", () => {
  const scene = open({ mayAdd: false });

  assert.equal(title(scene), "Only admins can add laptop");
  assert(!scene.query(Locator.tag("form")));
  assert(scene.query(button("Decline")));
});

test("an expired or answered request offers nothing to approve", () => {
  for (const [scene, expected] of [
    [open({ now: expires + 1 }), "This request has expired"],
    [open({ answer: "declined" }), "Request declined"],
    [open({ answer: "approved" }), "laptop is approved"],
  ] as const) {
    assert.equal(title(scene), expected);
    assert(!scene.query(Locator.tag("form")));
    assert(!scene.query(Locator.tag("button")));
  }
});

test("an approved machine is linked once it joins the fleet", () => {
  const scene = open({ answer: "approved" })
    .loaded("fleet", live({ ...fleet, machines: [machine, laptop] }))
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(title(scene), "laptop is in your fleet");
  assert(scene.query(HtmlLocator.role("link", { name: "Open laptop" })));
});

test("a request to replace a machine waits for that machine to pair again", () => {
  const again = { ...machine, pairedAt: DateTime.add(machine.pairedAt, { minutes: 1 }) };

  const scene = open()
    .change(reconnect, { checked: true })
    .change(replaced, { value: machine.id })
    .props({
      route: AppRoute.ConnectMachine({ search: { ...search, answer: "approved" } }),
      mayAdd: true,
    })
    .loaded("fleet", live({ ...fleet, machines: [machine, laptop] }));

  assert.equal(title(scene), "laptop is approved");
  scene
    .loaded("fleet", live({ ...fleet, machines: [again, laptop] }))
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(title(scene), "studio is in your fleet");
});

test(
  "approving sends the request's challenge and the choices made on the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ConnectMachinePage, {
          route: AppRoute.ConnectMachine({ search }),
          mayAdd: true,
        });

        yield* play.expect(Locator.tag("form")).toExist();
        yield* play.change(radio("No"), { checked: true });
        yield* play.submit(Locator.tag("form"));
        const request = yield* Queue.take(sent);
        assert.equal(request.tag, "ApproveMachine");
        assert.deepEqual(request.payload, {
          challenge,
          target: { purpose: null, features: { repositories: true, sessions: false } },
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
