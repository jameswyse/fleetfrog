import { Clock, Effect, Fiber, Predicate, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "../client/testInstallation.ts";
import { AgentSessions } from "./agentSessions.ts";
import { changeMenuBar } from "./changeMenuBar.ts";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";

const capabilities: AgentCapabilities = {
  allowedTiers: [],
  policyReadable: true,
  updatesItself: false,
};

const connectMac = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const { agent, asMachine, agents, machineId } = hub;

  const commands = yield* agents.connect({
    machineId,
    capabilities: { ...capabilities, menuBarVisible: true },
  });

  yield* commands.pipe(
    Stream.runForEach((command) =>
      command._tag === "SetMenuBar"
        ? agent.Advertise(
            { capabilities: { ...capabilities, menuBarVisible: command.visible } },
            asMachine,
          )
        : Effect.void,
    ),
    Effect.forkScoped,
  );

  const visible = agents.online.pipe(
    Effect.map((online) => online.get(machineId)?.capabilities.menuBarVisible),
  );

  return { ...hub, visible };
});

test(
  "an admin hides and shows a connected Mac's icon, and the change waits for the Mac to confirm it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, signIn, machineId, visible } = yield* connectMac;
      const admin = { headers: { cookie: yield* signIn("admin") } };
      const user = { headers: { cookie: yield* signIn("user", "user") } };

      yield* dashboard.SetMenuBar({ machineId, visible: false }, admin);
      assert.equal(yield* visible, false);
      yield* dashboard.SetMenuBar({ machineId, visible: true }, admin);
      assert.equal(yield* visible, true);

      const refused = yield* Effect.flip(dashboard.SetMenuBar({ machineId, visible: false }, user));

      assert.equal(refused._tag, "Forbidden");
      assert.equal(yield* visible, true);
    }),
  ),
);

test(
  "an admin's client reads and changes the menu bar while the Mac is connected",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc, machineId, agents, visible, readActivity } = yield* connectMac;
      const owner = yield* signIn("owner");
      const { id, client } = yield* grant(owner, "read");

      yield* rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        label: "Workshop",
        historyRead: false,
        projects: "all",
        settingsWrite: true,
      });

      const read = client("Actions", { area: "machines", target: machineId });
      const { current, revision } = yield* read;
      assert(revision);
      assert.match(current, { menuBar: true });

      const hide = client("Act", {
        action: "SetMenuBar",
        revision,
        input: { machineId, menuBar: false },
      });

      const recorded = readActivity(owner).pipe(
        Effect.map(({ entries }) =>
          entries.flatMap((entry) =>
            entry._tag === "Event" && entry.event._tag === "ClientSettingChanged"
              ? [entry.event.setting]
              : [],
          ),
        ),
      );

      assert.deepEqual(yield* hide, { applied: "SetMenuBar" });
      assert.equal(yield* visible, false);
      assert.deepEqual(yield* recorded, ["menuBar"]);

      yield* agents.disconnect(machineId);
      assert(!Predicate.hasProperty((yield* read).current, "menuBar"));
      assert.equal((yield* Effect.flip(hide))._tag, "InvalidAction");
      assert.deepEqual(yield* recorded, ["menuBar"]);
    }),
  ),
);

test(
  "a Mac that is offline, too old or silent can't be changed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { machineId, agents } = yield* installationWithMachine;
      const clock = yield* TestClock.make();
      const change = yield* changeMenuBar.pipe(Effect.provideService(AgentSessions, agents));

      const failure = Effect.flip(change({ machineId, visible: false })).pipe(
        Effect.map(({ _tag }) => assert.equal(_tag, "MenuBarUnavailable")),
        Effect.provideService(Clock.Clock, clock),
      );

      yield* failure;
      const outdated = yield* agents.connect({ machineId, capabilities });
      yield* failure;

      const silent = yield* agents.connect({
        machineId,
        capabilities: { ...capabilities, menuBarVisible: true },
      });

      const waiting = yield* Effect.forkChild(failure);
      yield* silent.pipe(
        Stream.takeUntil((command) => command._tag === "SetMenuBar"),
        Stream.runDrain,
      );
      yield* clock.adjust("10 seconds");
      yield* Fiber.join(waiting);
      assert.deepEqual(
        (yield* Stream.runCollect(outdated)).map(({ _tag }) => _tag),
        ["Configure"],
      );
    }),
  ),
);
