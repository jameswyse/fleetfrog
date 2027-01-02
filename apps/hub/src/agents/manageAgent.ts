import { Effect } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import {
  AgentSetting,
  changeSummary,
  quotedPermission,
  settingProblem,
} from "@fleetfrog/protocol/domain/agentSettings";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { HubEvent } from "@fleetfrog/protocol/domain/hubEvent";

import { AuditLog } from "../activity/auditLog.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { AgentSessions } from "./agentSessions.ts";

import type { AgentOperation, AgentSettingsResult } from "@fleetfrog/protocol/domain/agentSettings";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export const agentProblem = (problem: string): AgentSettingsResult => ({ problem, folders: null });

export const manageAgent = Effect.gen(function* () {
  const sessions = yield* AgentSessions;
  const audit = yield* AuditLog;
  const machines = yield* MachineStore;

  return Effect.fn("manageAgent")(function* (
    {
      machineId,
      revision,
      operation,
    }: {
      readonly machineId: MachineId;
      readonly revision: string;
      readonly operation: AgentOperation;
    },
    owner: UserId,
    client?: string,
  ) {
    const person = yield* audit.person(owner);

    const machine = yield* machines
      .find(machineId)
      .pipe(Effect.catchTag("MachineNotFound", () => Effect.succeed(null)));

    if (!person || !machine) {
      return agentProblem("Sign in and choose a machine in your fleet.");
    }

    const agent = (yield* sessions.online).get(machineId);
    const problem = settingProblem(agent?.capabilities, revision, operation);

    if (!agent || problem) {
      return agentProblem(problem ?? "The machine is offline.");
    }

    const actor = client ? person.name + " via an approved client" : person.name;

    const result = yield* sessions.settings.ask(machineId, (requestId) =>
      sessions.send(
        machineId,
        HubCommand.cases.AgentSettings.make({ requestId, actor, revision, operation }),
        agent.since,
      ),
    );

    const requester = client ? { ...person, viaClient: true as const } : person;
    const machineName = machineLabel(machine);

    if (!result) {
      if (operation._tag === "Folders") {
        return agentProblem("The machine didn't respond. Try opening the folders again.");
      }

      const request = AgentSetting.match(operation, {
        Permission: ({ allow, tier }) =>
          (allow ? "turn on " : "turn off ") + quotedPermission(tier),
        Include: () => "remove a session exclusion",
        Exclude: () => "exclude a folder from session collection",
        RemoveTransferFolder: ({ receive }) =>
          receive ? "remove a receive folder" : "remove a send folder",
        ShowInLibrary: () => "show a folder in the Library",
        HideFromLibrary: () => "stop showing a folder in the Library",
      });

      yield* audit.record(
        HubEvent.cases.AgentPermissionUnconfirmed.make({ machineId, machineName, request }),
        requester,
        client,
      );

      return agentProblem(
        "The machine didn't reply. Check whether the change took effect before trying again.",
      );
    }

    if (result.problem !== null) {
      return agentProblem(result.problem);
    }

    if (operation._tag === "Folders") {
      const current = (yield* sessions.online).get(machineId);
      const stale = settingProblem(current?.capabilities, revision, operation);

      return current?.sessionId === agent.sessionId && !stale && result.folders
        ? result
        : agentProblem("Reopen the folders to see the latest settings.");
    }

    yield* audit.record(
      HubEvent.cases.AgentPermissionChanged.make({
        machineId,
        machineName,
        change: changeSummary(operation),
      }),
      requester,
      client,
    );

    return { problem: null, folders: null };
  }, Effect.uninterruptible);
});
