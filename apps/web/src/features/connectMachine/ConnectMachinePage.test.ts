import { DateTime, Effect, Option, Queue, Redacted } from "effect";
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
  answeredRequest,
  AnswerMachine,
  ApproveMachine,
  ConnectMachinePage,
  ConnectMessage,
  focusHeading,
} from "./ConnectMachinePage.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const challenge = "c".repeat(43);
const expires = Date.parse("2026-09-01T00:10:00Z");
const origin = "https://hub.example";

const request = {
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

const approved = {
  code: Redacted.make("secret-code"),
  machineId: laptop.id,
  approvedAt: pairedAt,
};

function answeredAddress(approval: typeof approved | null, platform?: string) {
  const { search } = answeredRequest(
    platform === undefined ? request : { ...request, platform },
    approval,
  );

  return AppRoute.ConnectMachine.href({ search });
}

function open({
  answer,
  mayAdd = true,
  now = expires - 60_000,
  platform,
}: {
  answer?: typeof approved | null;
  mayAdd?: boolean;
  now?: number;
  platform?: string;
} = {}) {
  const address =
    answer === undefined
      ? AppRoute.ConnectMachine.href({
          search: platform === undefined ? request : { ...request, platform },
        })
      : answeredAddress(answer, platform);

  const route = Option.getOrThrow(AppRoute.parse(address));
  assert(route._tag === "ConnectMachine");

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

  scene
    .expectExact(
      ApproveMachine.make({
        request,
        target: { purpose: null, features: { repositories: true, sessions: true } },
      }),
    )
    .resolve(ApproveMachine, ConnectMessage.Approved({ approval: approved }))
    .expectExact(AnswerMachine.make({ request, approval: approved }), focusHeading);
});

test("the page's address keeps the answer but never the code", () => {
  const address = answeredAddress(approved);

  assert(!address.includes("secret-code"));
  assert.match(Option.getOrNull(AppRoute.parse(address)), {
    search: { ...request, answer: "approved", machine: laptop.id },
  });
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
    .expectExact(ApproveMachine.make({ request, target: machine.id }));
});

const reports = "The PC reports its details and usage, but not its repos or coding sessions.";

const formText = (scene: ReturnType<typeof open>) => Locator.textOf(scene.get(Locator.tag("form")));

test("a Windows PC is added with repos and sessions off, without being asked about them", () => {
  const scene = open({ platform: "windows" });

  assert(formText(scene).includes(reports));
  assert(!/hardware and usage/.test(formText(scene)));
  assert(!scene.query(Locator.attr("id", "new-machine-purpose")));
  assert(!scene.query(Locator.attr("id", "new-machine-repositories")));
  assert(!scene.query(radio("Yes")));

  scene.submit(Locator.tag("form")).expectExact(
    ApproveMachine.make({
      request: { ...request, platform: "windows" },
      target: { purpose: null, features: { repositories: false, sessions: false } },
    }),
  );
});

const macApp = { platform: "mac-app" };

test("the Mac app asks once about features and sends no browser choices", () => {
  const scene = open(macApp);

  assert.equal(title(scene), "Add this Mac to your fleet?");
  assert.match(formText(scene), /laptop will send hardware and usage details to hub.example/);
  assert.match(formText(scene), /If someone sent you this link, close the page/);
  assert(!scene.query(Locator.attr("id", "new-machine-purpose")));
  assert(!scene.query(Locator.attr("id", "new-machine-repositories")));
  assert(!scene.query(radio("Yes")));
  assert(scene.query(button("Add this Mac")));
  scene.submit(Locator.tag("form")).expectExact(
    ApproveMachine.make({
      request: { ...request, ...macApp },
      target: { platform: "mac-app", machineId: null },
    }),
  );
});

test("reconnecting from the Mac app keeps the existing settings and warns who gets sessions", () => {
  const scene = open(macApp)
    .change(reconnect, { checked: true })
    .change(replaced, { value: machine.id });

  assert.match(formText(scene), /existing settings in FleetFrog/);
  assert.match(formText(scene), /past and future coding sessions/);
  assert.match(formText(scene), /That account may not be yours/);
  assert.match(formText(scene), /another agent is connected/);
  scene.submit(Locator.tag("form")).expectExact(
    ApproveMachine.make({
      request: { ...request, ...macApp },
      target: { platform: "mac-app", machineId: machine.id },
    }),
  );
});

test("approval sends the person back to the Mac app even after a reload or connection", () => {
  const scene = open({ ...macApp, answer: approved });
  assert.equal(title(scene), "Mac approved");
  assert(scene.query(Locator.text("Continue in FleetFrog on laptop.")));
  scene.loaded("fleet", live({ ...fleet, machines: [laptop] })).expectNone();
  assert.equal(title(scene), "Mac approved");
  assert(!scene.query(Locator.tag("form")));
});

test("a Mac request can't be approved after expiry, decline or without admin access", () => {
  for (const props of [{ now: expires }, { answer: null }, { mayAdd: false }]) {
    const scene = open({ ...macApp, ...props });
    assert(!scene.query(Locator.tag("form")));
    assert(!scene.query(button("Add this Mac")));
  }

  open(macApp)
    .click(button("Decline"))
    .expectExact(
      AnswerMachine.make({ request: { ...request, ...macApp }, approval: null }),
      focusHeading,
    );
});

test("the CLI and unknown platforms are asked about repos and sessions", () => {
  for (const scene of [open(), open({ platform: "darwin" })]) {
    assert(!formText(scene).includes(reports));
    assert(scene.query(Locator.attr("id", "new-machine-repositories")));
    scene.submit(Locator.tag("form")).expectNone();
  }
});

test("reconnecting says sessions will be sent, or that they turn off for a Windows PC", () => {
  const reconnecting = (platform?: string) =>
    formText(
      open(platform === undefined ? {} : { platform })
        .change(reconnect, { checked: true })
        .change(replaced, { value: machine.id }),
    );

  assert.match(reconnecting(), /past and future coding sessions/);
  assert(!/past and future coding sessions/.test(reconnecting("windows")));
  assert.match(reconnecting("windows"), /Repos and coding sessions turn off\./);
});

test("declining tells the machine without a code", () => {
  const scene = open().click(button("Decline"));

  scene.expectExact(AnswerMachine.make({ request, approval: null }), focusHeading);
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
    [open({ now: expires - 600_001 }), "This request has expired"],
    [open({ answer: null }), "Request declined"],
    [open({ answer: approved }), "laptop is approved"],
  ] as const) {
    assert.equal(title(scene), expected);
    assert(!scene.query(Locator.tag("form")));
    assert(!scene.query(Locator.tag("button")));
  }
});

test("the page follows the machine it approved, not another with its name, even after a reload", () => {
  const namesake = { ...laptop, id: MachineId.make(crypto.randomUUID()) };

  const scene = open({ answer: approved }).loaded(
    "fleet",
    live({ ...fleet, machines: [machine, namesake] }),
  );

  assert.equal(title(scene), "laptop is approved");

  for (const page of [scene, open({ answer: approved })]) {
    page
      .loaded("fleet", live({ ...fleet, machines: [machine, namesake, laptop] }))
      .resolve(HtmlCommand.Focus, { found: true });
    assert.equal(title(page), "laptop is in your fleet");
    assert(page.query(Locator.attr("href", "/fleet/" + laptop.id)));
  }
});

test("a machine that replaces another is only connected once it pairs, whatever it was called", () => {
  const answer = {
    ...approved,
    machineId: machine.id,
    approvedAt: DateTime.add(machine.pairedAt, { minutes: 1 }),
  };

  const again = { ...machine, pairedAt: DateTime.add(answer.approvedAt, { seconds: 1 }) };
  const scene = open({ answer });

  assert.equal(title(scene), "laptop is approved");
  scene
    .loaded("fleet", live({ ...fleet, machines: [again] }))
    .resolve(HtmlCommand.Focus, { found: true });
  assert.equal(title(scene), "studio is in your fleet");
});

test("machines with the same name can be told apart in the list and on the button", () => {
  const offline = (hostname: string, daysAgo: number) => ({
    ...laptop,
    id: MachineId.make(crypto.randomUUID()),
    info: { ...info, hostname },
    customName: "studio",
    connection: {
      _tag: "Offline" as const,
      lastSeenAt: DateTime.makeUnsafe(expires - 60_000 - daysAgo * 86_400_000),
    },
  });

  const twoDaysAgo = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-2, "day");
  const recent = offline("studio", 2);
  const old = offline("studio", 40);
  const moved = offline("workshop", 2);
  const twin = { ...recent, id: MachineId.make(crypto.randomUUID()) };

  const reconnectButton = (machines: ReadonlyArray<Machine>, id: MachineId) => {
    const scene = open()
      .loaded("fleet", live({ ...fleet, machines }))
      .change(reconnect, { checked: true })
      .change(replaced, { value: id });

    const text = Locator.textOf(scene.get(Locator.attr("type", "submit")));
    assert.equal("Reconnect " + Locator.textOf(scene.get(Locator.attr("value", id))), text);

    return text;
  };

  assert.equal(reconnectButton([recent, laptop], recent.id), "Reconnect studio");
  assert.equal(
    reconnectButton([recent, old, moved], recent.id),
    `Reconnect studio (last seen ${twoDaysAgo})`,
  );
  assert.equal(
    reconnectButton([recent, old, moved], moved.id),
    `Reconnect studio (workshop, last seen ${twoDaysAgo})`,
  );
  assert.notEqual(
    reconnectButton([recent, twin], recent.id),
    reconnectButton([recent, twin], twin.id),
  );
});

test("replacing a machine that sends sessions says the new one will too", () => {
  const warning = Locator.text("past and future coding sessions, unless you turn that off");
  const sending = { ...machine, features: { repositories: true, sessions: true } };

  const limited = {
    ...laptop,
    info: { ...info, supports: [] },
    features: { repositories: false, sessions: false },
  };

  const quiet = {
    ...laptop,
    id: MachineId.make(crypto.randomUUID()),
    features: { repositories: true, sessions: false },
  };

  const scene = open()
    .loaded("fleet", live({ ...fleet, machines: [sending, quiet, limited] }))
    .change(reconnect, { checked: true })
    .change(replaced, { value: quiet.id });

  assert(!scene.query(warning));

  for (const { id } of [sending, limited]) {
    scene.change(replaced, { value: id });
    assert(scene.query(warning));
    assert(scene.query(Locator.text("which may not be yours")));
  }
});

test("a request made with another of the hub's addresses explains why before anyone approves it", () => {
  const scene = HtmlScene.start(ConnectMachinePage, {
    route: AppRoute.ConnectMachine({ search: { ...request, hub: "http://hub.example" } }),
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
          route: AppRoute.ConnectMachine({ search: request }),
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
      yield* TestClock.setTime(expires - 60_000);

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(ConnectMachinePage, {
          route: AppRoute.ConnectMachine({ search: request }),
          mayAdd: true,
          origin,
        });

        yield* play.expect(Locator.tag("form")).toExist();
        yield* play.change(radio("No"), { checked: true });
        yield* play.submit(Locator.tag("form"));
        const { tag, payload } = yield* Queue.take(sent);
        assert.equal(tag, "ApproveMachine");
        assert.deepEqual(payload, {
          challenge,
          target: { purpose: null, features: { repositories: true, sessions: false } },
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
