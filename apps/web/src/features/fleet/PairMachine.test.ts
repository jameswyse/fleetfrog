import { Effect, DateTime, Queue, Redacted } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PairMachine, PairMessage, CreateOffer } from "./PairMachine.ts";
import {
  controlledHub,
  fleet,
  live,
  machine,
  offline,
  statsOnly,
  unconfirmed,
  unconfirmedHub,
} from "./testFleet.ts";

const props = { route: AppRoute.Pair() };
const yes = HtmlLocator.role("radio", { name: "Yes" });
const no = HtmlLocator.role("radio", { name: "No" });
const other = { ...machine, id: MachineId.make(crypto.randomUUID()), customName: "Office" };

const pairedAgain = <Paired extends Pick<typeof machine, "pairedAt">>(paired: Paired) => ({
  ...paired,
  pairedAt: DateTime.add(paired.pairedAt, { minutes: 1 }),
});

test("the first fleet report establishes which machines were already paired", () => {
  const story = Story.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("fleet", live({ ...fleet, machines: [{ ...machine, customName: "Office" }] }))
    .expectNone();

  assert.equal(story.model.paired, null);
});

test("a newly paired machine gets focus, and is only connected once its agent starts", () => {
  const scene = HtmlScene.start(PairMachine, props).loaded(
    "fleet",
    live({ ...fleet, machines: [] }),
  );

  const paired = { ...machine, connection: offline.connection };
  scene
    .loaded("fleet", live({ ...fleet, machines: [paired] }))
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("link", { name: "Open studio" })));
  assert(scene.query(Locator.attr("href", "/fleet/" + machine.id)));
  assert.equal(scene.query(Locator.tag("form")), undefined);

  const status = () => Locator.textOf(scene.get(HtmlLocator.role("status")));
  assert.match(status(), /^studio is paired and connects when its agent starts/);
  scene.loaded("fleet", live(fleet));
  assert.match(status(), /^studio is connected/);
});

test("adding a machine waits for a new one, not for a known one that pairs again", () => {
  const scene = HtmlScene.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("fleet", live({ ...fleet, machines: [pairedAgain(machine)] }));

  assert(scene.query(Locator.tag("form")));
  scene
    .loaded("fleet", live({ ...fleet, machines: [pairedAgain(machine), other] }))
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("link", { name: "Open Office" })));
});

test("pairing a known machine again waits for that machine, not for any other", () => {
  const scene = HtmlScene.start(PairMachine, {
    route: AppRoute.Pair({ search: { machine: machine.id } }),
  })
    .loaded("fleet", live({ ...fleet, machines: [other, machine] }))
    .loaded("fleet", live({ ...fleet, machines: [pairedAgain(other), machine] }));

  assert(scene.query(HtmlLocator.role("heading", { name: "Pair studio again" })));
  assert(scene.query(Locator.tag("form")));
  scene
    .loaded("fleet", live({ ...fleet, machines: [pairedAgain(other), pairedAgain(machine)] }))
    .resolve(HtmlCommand.Focus, { found: true });
  assert(scene.query(HtmlLocator.role("link", { name: "Open studio" })));
});

test(
  "pairing a known machine again asks for a code that belongs to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PairMachine, {
          route: AppRoute.Pair({ search: { machine: machine.id } }),
        });

        yield* play.expect(Locator.tag("form")).toExist();
        yield* play.submit(Locator.tag("form"));
        const request = yield* Queue.take(sent);
        assert.equal(request.tag, "CreatePairingOfferFor");
        assert.deepEqual(request.payload, { machineId: machine.id });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an unconfirmed pairing request offers a retry without showing a pairing command",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PairMachine, props);
      yield* play.expect(Locator.tag("form")).toExist();
      yield* play.change(no, { checked: true });
      yield* play.submit(Locator.tag("form"));
      assert(play.root.query(Locator.text(unconfirmed)));
      yield* play
        .expect(HtmlLocator.role("button", { name: "Create pairing code" }))
        .toBeDisabled(false);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);

test("a clock update after sleep hides the expired command and leaves a way to create another code", () => {
  const scene = HtmlScene.start(PairMachine, props).loaded(
    "fleet",
    live({ ...fleet, hubVersion: "source" }),
  );

  const expiresAt = DateTime.makeUnsafe("2026-09-01T00:10:00Z");
  scene.loaded("now", DateTime.toEpochMillis(expiresAt) - 1000);
  scene
    .change(yes, { checked: true })
    .submit(Locator.tag("form"))
    .resolve(
      CreateOffer,
      PairMessage.CreatedCode({
        offer: {
          expiresAt,
          pairingString: Redacted.make(crypto.randomUUID()),
          tailnet: false,
          loopback: false,
        },
      }),
    );
  assert(scene.query(Locator.tag("code")));
  assert(scene.query(Locator.text("Waiting for the machine to pair")));
  scene.loaded("now", DateTime.toEpochMillis(expiresAt) + 1000);
  assert(!scene.query(Locator.tag("code")));
  assert(scene.query(HtmlLocator.role("button", { name: "New code" })));
  assert(scene.query(Locator.text("This code has expired")));
});

const purpose = HtmlLocator.role("combobox", { name: "Purpose" });
const repositories = HtmlLocator.role("switch", { name: "Repositories" });

test(
  "a new machine needs a session choice and changing purpose preserves the answer",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PairMachine, props);

        yield* play.expect(repositories).toHaveAttribute("aria-checked", "true");
        const create = HtmlLocator.role("button", { name: "Create pairing code" });
        yield* play.expect(create).toHaveAttribute("aria-disabled", "true");
        yield* play.change(purpose, { value: "development" });
        yield* play.expect(create).toHaveAttribute("aria-disabled", "true");
        yield* play.submit(Locator.tag("form"));
        assert.equal(yield* Queue.size(sent), 0);
        yield* play.change(no, { checked: true });
        yield* play.change(purpose, { value: "storage" });
        yield* play.expect(repositories).toHaveAttribute("aria-checked", "false");
        assert.equal(play.root.get(create).attrs?.["aria-disabled"], undefined);
        yield* play.click(repositories);
        yield* play.submit(Locator.tag("form"));

        const request = yield* Queue.take(sent);
        assert.equal(request.tag, "CreatePairingOffer");
        assert.deepEqual(request.payload, {
          purpose: "storage",
          features: { repositories: true, sessions: false },
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("changing a new machine's settings asks for a new code, and pairing again offers none", () => {
  const expiresAt = DateTime.makeUnsafe("2026-09-01T00:10:00Z");

  const scene = HtmlScene.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("now", DateTime.toEpochMillis(expiresAt) - 1000);

  scene
    .change(yes, { checked: true })
    .submit(Locator.tag("form"))
    .resolve(
      CreateOffer,
      PairMessage.CreatedCode({
        offer: {
          expiresAt,
          pairingString: Redacted.make(crypto.randomUUID()),
          tailnet: false,
          loopback: false,
        },
      }),
    );
  assert(scene.all(Locator.tag("code")).length > 0);
  scene.change(no, { checked: true });
  assert.deepEqual(scene.all(Locator.tag("code")), []);
  assert.match(
    Locator.textOf(scene.get(HtmlLocator.role("status"))),
    /the last command still adds the machine with the old ones/,
  );
  assert(scene.query(HtmlLocator.role("button", { name: "New code" })));

  const again = HtmlScene.start(PairMachine, {
    route: AppRoute.Pair({ search: { machine: machine.id } }),
  }).loaded("fleet", live(fleet));

  assert(again.query(Locator.tag("form")));
  assert.equal(again.query(purpose), undefined);
  assert.equal(again.query(yes), undefined);
});

const offer = {
  pairingString: Redacted.make("ffp1_code"),
  expiresAt: DateTime.makeUnsafe("2026-09-01T00:10:00Z"),
  tailnet: false,
  loopback: false,
};

const windowsPcPairingAgain = (hubVersion: string) =>
  HtmlScene.start(PairMachine, {
    route: AppRoute.Pair({ search: { machine: statsOnly.id } }),
  })
    .loaded("fleet", live({ ...fleet, hubVersion, machines: [statsOnly] }))
    .loaded("now", DateTime.toEpochMillis(DateTime.makeUnsafe("2026-09-01T00:00:00Z")))
    .submit(Locator.tag("form"))
    .resolve(CreateOffer, PairMessage.CreatedCode({ offer }));

test("a new machine gets a command for Linux and Macs, and one for Windows", () => {
  const scene = HtmlScene.start(PairMachine, props)
    .loaded("fleet", live(fleet))
    .loaded("now", DateTime.toEpochMillis(DateTime.makeUnsafe("2026-09-01T00:00:00Z")))
    .change(yes, { checked: true })
    .submit(Locator.tag("form"))
    .resolve(CreateOffer, PairMessage.CreatedCode({ offer }));

  const [unix, windows, ...others] = scene
    .all(Locator.tag("code"))
    .map((command) => Locator.textOf(command));

  assert.match(unix ?? "", /install\.sh/);
  assert.match(windows ?? "", /fleetfrog-windows-/);
  assert.deepEqual(others, []);
});

test("pairing a Windows PC again downloads the release and says what to do next", () => {
  const scene = windowsPcPairingAgain(fleet.hubVersion);

  assert.match(Locator.textOf(scene.get(Locator.tag("code"))), /^cd ~; curl\.exe .*ffp1_code/);

  scene
    .loaded(
      "fleet",
      live({
        ...fleet,
        machines: [{ ...pairedAgain(statsOnly), connection: offline.connection }],
      }),
    )
    .resolve(HtmlCommand.Focus, { found: true });

  const status = Locator.textOf(scene.get(HtmlLocator.role("status")));

  assert.match(status, /Approve the setup when Windows asks/);
  assert.match(status, /\.\\fleetfrog\.exe agent status/);
  assert(!status.includes("agent run"));
});
