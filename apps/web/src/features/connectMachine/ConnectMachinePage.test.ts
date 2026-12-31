import { DateTime, Effect, Queue, Redacted } from "effect";
import { TestClock } from "effect/testing";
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
const origin = "https://hub.example";

const search = {
  name: "laptop",
  hub: origin,
  port: 49_152,
  challenge,
  state: "s".repeat(43),
  expires,
};

const heading = Locator.tag("h1");
const replaced = HtmlLocator.role("combobox", { name: "Machine" });
const button = (name: string) => HtmlLocator.role("button", { name });
const radio = (name: string) => HtmlLocator.role("radio", { name });
const reconnect = radio("Reconnect a machine that's already in Fleet");
const pairedAt = DateTime.makeUnsafe(expires - 60_000);
const info = { ...machine.info, hostname: "laptop", prettyName: null };

const laptop = {
  ...machine,
  id: MachineId.make(crypto.randomUUID()),
  customName: null,
  info,
  pairedAt,
};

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

  return HtmlScene.start(ConnectMachinePage, { route, mayAdd, origin })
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
        request: search,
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
    .expectExact(ApproveMachine.make({ request: search, target: machine.id }));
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

test("the page follows the machine it approved, not another that joins first, even after a reload", () => {
  const workstation = {
    ...laptop,
    id: MachineId.make(crypto.randomUUID()),
    info: { ...info, hostname: "workstation" },
  };

  const earlier = {
    ...laptop,
    pairedAt: DateTime.subtract(pairedAt, { days: 1 }),
    id: MachineId.make(crypto.randomUUID()),
  };

  const scene = open({ answer: "approved" }).loaded(
    "fleet",
    live({ ...fleet, machines: [machine, earlier, workstation] }),
  );

  assert.equal(title(scene), "laptop is approved");

  for (const page of [scene, open({ answer: "approved" })]) {
    page
      .loaded("fleet", live({ ...fleet, machines: [machine, earlier, workstation, laptop] }))
      .resolve(HtmlCommand.Focus, { found: true });
    assert.equal(title(page), "laptop is in your fleet");
    assert(page.query(Locator.attr("href", "/fleet/" + laptop.id)));
  }
});

test("a machine that replaces another is found under the name it keeps", () => {
  const office = { ...laptop, id: machine.id, customName: "Office" };

  const scene = open({ answer: "approved" })
    .loaded("fleet", live({ ...fleet, machines: [office] }))
    .resolve(HtmlCommand.Focus, { found: true });

  assert.equal(title(scene), "Office is in your fleet");
});

test("replacing a machine that sends sessions says the new one will too", () => {
  const warning = Locator.text("past and future coding sessions, unless you turn that off");
  const sending = { ...machine, features: { repositories: true, sessions: true } };
  const quiet = { ...laptop, features: { repositories: true, sessions: false } };

  const scene = open()
    .loaded("fleet", live({ ...fleet, machines: [sending, quiet] }))
    .change(reconnect, { checked: true })
    .change(replaced, { value: quiet.id });

  assert(!scene.query(warning));
  scene.change(replaced, { value: sending.id });
  assert(scene.query(warning));
});

test("a request made with another of the hub's addresses explains why before anyone approves it", () => {
  const scene = HtmlScene.start(ConnectMachinePage, {
    route: AppRoute.ConnectMachine({ search: { ...search, hub: "http://hub.example" } }),
    mayAdd: true,
    origin,
  })
    .resolve(HtmlCommand.Focus, { found: true })
    .loaded("now", expires - 60_000)
    .loaded("fleet", live(fleet));

  assert.equal(title(scene), "Use this hub's other address");
  assert(scene.query(Locator.text(origin)));
  assert(!scene.query(Locator.tag("button")));
});

test(
  "an approval after the deadline doesn't reach the hub, even when the page's clock is behind",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;
      yield* TestClock.setTime(expires - 1000);

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ConnectMachinePage, {
          route: AppRoute.ConnectMachine({ search }),
          mayAdd: true,
          origin,
        });

        yield* play.expect(Locator.tag("form")).toExist();
        yield* TestClock.setTime(expires);
        yield* play.change(radio("No"), { checked: true });
        yield* play.submit(Locator.tag("form"));
        yield* play.expect(Locator.text("This request has expired")).toExist();
        assert.equal(yield* Queue.size(sent), 0);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "approving sends the request's challenge and the choices made on the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ConnectMachinePage, {
          route: AppRoute.ConnectMachine({ search }),
          mayAdd: true,
          origin,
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
