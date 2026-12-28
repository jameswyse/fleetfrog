import { Duration, Effect, Stream } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { MenuBarUnavailable } from "@fleetfrog/protocol/dashboard/rpcs";

import { AgentSessions } from "./agentSessions.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const answerWithin = Duration.seconds(10);

export const changeMenuBar = Effect.gen(function* () {
  const sessions = yield* AgentSessions;

  return Effect.fn("changeMenuBar")(function* ({
    machineId,
    visible,
  }: {
    readonly machineId: MachineId;
    readonly visible: boolean;
  }) {
    const agent = (yield* sessions.online).get(machineId);

    if (agent?.capabilities.menuBarVisible === undefined) {
      return yield* new MenuBarUnavailable();
    }

    yield* sessions.send(machineId, HubCommand.cases.SetMenuBar.make({ visible }));

    return yield* sessions.changes.pipe(
      Stream.filter((online) => online.get(machineId)?.capabilities.menuBarVisible === visible),
      Stream.runHead,
      Effect.asVoid,
      Effect.timeoutOrElse({
        duration: answerWithin,
        orElse: () => Effect.fail(new MenuBarUnavailable()),
      }),
    );
  });
});
